import test from 'node:test';
import assert from 'node:assert/strict';
import { Queue } from './scheduler.mjs';

// Queue.step() advances on a synthetic two-second clock. Tests independently
// control when each launch starts running, asks for input and settles.
function simulation(count) {
  let time = 0;
  const calls = [];
  const answers = new Map();
  const publications = [];
  const state = { memory: 3_000 };
  const tasks = Array.from({ length: count }, (_, i) => ({
    title: 'Task ' + (i + 1),
    spec: 'Private instructions ' + (i + 1),
  }));
  const queue = new Queue(tasks, {
    now: () => time,
    memory: () => state.memory,
    publish: snapshot => publications.push(snapshot),
    checkAnswers: id => answers.get(id),
    engine: {
      work(task, { running, ask }) {
        const { promise, resolve, reject } = Promise.withResolvers();
        calls.push({ title: task.title, running, ask, resolve, reject });
        return promise;
      },
    },
  });
  async function step(times = 1) {
    for (let i = 0; i < times; i++) {
      queue.step();
      time += 2_000;
      await Promise.resolve();
    }
  }
  const statuses = () => queue.snapshot().tasks.map(t => t.status);
  return { queue, calls, state, answers, publications, step, statuses };
}

test('low memory holds even the first launch and recovery admits work without a browser', async () => {
  const { queue, calls, state, step, statuses } = simulation(1);
  state.memory = 1500;
  await step(8);
  assert.equal(calls.length, 0);
  assert.deepEqual(statuses(), ['queued']);
  state.memory = 2048;
  await step(2);
  assert.equal(calls.length, 0);
  await step();
  assert.equal(calls.length, 1);
  calls[0].running();
  state.memory = 1200;
  await step(4);
  assert.deepEqual(statuses(), ['running']);
  calls[0].resolve({ text: 'Done' });
  await step(2);
  assert.equal(queue.snapshot().finished, true);
});

test('reserve slots during launch and never run a third worker while two are occupied', async () => {
  const { calls, step, state, statuses } = simulation(3);
  await step(10);
  assert.deepEqual(statuses(), ['starting', 'queued', 'queued']);
  state.memory = 6200;
  await step(10);
  assert.equal(calls.length, 2);
  assert.deepEqual(statuses(), ['starting', 'starting', 'queued']);
  calls.forEach(call => call.running());
  await step(6);
  assert.equal(calls.length, 2);
  state.memory = 1024;
  calls[0].resolve({ text: 'Reviewed' });
  await step(5);
  assert.deepEqual(statuses(), ['completed', 'running', 'queued']);
  state.memory = 6200;
  await step(3);
  assert.equal(calls.length, 3);
  assert.deepEqual(statuses(), ['completed', 'running', 'starting']);
  calls[1].resolve({ text: 'Done' });
  calls[2].resolve({ text: 'Done' });
  await step(2);
  assert.deepEqual(statuses(), ['completed', 'completed', 'completed']);
});

test('a resident worker keeps its slot and can receive an answer during low memory', async () => {
  const { queue, calls, state, answers, step, statuses } = simulation(2);
  await step(3);
  calls[0].running();
  const reply = calls[0].ask('Which file?', true);
  await step(6);
  const { id, text } = queue.snapshot().tasks[0].question;
  assert.equal(text, 'Which file?');
  assert.deepEqual(statuses(), ['waiting', 'queued']);
  state.memory = 1100;
  answers.set(id, 'Readme');
  await step();
  assert.equal(await reply, 'Readme');
  assert.equal(queue.snapshot().tasks[0].question, undefined);
  state.memory = 3000;
  await step(5);
  assert.deepEqual(statuses(), ['running', 'queued']);
  assert.equal(calls.length, 1);
  calls[0].resolve({ text: 'Done' });
  await step(2);
  assert.equal(calls.length, 2);
  calls[1].resolve({ text: 'Done' });
  await step(2);
  assert.equal(queue.snapshot().finished, true);
});

test('a released worker frees its slot and must regain admission before resuming', async () => {
  const { queue, calls, state, answers, step, statuses } = simulation(2);
  await step(3);
  calls[0].running();
  let resumed = false;
  const reply = calls[0].ask('Which tests?', false).then(body => {
    resumed = true;
    return body;
  });
  await step(5);
  assert.deepEqual(statuses(), ['waiting', 'starting']);
  calls[1].running();
  answers.set(queue.snapshot().tasks[0].question.id, 'Unit tests');
  await step(5);
  assert.deepEqual(statuses(), ['queued', 'running']);
  assert.equal(resumed, false);
  state.memory = 900;
  calls[1].resolve({ text: 'Done' });
  await step(4);
  assert.deepEqual(statuses(), ['queued', 'completed']);
  assert.equal(resumed, false);
  state.memory = 3000;
  await step(3);
  assert.equal(await reply, 'Unit tests');
  assert.equal(calls.length, 2);
  assert.deepEqual(statuses(), ['running', 'completed']);
  calls[0].resolve({ text: 'Passed' });
  await step(2);
  assert.equal(queue.snapshot().finished, true);
});

test('confirmed failures release slots, retain diagnostics and allow the run to finish', async () => {
  const { queue, calls, step, statuses } = simulation(2);
  await step(3);
  calls[0].reject(new Error('Launch failed'));
  await step(5);
  assert.deepEqual(statuses(), ['failed', 'starting']);
  calls[1].resolve({ text: 'Tests failed', failed: true });
  await step(2);
  const snapshot = queue.snapshot();
  assert.deepEqual(statuses(), ['failed', 'failed']);
  assert.deepEqual(snapshot.tasks.map(t => t.detail), ['Launch failed', 'Tests failed']);
  assert.equal(snapshot.finished, true);
});

test('snapshot reads do not dispatch work or expose task specs', async () => {
  const { queue, calls, publications, step } = simulation(1);
  for (let i = 0; i < 10; i++) {
    const view = queue.snapshot();
    view.tasks[0].title = 'Changed in the reader';
    assert.equal(queue.snapshot().tasks[0].title, 'Task 1');
  }
  assert.equal(calls.length, 0);
  await step(3);
  calls[0].running();
  await step();
  calls[0].resolve({ text: 'Complete' });
  await step(2);
  for (const snapshot of publications) {
    assert.equal('spec' in snapshot.tasks[0], false);
    assert.doesNotMatch(JSON.stringify(snapshot), /Private instructions/);
  }
});
