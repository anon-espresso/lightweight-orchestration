import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { Workers, schema } from './workers.mjs';

const cwd = resolve('Sample workspace');
const conversation = '12345678-1234-4abc-8123-123456789abc';
const receipt = (status, text, id = conversation) => ({
  status: 'SUCCESS', conversation_id: id, structured_output: { status, text },
});

// The only spawn implementation supplied to Workers returns in-memory streams.
function fake(turns, readSignal = () => assert.fail('Unexpected native signal')) {
  const calls = [];
  const events = [];
  const spawnAgent = (exe, args, options) => {
    const turn = turns[calls.length];
    calls.push({ exe, args, options });
    assert.ok(turn, 'Unexpected launch or retry');
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      if (turn.error) {
        child.emit('error', turn.error);
        child.emit('close', -1);
        return;
      }
      child.emit('spawn');
      const output = Buffer.from(turn.raw ?? JSON.stringify(turn.json));
      const split = Math.floor(output.length / 2);
      child.stdout.write(output.subarray(0, split));
      child.stdout.end(output.subarray(split));
      child.stderr.end(turn.diagnostic);
      child.emit('close', turn.code ?? 0);
    });
    return child;
  };
  const hooks = {
    running: () => events.push('running'),
    ask: async (text, keepSlot) => {
      events.push({ text, keepSlot });
      return 'Use option "A" & keep $HOME unchanged.';
    },
  };
  return { workers: new Workers({ cwd, spawnAgent, readSignal }), hooks, calls, events };
}

test('agy asks once, releases its slot and resumes the same conversation without a shell', async () => {
  const { workers, hooks, calls, events } = fake([
    { json: receipt('question', 'Which option?') }, { json: receipt('completed', 'Checked ✓') },
  ]);
  const task = { agent: 'agy', spec: 'Check options\n%PATH% & "review" | $HOME' };
  assert.deepEqual(await workers.work(task, hooks), { text: 'Checked ✓', failed: false });
  assert.equal(task.conversation, conversation);
  assert.deepEqual(events, ['running', { text: 'Which option?', keepSlot: false }, 'running']);
  assert.equal(calls.length, 2);
  for (const [i, { exe, args, options }] of calls.entries()) {
    assert.equal(exe, join(homedir(), '.gemini', 'bin', 'agy.exe'));
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.cwd, cwd);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    // Exact allowlist guards against adding flags that grant extra permissions.
    assert.deepEqual(args.slice(0, -1), [
      '--no-server', '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      ...(i ? ['--conversation', conversation] : []), '--print',
    ]);
  }
  assert.deepEqual(schema.required, ['status', 'text']);
  assert.deepEqual(schema.properties.status.enum, ['completed', 'question', 'failed']);
  assert.ok(calls[0].args.at(-1).endsWith(task.spec));
  assert.ok(calls[1].args.at(-1).endsWith('Use option "A" & keep $HOME unchanged.'));
  assert.ok(!calls[1].args.at(-1).includes(task.spec));
});

test('a structured worker failure is reported once', async () => {
  const { workers, hooks, calls } = fake([{ json: receipt('failed', 'Permission denied') }]);
  assert.deepEqual(await workers.work({ agent: 'agy', spec: 'Inspect' }, hooks),
    { text: 'Permission denied', failed: true });
  assert.equal(calls.length, 1);
});

test('ambiguous, invalid and rejected receipts never retry or prompt for input', async () => {
  for (const [turn, expected] of [
    [{ raw: 'partial output' }, /JSON/],
    [{ json: { status: 'ERROR', error: { message: 'Permission denied' } } }, /Permission denied/],
    [{ json: receipt('question', 'Proceed?', '') }, /conversation/i],
    [{ json: receipt('complete', 'Unexpected') }, /invalid report/i],
    [{ json: receipt('question', '   ') }, /invalid report/i],
    [{ json: receipt('completed', 'Ignored'), code: 1, diagnostic: 'login failed' }, /sign-in/i],
    [{ error: new Error('Cannot start') }, /Cannot start/],
  ]) {
    const { workers, hooks, calls, events } = fake([turn]);
    await assert.rejects(workers.work({ agent: 'agy', spec: 'Inspect' }, hooks), expected);
    assert.equal(calls.length, 1);
    assert.ok(events.every(event => event === 'running'));
  }
});

test('refuse a changed conversation after sending an answer and keep the original ID', async () => {
  const { workers, hooks, calls } = fake([
    { json: receipt('question', 'Choose one') },
    { json: receipt('completed', 'Unrelated', '99999999-bbbb-4444-8123-123456789abc') },
  ]);
  const task = { agent: 'agy', spec: 'Inspect' };
  await assert.rejects(workers.work(task, hooks), /conversation/i);
  assert.equal(task.conversation, conversation);
  assert.equal(calls.length, 2);
});

test('native Codex reports use tickets and never start another executable', async () => {
  for (const outcome of ['completed', 'failed']) {
    const task = { agent: 'codex', status: 'starting' };
    const { workers, hooks, calls } = fake([], (ticket, kind) => {
      assert.ok(ticket);
      assert.equal(ticket, task.ticket);
      assert.equal(kind, 'done');
      return outcome;
    });
    const result = await workers.work(task, hooks);
    assert.equal(result.failed, outcome === 'failed');
    assert.equal(task.ticket, undefined);
    assert.deepEqual(calls, []);
  }
});

test('unknown worker types launch nothing', async () => {
  const { workers, hooks, calls } = fake([]);
  await assert.rejects(workers.work({ agent: 'orca' }, hooks), /unknown worker/i);
  assert.deepEqual(calls, []);
});
