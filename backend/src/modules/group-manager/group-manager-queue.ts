// SPDX-License-Identifier: AGPL-3.0-or-later
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { logger } from '../../shared/utils/logger.js';
import { executeGroupBatchJob } from './group-batch-service.js';
import {
  dispatchDueScheduledBroadcasts,
  executeGroupBroadcast,
} from './group-broadcast-service.js';

export const GROUP_MANAGER_QUEUE = 'zalo-group-manager';

export type GroupManagerJobData =
  | { kind: 'batch-job'; jobId: string }
  | { kind: 'broadcast-campaign'; campaignId: string };

let connection: Redis | null = null;
function getConnection(): Redis {
  if (!connection) {
    const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
    connection = new Redis(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: false,
      retryStrategy: (times: number) => Math.min(times * 200, 5000),
    });
    connection.on('error', (err: Error) => {
      logger.error(`[group-manager-queue] redis error: ${err.message}`);
    });
  }
  return connection;
}

let queueInstance: Queue<GroupManagerJobData> | null = null;
function getQueue(): Queue<GroupManagerJobData> {
  if (!queueInstance) {
    queueInstance = new Queue<GroupManagerJobData>(GROUP_MANAGER_QUEUE, {
      connection: getConnection() as ConnectionOptions,
      defaultJobOptions: {
        removeOnComplete: { age: 86400, count: 500 },
        removeOnFail: { age: 604800 },
        attempts: 1,
      },
    });
    queueInstance.on('error', (err) => {
      logger.error(`[group-manager-queue] queue error: ${err.message}`);
    });
  }
  return queueInstance;
}

export async function enqueueGroupBatchJob(jobId: string, runNonce = Date.now()): Promise<void> {
  const queue = getQueue();
  await queue.add('batch-job', { kind: 'batch-job', jobId }, { jobId: `gm-batch-${jobId}-${runNonce}` });
  logger.info(`[group-manager-queue] enqueued batch-job=${jobId}`);
}

export async function enqueueGroupBroadcastCampaign(campaignId: string, runNonce = Date.now()): Promise<void> {
  const queue = getQueue();
  await queue.add(
    'broadcast-campaign',
    { kind: 'broadcast-campaign', campaignId },
    { jobId: `gm-broadcast-${campaignId}-${runNonce}` },
  );
  logger.info(`[group-manager-queue] enqueued broadcast=${campaignId}`);
}

let workerInstance: Worker<GroupManagerJobData> | null = null;
let workerConnection: Redis | null = null;
let scheduleTimer: NodeJS.Timeout | null = null;

export function startGroupManagerWorker(): Worker<GroupManagerJobData> {
  if (workerInstance) return workerInstance;
  workerConnection = getConnection().duplicate();
  workerInstance = new Worker<GroupManagerJobData>(
    GROUP_MANAGER_QUEUE,
    async (job: Job<GroupManagerJobData>) => {
      if (job.data.kind === 'batch-job') {
        await executeGroupBatchJob(job.data.jobId);
      } else {
        await executeGroupBroadcast(job.data.campaignId);
      }
    },
    {
      connection: workerConnection as ConnectionOptions,
      concurrency: 1,
    },
  );
  workerInstance.on('completed', (job) => {
    logger.info(`[group-manager-worker] completed kind=${job.data.kind}`);
  });
  workerInstance.on('failed', (job, err) => {
    logger.error(`[group-manager-worker] failed kind=${job?.data.kind}: ${err.message}`);
  });
  workerInstance.on('error', (err) => {
    logger.error(`[group-manager-worker] error: ${err.message}`);
  });

  if (!scheduleTimer) {
    scheduleTimer = setInterval(() => {
      dispatchDueScheduledBroadcasts((id) => enqueueGroupBroadcastCampaign(id)).catch((err) => {
        logger.warn(`[group-manager-scheduler] error: ${err?.message ?? err}`);
      });
    }, 30_000);
    scheduleTimer.unref();
  }

  logger.info('[group-manager-worker] started');
  return workerInstance;
}

export async function stopGroupManagerWorker(): Promise<void> {
  if (scheduleTimer) {
    clearInterval(scheduleTimer);
    scheduleTimer = null;
  }
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (workerConnection) {
    await workerConnection.quit();
    workerConnection = null;
  }
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
  if (connection) {
    await connection.quit();
    connection = null;
  }
}
