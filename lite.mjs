import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync,
         unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { freemem, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue } from './scheduler.mjs';
import { Workers } from './workers.mjs';
import { startDashboard } from './dashboard.mjs';

const usage = `Run from the target workspace.
  node lite.mjs run --agy "Title" "Task" [--codex "Title"] [...]
  node lite.mjs run --stdin     (JSON array of {agent, title, spec})
  node lite.mjs status | wait
  node lite.mjs reply QUESTION_ID "Answer"
  node lite.mjs native TICKET claim|completed|failed
Only a Codex chat can start the built-in agents reserved by --codex.`;
const output = event => console.log(JSON.stringify(event));
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const safeId = id => {
  if (!idPattern.test(id)) throw new Error('Invalid run, ticket or question ID.');
  return id;
};

export function parseTasks(args) {
  const tasks = [];
  if (args.length === 1 && args[0] === '--stdin') {
    const request = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(request)) throw new Error('Expected an array of tasks.');
    tasks.push(...request);
  } else {
    for (let i = 0; i < args.length;) {
      const flag = args[i++];
      if (!['--agy', '--codex'].includes(flag)) throw new Error(usage);
      tasks.push({agent: flag.slice(2), title: args[i++], spec: flag === '--agy' ? args[i++] : ''});
    }
  }
  if (!tasks.length) throw new Error(usage);
  return tasks.map(({agent,title,spec}) => {
    if (!['agy','codex'].includes(agent) || typeof title !== 'string' || !title.trim() ||
        title.length > 160 || (agent === 'agy' && (typeof spec !== 'string' || !spec.trim()))) {
      throw new Error('Each task needs a short title. Antigravity also needs a task description.');
    }
    return { agent, title: title.trim(), spec: agent === 'agy' ? spec : '' };
  });
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code !== 'ESRCH'; }
}

// Only the local commands can send answers. There is no HTTP write route.
// Publish files atomically so two replies cannot race and replace each other.
function publish(path, value, once = false) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  const guard = path + '.writing';
  let claimed = false;
  try {
    if (once) {
      mkdirSync(guard, {mode:0o700});
      claimed = true;
      if (existsSync(path)) throw new Error('Already submitted. Check status before continuing.');
    }
    writeFileSync(tmp, JSON.stringify(value), {flag:'wx', mode:0o600});
    renameSync(tmp, path);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error('Already submitted. Check status before continuing.');
    throw e;
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
    if (claimed) rmdirSync(guard);
  }
}

export class Store {
  constructor(root = join(homedir(), 'AppData', 'Local', 'LightOrchestration')) {
    this.root = root;
    this.lock = join(root, 'active.json');
    this.latest = join(root, 'latest.json');
  }
  start() {
    mkdirSync(this.root, {recursive:true, mode:0o700});
    this.id = randomUUID();
    if (existsSync(this.lock)) {
      const last = read(this.lock);
      if (alive(last.pid)) throw new Error('Another queue is active. Use status or wait.');
      throw new Error('The previous queue stopped unexpectedly. Check its workers, then use recover ' + last.id + ' to clear the stale lock.');
    }
    publish(this.lock, {id:this.id,pid:process.pid}, true);
    try {
      this.dir = join(this.root,this.id);
      mkdirSync(this.dir, {mode:0o700});
      publish(this.latest, {id:this.id});
    } catch (e) { this.release(); throw e; }
  }
  attach() {
    if (!existsSync(this.latest)) throw new Error('No recorded queue.');
    this.id = safeId(read(this.latest).id);
    this.dir = join(this.root,this.id);
  }
  release() {
    if (existsSync(this.lock) && read(this.lock).id === this.id) unlinkSync(this.lock);
  }
  status() {
    const state = read(join(this.dir, 'state.json'));
    if (!state.finished && !alive(state.pid)) state.interrupted = true;
    return state;
  }
  save(state) {
    publish(join(this.dir, 'state.json'), {run:this.id, pid:process.pid, ...state});
  }
  signal(id, type) {
    const path = join(this.dir, safeId(id) + '.' + type);
    return existsSync(path) ? read(path) : null;
  }
  forgetAnswer(id) {
    const path = join(this.dir, safeId(id) + '.answer');
    if (existsSync(path)) unlinkSync(path);
  }
  submit(command, id, value) {
    const state = this.status();
    if (state.interrupted || state.finished) throw new Error('Queue is no longer active.');
    const task = state.tasks.find(t => command === 'reply' ? t.question?.id === id : t.ticket === id);
    if (!task || !value?.trim()) throw new Error('No matching request or empty response.');
    if (command === 'native' && !['claim','completed','failed'].includes(value)) throw new Error(usage);
    const type = command === 'reply' ? 'answer' : value === 'claim' ? 'started' : 'done';
    publish(join(this.dir, safeId(id) + '.' + type), value, true);
  }
  // Check both the queue's stable samples and a fresh reading at handoff.
  // A delayed chat must not use a permit issued before a drop in free RAM.
  async claim(id, memory = freemem) {
    for (;;) {
      const state = this.status();
      if (state.interrupted || state.finished || this.signal(id,'started') || this.signal(id,'done') ||
          !state.tasks.some(t => t.ticket === id && t.status === 'starting')) {
        throw new Error('Ticket is no longer available. Check status. Do not start a duplicate.');
      }
      const slots = state.tasks.filter(t => ['starting','running'].includes(t.status)).length;
      const available = memory() / 1024 ** 2;
      if (state.limit >= slots && (slots === 1 ? available >= 2048 : available > 5120)) {
        this.submit('native', id, 'claim');
        return {accepted:id};
      }
      // Return control periodically to service other workers and questions.
      if (state.tasks.some(t => t.question || t.status === 'running')) return {deferred:id};
      await sleep(2000);
    }
  }
}

