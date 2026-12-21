// SPDX-License-Identifier: AGPL-3.0-or-later
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { logger } from '../../shared/utils/logger.js';
import { executeCampaignRun } from './interaction-campaign-service.js';

export const INTERACTION_CAMPAIGN_QUEUE = 'zalo-interaction-campaign';

export interface InteractionCampaignJobData {
  campaignId: string;
}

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
      logger.error(`[interaction-queue] redis error: ${err.message}`);
    });
  }
  return connection;
}

let queueInstance: Queue<InteractionCampaignJobData> | null = null;
function getQueue(): Queue<InteractionCampaignJobData> {
  if (!queueInstance) {
    queueInstance = new Queue<InteractionCampaignJobData>(INTERACTION_CAMPAIGN_QUEUE, {
      connection: getConnection() as ConnectionOptions,
      defaultJobOptions: {
        removeOnComplete: { age: 86400, count: 500 },
        removeOnFail: { age: 604800 },
        attempts: 1,
      },
    });
    queueInstance.on('error', (err) => {
      logger.error(`[interaction-queue] queue error: ${err.message}`);
    });
  }
  return queueInstance;
}

export async function enqueueInteractionCampaign(campaignId: string, runNonce = Date.now()): Promise<void> {
  const queue = getQueue();
  await queue.add('run-interaction-campaign', { campaignId }, { jobId: `ic-${campaignId}-${runNonce}` });
  logger.info(`[interaction-queue] enqueued campaignId=${campaignId}`);
}

let workerInstance: Worker<InteractionCampaignJobData> | null = null;
let workerConnection: Redis | null = null;

export function startInteractionCampaignWorker(): Worker<InteractionCampaignJobData> {
  if (workerInstance) return workerInstance;
  workerConnection = getConnection().duplicate();
  workerInstance = new Worker<InteractionCampaignJobData>(
    INTERACTION_CAMPAIGN_QUEUE,
    async (job: Job<InteractionCampaignJobData>) => {
      await executeCampaignRun(job.data.campaignId);
    },
    {
      connection: workerConnection as ConnectionOptions,
      concurrency: 1,
    },
  );
  workerInstance.on('completed', (job) => {
    logger.info(`[interaction-worker] finished campaignId=${job.data.campaignId}`);
  });
  workerInstance.on('failed', (job, err) => {
    logger.error(`[interaction-worker] failed campaignId=${job?.data.campaignId}: ${err.message}`);
  });
  workerInstance.on('error', (err) => {
    logger.error(`[interaction-worker] error: ${err.message}`);
  });
  logger.info('[interaction-worker] started');
  return workerInstance;
}

export async function stopInteractionCampaignWorker(): Promise<void> {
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
