const STABLE_MS = 4_000;
const MIN_SAMPLES = 3;
const MAX_SAMPLE_GAP_MS = 10_000;
const START_INTERVAL_MS = 8_000;

// Track each threshold independently. Fluctuations near 5 GiB should never
// prevent a first worker from starting while at least 2 GiB stays available.
class Threshold {
  since = 0;
  samples = 0;
  last = null;

  check(enough, now) {
    const stale = this.last !== null && (now < this.last || now - this.last > MAX_SAMPLE_GAP_MS);
    if (!enough || stale) {
      this.samples = 0;
      this.last = null;
    }
    if (!enough) return false;
    if (this.last === null) this.since = now;
    if (now !== this.last) this.samples++;
    this.last = now;
    return this.samples >= MIN_SAMPLES && now - this.since >= STABLE_MS;
  }
}

/** Controls new launches only. A reduced limit never stops existing work. */
export class Admission {
  #first = new Threshold();
  #second = new Threshold();
  #lastStart = -Infinity;

  // Count all occupied slots, including pending launches and workers awaiting input.
  decide(availableMiB, occupied, now = Date.now()) {
    const known = Number.isFinite(availableMiB) && availableMiB >= 0;
    const one = this.#first.check(known && availableMiB >= 2048, now);
    const two = this.#second.check(known && availableMiB > 5120, now);
    const limit = two ? 2 : one ? 1 : 0;
    const wait = reason => ({ limit, canStart: false, reason });

    // A clock adjustment must not cause an indefinite hold.
    if (now < this.#lastStart) this.#lastStart = now;
    if (!known) return wait('Waiting for an available memory reading.');
    if (availableMiB < 2048) return wait('Low memory. New tasks will start when memory recovers.');
    if (!Number.isSafeInteger(occupied) || occupied < 0) return wait('Waiting for worker status.');
    if (occupied >= 2) return wait('Both worker slots are in use.');
    if (!one) return wait('Checking that available memory is stable.');
    if (occupied === 1 && !two) {
      return wait(availableMiB > 5120
        ? 'Checking memory for a second worker.'
        : 'Waiting for a free slot or more memory.');
    }
    if (now - this.#lastStart < START_INTERVAL_MS) return wait('Waiting for the last launch to settle.');
    return { limit, canStart: true, reason: 'Ready to start a worker.' };
  }

  started(now = Date.now()) {
    this.#lastStart = now;
    // Recheck headroom after a launch, once the worker begins allocating memory.
    this.#second = new Threshold();
  }
}
