import { setLastError } from '../db/connections';
import { trace } from '../lib/trace';
import { processJob, type IngestJob } from './pipeline';
import { InMemoryQueue, newJobId } from './queue';

export const ingestQueue = new InMemoryQueue<IngestJob>({
  concurrency: 4,
  handler: async (job, jobId) => {
    await processJob(job, jobId);
  },
  onRetry: (job, jobId, err, attempt) =>
    trace({
      stage: 'retry', message: `Attempt ${attempt} failed: ${err.message}`, jobId,
      userId: job.userId, connectionId: job.connectionId, signalType: job.signalType, requestId: job.requestId,
    }),
  onFailed: async (job, jobId, err) => {
    await setLastError(job.connectionId, `Ingestion failed: ${err.message}`);
    await trace({
      stage: 'failed', message: err.message, jobId, detail: { stack: err.stack?.split('\n').slice(0, 5) },
      userId: job.userId, connectionId: job.connectionId, signalType: job.signalType, requestId: job.requestId,
    });
  },
});

/** Queue a job and record it in the trace. Returns the jobId (also shown in /debug). */
export async function enqueue(job: IngestJob): Promise<string> {
  const jobId = newJobId();
  await trace({
    stage: 'queued',
    message: job.kind === 'raw' ? `Queued ${job.payloads.length} raw payload(s)` : 'Queued provider notification',
    jobId, userId: job.userId, connectionId: job.connectionId, signalType: job.signalType, requestId: job.requestId,
  });
  ingestQueue.add(job, jobId); // after the trace, so 'queued' always precedes 'stored'
  return jobId;
}

export { processJob, type IngestJob } from './pipeline';
