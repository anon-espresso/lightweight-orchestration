import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseTasks, Store } from './lite.mjs';

function workspace(t) {
  const path = mkdtempSync(join(tmpdir(), 'light-orchestration-test-'));
  t.after(() => rmSync(path, {recursive:true,force:true}));
  return new Store(path);
}

test('parsing keeps text literal and requires explicit provider names', () => {
  const prompt = 'Check "foo" $x \n next';
  assert.deepEqual(parseTasks(['--agy',' Check ',prompt,'--codex','Review']), [
    {agent:'agy',title:'Check',spec:prompt},{agent:'codex',title:'Review',spec:''},
  ]);
  for (const args of [[],['--other','test'],['--agy','title'],['--codex','']]) {
    assert.throws(() => parseTasks(args));
  }
});

test('one queue at a time, readable after exit, replies are single-use and run scoped', t => {
  const s = workspace(t);
  s.start();
  const other = new Store(s.root);
  assert.throws(() => other.start(), /active/);
  const id = randomUUID();
  s.save({finished:false,tasks:[{question:{id,text:'Label?'}}]});
  other.attach();
  other.submit('reply',id,'Blue');
  assert.throws(() => other.submit('reply',id,'Red'),/Already submitted/);
  assert.throws(() => other.submit('reply',randomUUID(),'No'));
  assert.equal(s.signal(id,'answer'),'Blue');
  s.save({finished:true,tasks:[]});
  s.forgetAnswer(id);
  s.release();
  assert.equal(other.status().finished,true);
  assert.equal(other.signal(id,'answer'),null);
  other.start();
  other.release();
});

test('delayed ticket checks fresh RAM, reserves once and blocks duplicate launches', async t => {
  const s = workspace(t);
  s.start();
  const ticket = randomUUID();
  s.save({limit:2,tasks:[{status:'running'},{ticket,status:'starting'}]});
  assert.deepEqual(await s.claim(ticket, () => 5 * 1024 ** 3),{deferred:ticket});
  assert.equal(s.signal(ticket,'started'),null);
  assert.deepEqual(await s.claim(ticket, () => 6 * 1024 ** 3),{accepted:ticket});
  await assert.rejects(s.claim(ticket),/no longer available/);
  s.submit('native',ticket,'completed');
  assert.throws(() => s.submit('native',ticket,'failed'),/Already submitted/);
  assert.equal(s.signal(ticket,'done'),'completed');
  s.release();
});