export async function serve(tasks, store, engine, send = output, linger = 3600) {
  store.start();
  let dashboard;
  try {
    let last = '';
    const consumed = new Set();
    const queue = new Queue(tasks, {
      engine, checkAnswers: id => {
        const answer = store.signal(id,'answer');
        if (answer) consumed.add(id);
        return answer;
      },
      publish(snapshot) {
        const state = { ...snapshot, dashboard:snapshot.finished ? undefined : dashboard.url };
        store.save(state);
        for (const id of consumed) store.forgetAnswer(id);
        consumed.clear();
        const key = snapshot.tasks.map(t => t.status).join('/') + snapshot.finished;
        if (key !== last) {
          send({run:store.id, ...state});
          last = key;
        }
      },
    });
    dashboard = await startDashboard(() => queue.snapshot());
    const result = await queue.run();
    await sleep(linger); // Let an open tab render the final state.
    return result.tasks.some(t => t.status === 'failed') ? 1 : 0;
  } finally {
    await dashboard?.close();
    store.release();
  }
}

async function main([command,...args]) {
  if (!command || command === '--help') { console.log(usage); return; }
  const store = new Store();
  if (command === 'run') {
    const tasks = parseTasks(args);
    const engine = new Workers({cwd:process.cwd(),readSignal:(...signal) => store.signal(...signal)});
    return serve(tasks, store, engine);
  }
  store.attach();
  if (command === 'recover') {
    const lock = read(store.lock);
    if (args[0] !== lock.id || store.id !== lock.id || alive(lock.pid)) throw new Error('Cannot recover a live or mismatched queue.');
    store.release();
    return output({recovered:lock.id});
  }
  if (command === 'native' || command === 'reply') {
    const [id,value] = args;
    if (args.length !== 2) throw new Error(usage);
    if (command === 'native' && value === 'claim') return output(await store.claim(id));
    store.submit(command, id, value);
    return output({accepted:id});
  }
  if (!['status','wait'].includes(command)) throw new Error(usage);
  const started = Date.now();
  for (;;) {
    const state = store.status();
    if (command === 'status' || state.finished || state.interrupted ||
        (Date.now() - started >= 10_000 && state.tasks.some(t => t.ticket)) || state.tasks.some(t =>
      (t.question && !store.signal(t.question.id, 'answer')) ||
      (t.ticket && t.status === 'starting' && !store.signal(t.ticket, 'started') && !store.signal(t.ticket, 'done')))) {
      return output(state);
    }
    await sleep(1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
