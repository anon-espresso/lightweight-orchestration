import assert from 'node:assert/strict';
import test from 'node:test';
import { Admission } from './policy.mjs';

function stable(gate, memory, occupied = 0, start = 0) {
  gate.decide(memory, occupied, start);
  gate.decide(memory, occupied, start + 2_000);
  return gate.decide(memory, occupied, start + 4_000);
}

test('a first worker needs three distinct samples over at least four seconds', () => {
  const gate = new Admission();
  assert.equal(gate.decide(2048, 0, 0).canStart, false);
  assert.equal(gate.decide(2048, 0, 0).canStart, false);
  assert.equal(gate.decide(2048, 0, 4_000).canStart, false);
  assert.equal(gate.decide(2048, 0, 6_000).canStart, true);
  const rapid = new Admission();
  for (const t of [0, 1_000, 2_000, 3_999]) {
    assert.equal(rapid.decide(6000, 0, t).canStart, false);
  }
  assert.equal(rapid.decide(6000, 0, 4_000).canStart, true);
});

test('2 GiB is enough for one worker and a second requires more than 5 GiB', () => {
  for (const [memory, limit] of [[0, 0], [2047.99, 0], [2048, 1], [5120, 1], [5120.01, 2]]) {
    for (const occupied of [0, 1, 2, 3]) {
      const result = stable(new Admission(), memory, occupied);
      assert.equal(result.limit, limit);
      assert.equal(result.canStart, occupied < limit);
      assert.ok(result.reason.length > 0);
    }
  }
});

test('a dip immediately blocks new starts and recovery needs fresh samples', () => {
  const gate = new Admission();
  assert.equal(stable(gate, 6000).limit, 2);
  assert.equal(gate.decide(5120, 1, 6_000).limit, 1);
  assert.equal(gate.decide(6000, 1, 8_000).canStart, false);
  assert.equal(gate.decide(6000, 1, 10_000).canStart, false);
  assert.equal(gate.decide(6000, 1, 12_000).canStart, true);
  const low = gate.decide(1400, 2, 14_000);
  assert.equal(low.limit, 0);
  assert.equal(low.canStart, false);
  assert.equal(gate.decide(6000, 0, 16_000).canStart, false);
  assert.equal(gate.decide(3000, 0, 18_000).canStart, false);
  const recovered = gate.decide(6000, 0, 20_000);
  assert.equal(recovered.limit, 1);
  assert.equal(recovered.canStart, true);
});

test('unavailable readings, invalid slot counts and stale history cannot admit work', () => {
  for (const bad of [null, undefined, NaN, Infinity, -1, '8192']) {
    const gate = new Admission();
    stable(gate, 6000);
    const missing = gate.decide(bad, 0, 6_000);
    assert.equal(missing.limit, 0);
    assert.equal(missing.canStart, false);
    assert.equal(gate.decide(6000, 0, 8_000).canStart, false);
    assert.equal(gate.decide(6000, bad, 10_000).canStart, false);
    assert.equal(gate.decide(6000, bad, 12_000).canStart, false);
    assert.equal(gate.decide(6000, 0, 30_000).limit, 0);
  }
});

test('launches are staggered and a second worker needs fresh post-launch headroom', () => {
  const gate = new Admission();
  assert.equal(stable(gate, 6000).canStart, true);
  gate.started(4_000);
  assert.equal(gate.decide(6000, 1, 6_000).limit, 1);
  assert.equal(gate.decide(6000, 1, 8_000).limit, 1);
  assert.equal(gate.decide(6000, 1, 10_000).canStart, false);
  assert.equal(gate.decide(6000, 0, 11_999).canStart, false);
  assert.equal(gate.decide(6000, 1, 12_000).canStart, true);
  gate.started(12_000);
  assert.equal(stable(gate, 6500, 2, 16_000).canStart, false);
});

test('a clock rollback discards stale readings and cannot block the queue forever', () => {
  const gate = new Admission();
  stable(gate, 6000, 0, 1_000_000);
  gate.started(1_004_000);
  assert.equal(gate.decide(6000, 0, 0).limit, 0);
  assert.equal(stable(gate, 6000, 0, 2_000).canStart, false);
  assert.equal(gate.decide(6000, 0, 8_000).canStart, true);
});
