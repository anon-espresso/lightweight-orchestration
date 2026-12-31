import { freemem, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Admission } from './policy.mjs';

const mib = 1024 ** 2;
const settled = task => ['failed', 'completed'].includes(task.status);
const slots = tasks => tasks.filter(t => t.occupied).length;

export class Queue {
  constructor(tasks, { engine, memory = () => Math.floor(freemem() / mib), now = Date.now,
                       publish = () => {}, checkAnswers = () => null }) {
    this.tasks = tasks.map(task => ({ ...task, status: 'queued', occupied: false }));
    this.engine = engine;
    this.gate = new Admission();
    this.memory = memory;
    this.now = now;
    this.publish = publish;
    this.checkAnswers = checkAnswers;
    this.finished = false;
    this.totalMiB = Math.ceil(totalmem() / mib);
  }

  snapshot() {
    const { availableMiB, totalMiB, finished, reason, limit } = this;
    return { availableMiB, totalMiB, finished, reason, limit,
      tasks: this.tasks.map(({title, status, detail, question, agent, ticket, conversation}) => ({
        title, status, detail, agent, ticket, conversation, ...(question && {question: { ...question }}),
      })) };
  }

  async launch(task) {
    task.occupied = true;
    task.status = 'starting';
    this.gate.started(this.now());
    try {
      const report = await this.engine.work(task, {
        running: () => {
          if (task.agent === 'codex') this.gate.started(this.now());
          task.status = 'running';
        },
        // A resident worker keeps its slot. A finished agy turn can release
        // memory and rejoin the queue when the user replies.
        ask: async (text, keepSlot = true) => {
          task.question = { id: randomUUID(), text };
          task.status = 'waiting';
          task.occupied = keepSlot;
          const answer = await new Promise(resolve => { task.answer = resolve; });
          task.status = 'running';
          return answer;
        },
      });
      task.detail = report.text;
      task.status = report.failed ? 'failed' : 'completed';
    } catch (error) {
      task.detail = error.message;
      task.status = 'failed';
    } finally {
      task.occupied = false;
    }
  }

  // One loop owns admission. Every launch reserves a slot synchronously,
  // before any process starts. Reads from the browser never drive this loop.
  step() {
    for (const task of this.tasks) {
      if (!task.question) continue;
      const body = this.checkAnswers(task.question.id);
      if (!body) continue;
      delete task.question;
      task.body = body;
      if (task.occupied) this.resume(task);
      else task.status = 'queued';
    }
    const queued = this.tasks.find(t => t.status === 'queued' && t.answer)
      ?? this.tasks.find(t => t.status === 'queued');
    this.availableMiB = this.memory();
    const decision = this.gate.decide(this.availableMiB, slots(this.tasks), this.now());
    this.limit = decision.limit;
    this.finished = this.tasks.every(settled);
    if (this.finished) {
      this.reason = this.tasks.some(t => t.status === 'failed') ? 'Finished with errors.' : 'All tasks finished.';
    } else if (this.tasks.some(t => t.ticket && t.status === 'starting')) {
      this.reason = this.limit < slots(this.tasks)
        ? 'Waiting for memory before starting a Codex worker.' : 'Waiting for Codex to start the worker.';
    } else if (queued && decision.canStart) {
      this.reason = 'Starting a worker.';
      if (queued.answer) {
        this.gate.started(this.now());
        this.resume(queued);
      } else {
        void this.launch(queued);
      }
    } else if (queued) {
      this.reason = decision.reason;
    } else {
      this.reason = this.tasks.some(t => t.question) ? 'Waiting for an answer in Codex.' : 'Work is in progress.';
    }
    this.publish(this.snapshot());
  }

  resume(task) {
    task.occupied = true;
    task.status = 'starting';
    task.answer(task.body);
    delete task.answer;
    delete task.body;
  }

  async run() {
    do {
      this.step();
      if (!this.finished) await sleep(2_000);
    } while (!this.finished);
    return this.snapshot();
  }
}
