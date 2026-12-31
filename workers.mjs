import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const schema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['completed', 'question', 'failed'] },
    text: { type: 'string' },
  },
  required: ['status', 'text'],
};

const instructions = [
  'You are the Antigravity worker for one task, reporting to Codex.',
  'Work directly within the authorized scope. Do not delegate or launch Orca.',
  'Use status question to ask for a necessary user decision before proceeding.',
  'Use failed for blockers or denied permissions. Never bypass permission checks.',
  'Use completed with a concise report of results, evidence and any files changed.',
].join(' ');

function interpret(output, previous) {
  let receipt;
  try { receipt = JSON.parse(output); }
  catch { throw new Error('agy did not return a JSON result. Check its sign-in and permissions.'); }
  const { conversation_id: id, structured_output: result } = receipt;
  if (receipt.status !== 'SUCCESS') {
    throw new Error(String(receipt.error?.message ?? receipt.error ?? 'Antigravity task failed.').slice(0, 800));
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
      || (previous && previous !== id)) {
    throw new Error('Could not verify the agy conversation. No automatic retry.');
  }
  if (!schema.properties.status.enum.includes(result?.status) || typeof result.text !== 'string'
      || !result.text.trim()) throw new Error('Antigravity returned an invalid report.');
  return { ...result, id };
}

export class Workers {
  constructor({ cwd, readSignal, spawnAgent = spawn }) {
    this.cwd = cwd;
    this.readSignal = readSignal;
    this.spawnAgent = spawnAgent;
  }

  async work(task, hooks) {
    if (task.agent === 'codex') return this.native(task, hooks);
    if (task.agent !== 'agy') throw new Error('Unknown worker type.');
    let prompt = instructions + '\n\nTask\n' + task.spec;
    for (;;) {
      const response = await this.turn(task, prompt, hooks.running);
      task.conversation = response.id;
      if (response.status !== 'question') {
        return { text: response.text, failed: response.status === 'failed' };
      }
      const answer = await hooks.ask(response.text, false);
      prompt = instructions + '\n\nReply to your question\n' + answer;
    }
  }

  turn(task, prompt, running) {
    const args = ['--no-server', '--output-format', 'json', '--json-schema', JSON.stringify(schema)];
    if (task.conversation) args.push('--conversation', task.conversation);
    args.push('--print', prompt);
    return new Promise((resolve, reject) => {
      const child = this.spawnAgent(join(homedir(), '.gemini', 'bin', 'agy.exe'), args,
        { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
      let output = '';
      let diagnostic = '';
      let overflow = false;
      child.once('spawn', running);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (output.length + chunk.length > 4_000_000) overflow = true;
        else output += chunk;
      });
      child.stderr.setEncoding('utf8').on('data', chunk => {
        diagnostic = (diagnostic + chunk).slice(-1024);
      });
      child.once('error', reject);
      child.once('close', code => {
        if (overflow) return reject(new Error('Antigravity report is too large to display.'));
        if (code !== 0) {
          const hint = /auth|sign.in|login/i.test(diagnostic) ? 'Check agy sign-in.'
            : 'Check the agy CLI and tool permissions. No automatic retry.';
          return reject(new Error('Antigravity exited with code ' + code + '. ' + hint));
        }
        try { resolve(interpret(output, task.conversation)); }
        catch (error) { reject(error); }
      });
    });
  }

  // Native agents belong to the Codex chat. Reserve capacity here and let
  // the chat report their lifecycle without launching a second Codex CLI.
  async native(task, hooks) {
    const ticket = task.ticket = randomUUID();
    try {
      for (;;) {
        const done = this.readSignal(ticket, 'done');
        if (done) return { failed: done === 'failed', text: 'See the worker report in Codex.' };
        if (task.status === 'starting' && this.readSignal(ticket, 'started')) hooks.running();
        await sleep(500);
      }
    } finally {
      delete task.ticket;
    }
  }
}
