/**
 * In-process job queue with concurrency, retries and backoff.
 *
 * Why not BullMQ/Redis yet: at 100 users a separate Redis adds an extra moving part to run
 * and debug. Inserts are idempotent (UNIQUE user/source/external_event_id), so retries are
 * safe. To scale out, implement `JobQueue` with BullMQ. Callers only use `add()`.
 * Limitation: jobs in flight are lost if the process crashes (see docs/DECISIONS_AND_LIMITATIONS.md).
 */
import { randomBytes } from 'node:crypto';
import { logger } from '../lib/logger';

export const newJobId = () => randomBytes(4).toString('hex');

export interface JobQueue<T> {
  add(data: T, id?: string): string;
  stats(): QueueStats;
  /** Resolve when nothing is queued or running (handy in tests and scripts). */
  drain(): Promise<void>;
}

export interface QueueStats {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  retried: number;
  recentFailures: { jobId: string; at: string; error: string; attempts: number }[];
}

interface Job<T> {
  id: string;
  data: T;
  attempts: number;
}

export interface QueueOptions<T> {
  concurrency?: number;
  /** Delay before each retry; length = number of retries. */
  backoffMs?: number[];
  handler: (data: T, jobId: string, attempt: number) => Promise<void>;
  onFailed?: (data: T, jobId: string, err: Error) => Promise<void> | void;
  onRetry?: (data: T, jobId: string, err: Error, attempt: number) => Promise<void> | void;
}

export class InMemoryQueue<T> implements JobQueue<T> {
  private waiting: Job<T>[] = [];
  private active = 0;
  private delayed = 0;
  private counters = { completed: 0, failed: 0, retried: 0 };
  private recentFailures: QueueStats['recentFailures'] = [];
  private idleWaiters: (() => void)[] = [];
  private readonly concurrency: number;
  private readonly backoff: number[];

  constructor(private opts: QueueOptions<T>) {
    this.concurrency = opts.concurrency ?? 4;
    this.backoff = opts.backoffMs ?? [1_000, 5_000, 20_000];
  }

  add(data: T, id: string = newJobId()): string {
    this.waiting.push({ id, data, attempts: 0 });
    setImmediate(() => this.pump());
    return id;
  }

  stats(): QueueStats {
    return {
      waiting: this.waiting.length + this.delayed,
      active: this.active,
      ...this.counters,
      recentFailures: [...this.recentFailures],
    };
  }

  drain(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private isIdle() {
    return this.waiting.length === 0 && this.active === 0 && this.delayed === 0;
  }

  private pump() {
    while (this.active < this.concurrency && this.waiting.length) {
      const job = this.waiting.shift()!;
      this.active++;
      this.run(job).finally(() => {
        this.active--;
        this.pump();
        if (this.isIdle()) this.idleWaiters.splice(0).forEach((r) => r());
      });
    }
  }

  private async run(job: Job<T>) {
    job.attempts++;
    try {
      await this.opts.handler(job.data, job.id, job.attempts);
      this.counters.completed++;
    } catch (err) {
      const e = err as Error;
      const delay = this.backoff[job.attempts - 1];
      if (delay !== undefined) {
        this.counters.retried++;
        logger.warn({ jobId: job.id, attempt: job.attempts, err: e.message, retryInMs: delay }, 'Job failed, will retry');
        await this.opts.onRetry?.(job.data, job.id, e, job.attempts);
        this.delayed++;
        setTimeout(() => {
          this.delayed--;
          this.waiting.push(job);
          this.pump();
        }, delay).unref?.();
      } else {
        this.counters.failed++;
        this.recentFailures.unshift({ jobId: job.id, at: new Date().toISOString(), error: e.message, attempts: job.attempts });
        this.recentFailures.splice(20);
        logger.error({ jobId: job.id, err: e }, 'Job failed permanently');
        await this.opts.onFailed?.(job.data, job.id, e);
      }
    }
  }
}
