// SPDX-License-Identifier: AGPL-3.0-or-later
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { Server } from 'socket.io';
import { logger } from '../../shared/utils/logger.js';
import { withTenant } from '../../shared/tenant/tenant-context.js';
import {
  cleanupExpiredBotLogs,
  processIncomingMessageForBot,
  type IncomingBotMessagePayload,
} from './auto-reply-engine.js';

export const AUTO_REPLY_QUEUE = 'zalo-auto-reply';

let connection: Redis | null = null;
let queueInstance: Queue<IncomingBotMessagePayload> | null = null;
let workerInstance: Worker<IncomingBotMessagePayload> | null = null;
let workerConnection: Redis | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;
let socketIoRef: Server | null = null;

export function setAutoReplySocketIo(io: Server | null): void {
  socketIoRef = io;
}

function getConnection(): Redis {
  if (!connection) {
    const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
    connection = new Redis(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      retryStrategy: (times: number) => Math.min(times * 300, 5000),
    });
    connection.on('error', (err: Error) => {
      logger.warn(`[auto-reply-queue] redis error: ${err.message}`);
    });
  }
  return connection;
}

function getQueue(): Queue<IncomingBotMessagePayload> {
  if (!queueInstance) {
    queueInstance = new Queue<IncomingBotMessagePayload>(AUTO_REPLY_QUEUE, {
      connection: getConnection() as ConnectionOptions,
      defaultJobOptions: {
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 86400, count: 500 },
        attempts: 1,
      },
    });
    queueInstance.on('error', (err) => {
      logger.warn(`[auto-reply-queue] queue error: ${err.message}`);
    });
  }
  return queueInstance;
}

async function runBotPayload(payload: IncomingBotMessagePayload): Promise<void> {
  await withTenant(payload.orgId, async () => {
    await processIncomingMessageForBot(payload, { io: socketIoRef });
  });
}

export async function enqueueAutoReplyIncoming(payload: IncomingBotMessagePayload): Promise<void> {
  if (payload.isBackfill || payload.isSelf) return;
  try {
    const queue = getQueue();
    const safeMsgKey = String(payload.inboundMessageId || payload.messageDbId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_');
    await queue.add('incoming', payload, {
      jobId: `bot-${payload.zaloAccountId}-${safeMsgKey}`,
    });
  } catch (err: any) {
    logger.warn(`[auto-reply-queue] fallback setImmediate vì Redis chưa sẵn sàng: ${err?.message ?? err}`);
    setImmediate(() => {
      runBotPayload(payload).catch((e) => {
        logger.warn(`[auto-reply-queue] fallback execution error: ${e?.message ?? e}`);
      });
    });
  }
}

export function startAutoReplyWorker(): Worker<IncomingBotMessagePayload> {
  if (workerInstance) return workerInstance;
  workerConnection = getConnection().duplicate();
  workerInstance = new Worker<IncomingBotMessagePayload>(
    AUTO_REPLY_QUEUE,
    async (job: Job<IncomingBotMessagePayload>) => {
      await runBotPayload(job.data);
    },
    {
      connection: workerConnection as ConnectionOptions,
      concurrency: 4,
    },
  );

  workerInstance.on('failed', (job, err) => {
    logger.warn(`[auto-reply-worker] failed job=${job?.id}: ${err.message}`);
  });
  workerInstance.on('error', (err) => {
    logger.warn(`[auto-reply-worker] error: ${err.message}`);
  });

  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      cleanupExpiredBotLogs().catch((err) => {
        logger.warn(`[auto-reply-cleanup] error: ${err?.message ?? err}`);
      });
    }, 6 * 3600_000);
    cleanupTimer.unref();
  }

  logger.info('[auto-reply-worker] started');
  return workerInstance;
}

export async function stopAutoReplyWorker(): Promise<void> {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (workerConnection) {
    await workerConnection.quit().catch(() => {});
    workerConnection = null;
  }
  if (queueInstance) {
    await queueInstance.close().catch(() => {});
    queueInstance = null;
  }
  if (connection) {
    await connection.quit().catch(() => {});
    connection = null;
  }
}
