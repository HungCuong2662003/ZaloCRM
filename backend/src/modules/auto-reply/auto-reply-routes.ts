// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server } from 'socket.io';
import ExcelJS from 'exceljs';
import { prisma } from '../../shared/database/prisma-client.js';
import { authMiddleware } from '../auth/auth-middleware.js';
import { getUserFullName } from '../chat/chat-helpers.js';
import { getZaloScope } from '../zalo/zalo-scope.js';
import { zaloOps } from '../../shared/zalo-operations.js';
import { emitChatMessage } from '../../shared/realtime/emit-chat.js';
import { testAiProviderConnection } from './auto-reply-ai-client.js';
import {
  bulkApplyBotConfig,
  getOrCreateAccountBotConfig,
  getOrCreateSystemDefaultConfig,
  listBotsWithAccounts,
  resolveEffectiveBotConfig,
  sanitizeBotConfigRow,
  toggleAllBots,
  toggleBotAccount,
  upsertBotConfig,
  type BotConfigUpsertInput,
} from './auto-reply-config-service.js';
import { decryptBotSecret, sanitizeSecretFromText } from './auto-reply-crypto.js';
import {
  cleanupExpiredBotLogs,
  evaluateBotReply,
  markBotSentMessageId,
  recordHumanTakeover,
} from './auto-reply-engine.js';
import {
  createKnowledgeBase,
  createKnowledgeItem,
  deleteKnowledgeBase,
  deleteKnowledgeItem,
  importKnowledgeFile,
  listKnowledgeBases,
  listKnowledgeItems,
  updateKnowledgeBase,
  updateKnowledgeItem,
  type KnowledgeCategory,
} from './auto-reply-knowledge-service.js';

function parseDate(value?: string, endOfDay = false): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`)
    : new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function autoReplyRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authMiddleware);

  const BASE = '/api/v1/auto-reply';

  async function resolveAllowedAccountIds(request: any): Promise<string[] | undefined> {
    const user = request.user!;
    const scope = await getZaloScope(user.id, user.orgId, user.role);
    return scope.isOrgAdmin ? undefined : scope.accessibleIds;
  }

  function assertAccountAllowed(allowedIds: string[] | undefined, accountId: string) {
    if (allowedIds && !allowedIds.includes(accountId)) {
      const err: any = new Error('Bạn không có quyền truy cập tài khoản Zalo này');
      err.statusCode = 403;
      throw err;
    }
  }

  function buildLogsWhere(
    orgId: string,
    allowedIds: string[] | undefined,
    q: {
      accountId?: string;
      status?: string;
      replyMode?: string;
      includeSimulation?: string;
      q?: string;
      fromDate?: string;
      toDate?: string;
    },
  ) {
    const where: any = { orgId };
    if (allowedIds) where.zaloAccountId = { in: allowedIds };
    if (q.accountId) {
      assertAccountAllowed(allowedIds, q.accountId);
      where.zaloAccountId = q.accountId;
    }
    if (q.status) where.status = q.status;
    if (q.replyMode) where.replyMode = q.replyMode;
    if (q.includeSimulation !== 'true') where.isSimulation = false;
    const from = parseDate(q.fromDate, false);
    const to = parseDate(q.toDate, true);
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = from;
      if (to) where.createdAt.lte = to;
    }
    if (q.q?.trim()) {
      const search = q.q.trim();
      where.OR = [
        { inboundContent: { contains: search, mode: 'insensitive' } },
        { replyContent: { contains: search, mode: 'insensitive' } },
        { senderName: { contains: search, mode: 'insensitive' } },
        { errorMessage: { contains: search, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async function resolveOptionalBotConfigId(
    orgId: string,
    allowedIds: string[] | undefined,
    botConfigId?: string | null,
    zaloAccountId?: string | null,
  ): Promise<string | null> {
    if (botConfigId) return botConfigId;
    if (zaloAccountId) {
      assertAccountAllowed(allowedIds, zaloAccountId);
      const cfg = await getOrCreateAccountBotConfig(orgId, zaloAccountId);
      return cfg.id;
    }
    return null;
  }

  // ── 1. Danh sách Bot theo tài khoản & thao tác hàng loạt ───────────────────
  app.get(`${BASE}/bots`, async (request) => {
    const allowedIds = await resolveAllowedAccountIds(request);
    return listBotsWithAccounts(request.user!.orgId, allowedIds);
  });

  app.post<{ Body: { enabled: boolean } }>(`${BASE}/bots/toggle-all`, async (request) => {
    const allowedIds = await resolveAllowedAccountIds(request);
    return toggleAllBots(request.user!.orgId, Boolean(request.body?.enabled), allowedIds);
  });

  app.post<{ Body: { accountIds: string[]; patch: BotConfigUpsertInput } }>(
    `${BASE}/bots/bulk-config`,
    async (request, reply) => {
      const allowedIds = await resolveAllowedAccountIds(request);
      const accountIds = Array.isArray(request.body?.accountIds) ? request.body.accountIds.map(String) : [];
      if (!accountIds.length) {
        return reply.status(400).send({ error: 'Chưa chọn tài khoản để cấu hình hàng loạt' });
      }
      for (const id of accountIds) assertAccountAllowed(allowedIds, id);
      return bulkApplyBotConfig(request.user!.orgId, accountIds, request.body?.patch ?? {});
    },
  );

  app.patch<{ Params: { accountId: string }; Body: { enabled: boolean } }>(
    `${BASE}/bots/:accountId/toggle`,
    async (request) => {
      const allowedIds = await resolveAllowedAccountIds(request);
      assertAccountAllowed(allowedIds, request.params.accountId);
      return toggleBotAccount(request.user!.orgId, request.params.accountId, Boolean(request.body?.enabled));
    },
  );

  // ── 2. Cấu hình mặc định & theo tài khoản ──────────────────────────────────
  app.get(`${BASE}/configs/default`, async (request) => {
    const row = await getOrCreateSystemDefaultConfig(request.user!.orgId);
    return sanitizeBotConfigRow(row);
  });

  app.put<{ Body: BotConfigUpsertInput }>(`${BASE}/configs/default`, async (request) => {
    return upsertBotConfig(request.user!.orgId, null, request.body ?? {});
  });

  app.get<{ Params: { accountId: string } }>(`${BASE}/configs/:accountId`, async (request) => {
    const allowedIds = await resolveAllowedAccountIds(request);
    assertAccountAllowed(allowedIds, request.params.accountId);
    const [raw, effective] = await Promise.all([
      getOrCreateAccountBotConfig(request.user!.orgId, request.params.accountId),
      resolveEffectiveBotConfig(request.user!.orgId, request.params.accountId),
    ]);
    const { decryptedApiKey: _omit, ...safeEffective } = effective;
    return {
      raw: sanitizeBotConfigRow(raw),
      effective: safeEffective,
    };
  });

  app.put<{ Params: { accountId: string }; Body: BotConfigUpsertInput }>(
    `${BASE}/configs/:accountId`,
    async (request) => {
      const allowedIds = await resolveAllowedAccountIds(request);
      assertAccountAllowed(allowedIds, request.params.accountId);
      return upsertBotConfig(request.user!.orgId, request.params.accountId, request.body ?? {});
    },
  );

  app.post<{
    Body: {
      accountId?: string | null;
      provider: string;
      baseUrl?: string | null;
      apiKey?: string;
      model: string;
    };
  }>(`${BASE}/configs/test-ai`, async (request) => {
    const orgId = request.user!.orgId;
    const body = request.body ?? ({} as any);
    let resolvedKey = String(body.apiKey ?? '').trim();
    if (!resolvedKey) {
      if (body.accountId) {
        const eff = await resolveEffectiveBotConfig(orgId, body.accountId);
        resolvedKey = eff.decryptedApiKey;
      } else {
        const def = await getOrCreateSystemDefaultConfig(orgId);
        resolvedKey = def.aiApiKeyEncrypted ? decryptBotSecret(def.aiApiKeyEncrypted) : '';
      }
    }
    return testAiProviderConnection({
      provider: body.provider || 'openai',
      baseUrl: body.baseUrl,
      apiKey: resolvedKey,
      model: body.model || 'gpt-4o-mini',
    });
  });

  // Danh sách nhóm hiện có để chọn nhanh phạm vi/loại trừ
  app.get(`${BASE}/groups`, async (request) => {
    const orgId = request.user!.orgId;
    const groups = await prisma.zaloSourceGroup.findMany({
      where: { orgId },
      select: { groupId: true, name: true, totalMembers: true },
      orderBy: [{ name: 'asc' }],
      take: 500,
    });
    return { items: groups };
  });

  // ── 3. Quy tắc từ khóa ────────────────────────────────────────────────────
  app.get<{ Querystring: { botConfigId?: string; q?: string } }>(`${BASE}/keywords`, async (request) => {
    const orgId = request.user!.orgId;
    const q = request.query?.q?.trim();
    const botConfigId = request.query?.botConfigId?.trim();
    const where: any = { orgId };
    if (botConfigId === 'global') where.botConfigId = null;
    else if (botConfigId) where.OR = [{ botConfigId: null }, { botConfigId }];
    if (q) {
      where.AND = [
        ...(where.AND ?? []),
        { OR: [{ name: { contains: q, mode: 'insensitive' } }, { replyContent: { contains: q, mode: 'insensitive' } }] },
      ];
    }
    const items = await prisma.zaloBotKeywordRule.findMany({
      where,
      orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }],
    });
    return { items };
  });

  app.post<{
    Body: {
      botConfigId?: string | null;
      zaloAccountId?: string | null;
      name: string;
      keywords: string[];
      matchType?: 'exact' | 'contains';
      replyContent: string;
      priority?: number;
      enabled?: boolean;
    };
  }>(`${BASE}/keywords`, async (request, reply) => {
    const b = request.body ?? ({} as any);
    if (!String(b.name ?? '').trim() || !String(b.replyContent ?? '').trim()) {
      return reply.status(400).send({ error: 'Vui lòng nhập tên quy tắc và nội dung trả lời' });
    }
    const keywords = Array.isArray(b.keywords)
      ? b.keywords.map((k: unknown) => String(k).trim()).filter(Boolean)
      : [];
    if (!keywords.length) {
      return reply.status(400).send({ error: 'Vui lòng nhập ít nhất 1 từ khóa' });
    }
    const allowedIds = await resolveAllowedAccountIds(request);
    const resolvedBotConfigId = await resolveOptionalBotConfigId(
      request.user!.orgId,
      allowedIds,
      b.botConfigId,
      b.zaloAccountId,
    );
    const created = await prisma.zaloBotKeywordRule.create({
      data: {
        id: randomUUID(),
        orgId: request.user!.orgId,
        botConfigId: resolvedBotConfigId,
        name: String(b.name).trim(),
        keywords,
        matchType: b.matchType === 'exact' ? 'exact' : 'contains',
        replyContent: String(b.replyContent).trim(),
        priority: Number(b.priority ?? 100),
        enabled: b.enabled !== false,
      },
    });
    return created;
  });

  app.put<{
    Params: { id: string };
    Body: Partial<{
      botConfigId: string | null;
      name: string;
      keywords: string[];
      matchType: 'exact' | 'contains';
      replyContent: string;
      priority: number;
      enabled: boolean;
    }>;
  }>(`${BASE}/keywords/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloBotKeywordRule.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'Không tìm thấy quy tắc từ khóa' });
    const b = request.body ?? {};
    return prisma.zaloBotKeywordRule.update({
      where: { id: existing.id },
      data: {
        ...(b.botConfigId !== undefined ? { botConfigId: b.botConfigId || null } : {}),
        ...(b.name !== undefined ? { name: b.name.trim() } : {}),
        ...(b.keywords !== undefined
          ? { keywords: b.keywords.map((k) => String(k).trim()).filter(Boolean) }
          : {}),
        ...(b.matchType !== undefined ? { matchType: b.matchType === 'exact' ? 'exact' : 'contains' } : {}),
        ...(b.replyContent !== undefined ? { replyContent: b.replyContent.trim() } : {}),
        ...(b.priority !== undefined ? { priority: Number(b.priority) } : {}),
        ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
      },
    });
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/keywords/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloBotKeywordRule.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'Không tìm thấy quy tắc từ khóa' });
    await prisma.zaloBotKeywordRule.delete({ where: { id: existing.id } });
    return { deleted: true, id: existing.id };
  });

  // ── 4. Kho kiến thức & Import TXT/CSV/XLSX/PDF ─────────────────────────────
  app.get<{ Querystring: { botConfigId?: string; isShared?: string } }>(
    `${BASE}/knowledge-bases`,
    async (request) => {
      const items = await listKnowledgeBases(request.user!.orgId, request.query);
      return { items };
    },
  );

  app.post<{ Body: any }>(`${BASE}/knowledge-bases`, async (request, reply) => {
    const b = (request.body ?? {}) as any;
    if (!String(b.name ?? '').trim()) {
      return reply.status(400).send({ error: 'Vui lòng nhập tên bộ kiến thức' });
    }
    const allowedIds = await resolveAllowedAccountIds(request);
    const botConfigId =
      b.isShared === false
        ? await resolveOptionalBotConfigId(request.user!.orgId, allowedIds, b.botConfigId, b.zaloAccountId)
        : null;
    return createKnowledgeBase(request.user!.orgId, { ...b, botConfigId });
  });

  app.put<{ Params: { id: string }; Body: any }>(`${BASE}/knowledge-bases/:id`, async (request) => {
    return updateKnowledgeBase(request.user!.orgId, request.params.id, (request.body ?? {}) as any);
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/knowledge-bases/:id`, async (request) => {
    return deleteKnowledgeBase(request.user!.orgId, request.params.id);
  });

  app.get<{ Params: { id: string }; Querystring: { q?: string; category?: string } }>(
    `${BASE}/knowledge-bases/:id/items`,
    async (request) => {
      const items = await listKnowledgeItems(request.user!.orgId, request.params.id, request.query);
      return { items };
    },
  );

  app.post<{ Params: { id: string }; Body: any }>(
    `${BASE}/knowledge-bases/:id/items`,
    async (request, reply) => {
      const b = (request.body ?? {}) as any;
      if (!String(b.title ?? '').trim() || !String(b.content ?? '').trim()) {
        return reply.status(400).send({ error: 'Vui lòng nhập tiêu đề và nội dung kiến thức' });
      }
      return createKnowledgeItem(request.user!.orgId, request.params.id, b);
    },
  );

  app.put<{ Params: { id: string; itemId: string }; Body: any }>(
    `${BASE}/knowledge-bases/:id/items/:itemId`,
    async (request) => {
      return updateKnowledgeItem(request.user!.orgId, request.params.itemId, (request.body ?? {}) as any);
    },
  );

  app.delete<{ Params: { id: string; itemId: string } }>(
    `${BASE}/knowledge-bases/:id/items/:itemId`,
    async (request) => {
      return deleteKnowledgeItem(request.user!.orgId, request.params.itemId);
    },
  );

  app.post<{ Params: { id: string }; Querystring: { category?: KnowledgeCategory } }>(
    `${BASE}/knowledge-bases/:id/import`,
    async (request, reply) => {
      const file = await (request as any).file();
      if (!file) return reply.status(400).send({ error: 'Chưa chọn tệp để import' });
      const buffer = await file.toBuffer();
      const category = (request.query?.category || 'faq') as KnowledgeCategory;
      try {
        return await importKnowledgeFile(
          request.user!.orgId,
          request.params.id,
          file.filename || 'import.txt',
          buffer,
          category,
        );
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message ?? 'Import kiến thức thất bại' });
      }
    },
  );

  // ── 5. Inbox tập trung đa tài khoản ───────────────────────────────────────
  app.get<{
    Querystring: {
      accountId?: string;
      unreplied?: string;
      needsHuman?: string;
      unread?: string;
      threadType?: string;
      q?: string;
      page?: string;
      limit?: string;
    };
  }>(`${BASE}/inbox`, async (request) => {
    const orgId = request.user!.orgId;
    const allowedIds = await resolveAllowedAccountIds(request);
    const q = request.query ?? {};
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Math.max(10, Number(q.limit || 25)));
    const skip = (page - 1) * limit;

    const where: any = {
      orgId,
      deletedAt: null,
      zaloAccount: { archivedAt: null },
    };
    if (allowedIds) {
      where.zaloAccountId = { in: allowedIds };
    }
    if (q.accountId) {
      assertAccountAllowed(allowedIds, q.accountId);
      where.zaloAccountId = q.accountId;
    }
    if (q.unreplied === 'true') where.isReplied = false;
    if (q.unread === 'true') where.unreadCount = { gt: 0 };
    if (q.threadType === 'user' || q.threadType === 'group') where.threadType = q.threadType;
    if (q.needsHuman === 'true') {
      where.botState = { needsHuman: true };
    }
    if (q.q?.trim()) {
      const search = q.q.trim();
      where.OR = [
        { groupName: { contains: search, mode: 'insensitive' } },
        { externalThreadId: { contains: search, mode: 'insensitive' } },
        { contact: { fullName: { contains: search, mode: 'insensitive' } } },
        { contact: { crmName: { contains: search, mode: 'insensitive' } } },
        { contact: { phone: { contains: search } } },
      ];
    }

    const [total, conversations] = await Promise.all([
      prisma.conversation.count({ where }),
      prisma.conversation.findMany({
        where,
        include: {
          zaloAccount: { select: { id: true, displayName: true, avatarUrl: true, phone: true, status: true } },
          contact: { select: { id: true, fullName: true, crmName: true, phone: true, avatarUrl: true, zaloUid: true } },
          botState: true,
          messages: {
            where: { isDeleted: false },
            orderBy: { sentAt: 'desc' },
            take: 1,
            select: { id: true, content: true, contentType: true, senderType: true, sentVia: true, sentAt: true },
          },
          botLogs: {
            where: { isSimulation: false },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, status: true, replyMode: true, errorMessage: true, createdAt: true },
          },
        },
        orderBy: [{ lastMessageAt: 'desc' }],
        skip,
        take: limit,
      }),
    ]);

    const items = conversations.map((c) => {
      const lastMsg = c.messages[0] ?? null;
      const lastBotLog = c.botLogs[0] ?? null;
      const isPaused = Boolean(
        c.botState?.botPausedUntil && new Date(c.botState.botPausedUntil).getTime() > Date.now(),
      );
      return {
        conversationId: c.id,
        zaloAccountId: c.zaloAccountId,
        accountName: c.zaloAccount.displayName || c.zaloAccount.phone || 'Nick Zalo',
        accountAvatar: c.zaloAccount.avatarUrl,
        threadType: c.threadType,
        externalThreadId: c.externalThreadId,
        senderDisplayName:
          c.threadType === 'group'
            ? c.groupName || c.externalThreadId || 'Nhóm Zalo'
            : c.contact?.crmName || c.contact?.fullName || c.externalThreadId || 'Khách hàng',
        senderPhone: c.contact?.phone || null,
        senderAvatar: c.threadType === 'group' ? c.groupAvatarUrl : c.contact?.avatarUrl,
        lastMessageContent: lastMsg?.content || '',
        lastMessageType: lastMsg?.contentType || 'text',
        lastMessageSenderType: lastMsg?.senderType || null,
        lastMessageSentVia: lastMsg?.sentVia || null,
        lastMessageAt: c.lastMessageAt || lastMsg?.sentAt || c.createdAt,
        unreadCount: c.unreadCount,
        isRead: c.unreadCount === 0,
        isReplied: c.isReplied,
        botReplied: lastBotLog?.status === 'SUCCESS' || lastMsg?.sentVia === 'auto_reply_bot',
        botLastStatus: c.botState?.lastBotStatus || lastBotLog?.status || null,
        botEnabled: c.botState ? c.botState.botEnabled : true,
        botPaused: isPaused,
        botPausedUntil: c.botState?.botPausedUntil ?? null,
        needsHuman: Boolean(c.botState?.needsHuman),
        needsHumanReason: c.botState?.needsHumanReason ?? null,
      };
    });

    return { items, total, page, limit };
  });

  app.get<{ Params: { conversationId: string } }>(
    `${BASE}/inbox/:conversationId/messages`,
    async (request, reply) => {
      const orgId = request.user!.orgId;
      const allowedIds = await resolveAllowedAccountIds(request);
      const conv = await prisma.conversation.findFirst({
        where: { id: request.params.conversationId, orgId, deletedAt: null },
        include: {
          zaloAccount: { select: { id: true, displayName: true, zaloUid: true, status: true } },
          contact: { select: { id: true, fullName: true, crmName: true, phone: true } },
          botState: true,
        },
      });
      if (!conv) return reply.status(404).send({ error: 'Không tìm thấy hội thoại' });
      assertAccountAllowed(allowedIds, conv.zaloAccountId);

      const recentMessages = await prisma.message.findMany({
        where: { conversationId: conv.id, isDeleted: false },
        orderBy: { sentAt: 'desc' },
        take: 100,
        select: {
          id: true,
          zaloMsgId: true,
          senderType: true,
          senderUid: true,
          senderName: true,
          content: true,
          contentType: true,
          sentVia: true,
          sentAt: true,
          metadata: true,
        },
      });

      return { conversation: conv, messages: [...recentMessages].reverse() };
    },
  );

  app.post<{ Params: { conversationId: string }; Body: { content: string } }>(
    `${BASE}/inbox/:conversationId/reply`,
    async (request, reply) => {
      const user = request.user!;
      const allowedIds = await resolveAllowedAccountIds(request);
      const content = String(request.body?.content ?? '').trim();
      if (!content) return reply.status(400).send({ error: 'Nội dung trả lời không được để trống' });

      const conv = await prisma.conversation.findFirst({
        where: { id: request.params.conversationId, orgId: user.orgId, deletedAt: null },
        include: { zaloAccount: true },
      });
      if (!conv) return reply.status(404).send({ error: 'Không tìm thấy hội thoại' });
      assertAccountAllowed(allowedIds, conv.zaloAccountId);

      const threadId = conv.externalThreadId || '';
      const zType = conv.threadType === 'group' ? 1 : 0;
      let outboundMsgId = '';
      try {
        const res = await zaloOps.sendMessage(conv.zaloAccountId, threadId, zType, { msg: content }, null);
        if (!res) {
          return reply.status(502).send({ error: 'Zalo API không trả về xác nhận gửi tin' });
        }
        const sr = res as { message?: { msgId?: string | number; cliMsgId?: string | number } | null };
        outboundMsgId = String(sr?.message?.msgId ?? sr?.message?.cliMsgId ?? '').trim();
      } catch (err: any) {
        return reply.status(err?.statusCode ?? 400).send({
          error: sanitizeSecretFromText(err?.message ?? 'Không gửi được tin nhắn qua Zalo'),
        });
      }

      if (outboundMsgId) markBotSentMessageId(conv.zaloAccountId, outboundMsgId);
      const staffName = (await getUserFullName(user.id)) || user.email || 'Nhân viên';
      const sentAt = new Date();
      const message = await prisma.message.create({
        data: {
          id: randomUUID(),
          conversationId: conv.id,
          zaloMsgId: outboundMsgId || `manual:${randomUUID()}`,
          senderType: 'self',
          senderUid: conv.zaloAccount.zaloUid || '',
          senderName: staffName,
          content,
          contentType: 'text',
          sentAt,
          repliedByUserId: user.id,
          sentVia: 'user',
          metadata: { sender: { kind: 'user_crm', name: staffName } },
        },
      });

      await prisma.conversation.update({
        where: { id: conv.id },
        data: { lastMessageAt: sentAt, isReplied: true, unreadCount: 0 },
      });

      // Nhân viên tiếp nhận -> tạm dừng bot để không trả lời trùng
      await recordHumanTakeover(user.orgId, conv.id, conv.zaloAccountId, user.id);

      const io = (app as any).io as Server | undefined;
      if (io) {
        await emitChatMessage({
          io,
          orgId: user.orgId,
          accountId: conv.zaloAccountId,
          conversationId: conv.id,
          message: { ...message, zaloMsgIdNum: null },
          privacyMode: conv.zaloAccount.privacyMode,
          ownerUserId: conv.zaloAccount.ownerUserId,
        });
      }

      return { message, botPaused: true };
    },
  );

  app.patch<{
    Params: { conversationId: string };
    Body: { botEnabled?: boolean; resumeBot?: boolean; needsHuman?: boolean };
  }>(`${BASE}/inbox/:conversationId/bot-state`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const allowedIds = await resolveAllowedAccountIds(request);
    const conv = await prisma.conversation.findFirst({
      where: { id: request.params.conversationId, orgId, deletedAt: null },
      select: { id: true, zaloAccountId: true },
    });
    if (!conv) return reply.status(404).send({ error: 'Không tìm thấy hội thoại' });
    assertAccountAllowed(allowedIds, conv.zaloAccountId);

    const b = request.body ?? {};
    const updateData: Record<string, any> = {};
    if (b.botEnabled !== undefined) updateData.botEnabled = Boolean(b.botEnabled);
    if (b.resumeBot) {
      updateData.botPausedUntil = null;
      updateData.botEnabled = true;
      updateData.needsHuman = false;
      updateData.lastBotStatus = 'waiting';
    }
    if (b.needsHuman !== undefined) {
      updateData.needsHuman = Boolean(b.needsHuman);
      if (!b.needsHuman) updateData.needsHumanReason = null;
    }

    return prisma.zaloBotConversationState.upsert({
      where: { conversationId: conv.id },
      create: {
        id: randomUUID(),
        orgId,
        conversationId: conv.id,
        zaloAccountId: conv.zaloAccountId,
        botEnabled: b.botEnabled ?? true,
        needsHuman: b.needsHuman ?? false,
      },
      update: updateData,
    });
  });

  // ── 6. Chat thử với Bot trong tool (Simulation) ────────────────────────────
  app.post<{
    Body: {
      accountId?: string | null;
      message: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      isFirstInbound?: boolean;
      threadType?: 'user' | 'group';
      overrideNowIso?: string;
    };
  }>(`${BASE}/simulate`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const allowedIds = await resolveAllowedAccountIds(request);
    const body = request.body ?? ({} as any);
    const message = String(body.message ?? '').trim();
    if (!message) return reply.status(400).send({ error: 'Vui lòng nhập tin nhắn để chat thử' });

    let effectiveConfig;
    let accountIdForLog = '';
    let simAccountLabel = 'Chat thử (Mặc định)';
    let accountDisplayName: string | null = null;
    if (body.accountId) {
      assertAccountAllowed(allowedIds, body.accountId);
      const [eff, acc] = await Promise.all([
        resolveEffectiveBotConfig(orgId, body.accountId),
        prisma.zaloAccount.findFirst({
          where: { id: body.accountId, orgId },
          select: { id: true, displayName: true },
        }),
      ]);
      effectiveConfig = eff;
      accountIdForLog = body.accountId;
      accountDisplayName = acc?.displayName ?? null;
      simAccountLabel = acc?.displayName ? `Chat thử · ${acc.displayName}` : 'Chat thử (Nick)';
    } else {
      const def = await getOrCreateSystemDefaultConfig(orgId);
      const sanitized = sanitizeBotConfigRow(def);
      const key = def.aiApiKeyEncrypted ? decryptBotSecret(def.aiApiKeyEncrypted) : '';
      effectiveConfig = {
        ...sanitized,
        effectiveConfigId: def.id,
        decryptedApiKey: key,
      };
      const firstAcc = await prisma.zaloAccount.findFirst({
        where: { orgId, archivedAt: null },
        select: { id: true },
      });
      accountIdForLog = firstAcc?.id ?? '';
    }

    const started = Date.now();
    let res: any;
    const simThreadType = body.threadType === 'group' ? 'group' : 'user';
    if (simThreadType === 'group' && effectiveConfig.groupRequireMentionOrCommand) {
      const lower = message.toLowerCase();
      const mentioned = Boolean(accountDisplayName && lower.includes(`@${accountDisplayName.toLowerCase()}`));
      const triggered = effectiveConfig.groupTriggerKeywords.some((cmd) => {
        const clean = String(cmd ?? '').trim().toLowerCase();
        return Boolean(clean && lower.includes(clean));
      });
      if (!mentioned && !triggered) {
        res = {
          shouldReply: false,
          replyText: '',
          replyMode: effectiveConfig.replyMode,
          status: 'SKIPPED',
          needsHuman: false,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          knowledgeUsedCount: 0,
          errorCode: 'GROUP_NO_TRIGGER',
          errorMessage: `Tin nhóm bỏ qua vì chưa @nhắc tên hoặc gọi lệnh (${effectiveConfig.groupTriggerKeywords.join(', ') || '/bot'})`,
        };
      }
    }

    if (!res) {
      res = await evaluateBotReply({
        orgId,
        config: effectiveConfig,
        zaloAccountId: accountIdForLog,
        inboundText: message,
        isFirstInbound: Boolean(body.isFirstInbound),
        historyOverride: Array.isArray(body.history) ? body.history : [],
        now: body.overrideNowIso ? new Date(body.overrideNowIso) : new Date(),
      });
    }

    if (accountIdForLog) {
      await prisma.zaloBotActivityLog.create({
        data: {
          id: randomUUID(),
          orgId,
          botConfigId: effectiveConfig.id,
          zaloAccountId: accountIdForLog,
          accountName: simAccountLabel,
          threadType: simThreadType,
          inboundMessageId: `sim:${randomUUID()}`,
          inboundContent: message,
          replyContent: res.replyText || null,
          replyMode: res.replyMode,
          aiProvider: res.aiProvider ?? null,
          aiModel: res.aiModel ?? null,
          processingMs: Date.now() - started,
          status: res.status,
          errorCode: res.errorCode ?? null,
          errorMessage: res.errorMessage ?? res.needsHumanReason ?? null,
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          totalTokens: res.totalTokens,
          estimatedCostUsd: res.estimatedCostUsd,
          isSimulation: true,
          expiresAt: new Date(Date.now() + effectiveConfig.logRetentionDays * 86_400_000),
        },
      }).catch(() => {});
    }

    return res;
  });

  // ── 7. Nhật ký hoạt động & Xuất Excel ───────────────────────────────────────
  app.get<{
    Querystring: {
      accountId?: string;
      status?: string;
      replyMode?: string;
      includeSimulation?: string;
      q?: string;
      fromDate?: string;
      toDate?: string;
      page?: string;
      limit?: string;
    };
  }>(`${BASE}/logs`, async (request) => {
    const orgId = request.user!.orgId;
    const allowedIds = await resolveAllowedAccountIds(request);
    const q = request.query ?? {};
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Math.max(10, Number(q.limit || 25)));
    const where = buildLogsWhere(orgId, allowedIds, q);

    const [total, items] = await Promise.all([
      prisma.zaloBotActivityLog.count({ where }),
      prisma.zaloBotActivityLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { items, total, page, limit };
  });

  app.get<{ Querystring: Record<string, string> }>(`${BASE}/logs/export`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const allowedIds = await resolveAllowedAccountIds(request);
    const q = request.query ?? {};
    const where = buildLogsWhere(orgId, allowedIds, q);

    const rows = await prisma.zaloBotActivityLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      take: 5000,
    });

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Bot Activity Logs');
    sheet.columns = [
      { header: 'Thời gian', key: 'createdAt', width: 22 },
      { header: 'Tài khoản Zalo', key: 'accountName', width: 24 },
      { header: 'Người gửi', key: 'senderName', width: 22 },
      { header: 'Tin nhắn đến', key: 'inboundContent', width: 40 },
      { header: 'Bot trả lời', key: 'replyContent', width: 42 },
      { header: 'Chế độ', key: 'replyMode', width: 16 },
      { header: 'Model AI', key: 'aiModel', width: 18 },
      { header: 'Thời gian xử lý (ms)', key: 'processingMs', width: 16 },
      { header: 'Trạng thái', key: 'status', width: 14 },
      { header: 'Tokens', key: 'totalTokens', width: 12 },
      { header: 'Chi phí ($)', key: 'estimatedCostUsd', width: 14 },
      { header: 'Lỗi / Ghi chú', key: 'errorMessage', width: 34 },
    ];
    for (const r of rows) {
      sheet.addRow({
        createdAt: r.createdAt.toLocaleString('vi-VN'),
        accountName: r.accountName || r.zaloAccountId,
        senderName: r.senderName || r.senderUid || '',
        inboundContent: r.inboundContent,
        replyContent: r.replyContent || '',
        replyMode: r.replyMode,
        aiModel: r.aiModel || '',
        processingMs: r.processingMs,
        status: r.status,
        totalTokens: r.totalTokens,
        estimatedCostUsd: r.estimatedCostUsd,
        errorMessage: r.errorMessage || '',
      });
    }
    sheet.getRow(1).font = { bold: true };
    const buf = await wb.xlsx.writeBuffer();
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="zalo-bot-logs.xlsx"');
    return reply.send(Buffer.from(buf));
  });

  app.post(`${BASE}/logs/cleanup`, async (request) => {
    const deleted = await cleanupExpiredBotLogs(request.user!.orgId);
    return { deleted };
  });

  // ── 8. Dashboard Thống kê ──────────────────────────────────────────────────
  app.get<{ Querystring: { accountId?: string; fromDate?: string; toDate?: string } }>(
    `${BASE}/stats`,
    async (request) => {
      const orgId = request.user!.orgId;
      const allowedIds = await resolveAllowedAccountIds(request);
      const q = request.query ?? {};
      const from = parseDate(q.fromDate, false);
      const to = parseDate(q.toDate, true);

      const accountWhere: any = {
        orgId,
        archivedAt: null,
        ...(allowedIds ? { id: { in: allowedIds } } : {}),
        ...(q.accountId ? { id: q.accountId } : {}),
      };

      const logWhere: any = {
        orgId,
        isSimulation: false,
        ...(allowedIds ? { zaloAccountId: { in: allowedIds } } : {}),
        ...(q.accountId ? { zaloAccountId: q.accountId } : {}),
      };
      if (from || to) {
        logWhere.createdAt = {};
        if (from) logWhere.createdAt.gte = from;
        if (to) logWhere.createdAt.lte = to;
      }

      const convWhere: any = {
        orgId,
        deletedAt: null,
        ...(allowedIds ? { zaloAccountId: { in: allowedIds } } : {}),
        ...(q.accountId ? { zaloAccountId: q.accountId } : {}),
      };

      const [
        totalAccounts,
        activeBots,
        logs,
        unrepliedConversations,
        needsHumanCount,
        accountsList,
      ] = await Promise.all([
        prisma.zaloAccount.count({ where: accountWhere }),
        prisma.zaloBotConfig.count({
          where: {
            orgId,
            enabled: true,
            zaloAccountId: q.accountId
              ? q.accountId
              : allowedIds
                ? { in: allowedIds }
                : { not: null },
          },
        }),
        prisma.zaloBotActivityLog.findMany({
          where: logWhere,
          select: {
            zaloAccountId: true,
            accountName: true,
            status: true,
            replyMode: true,
            totalTokens: true,
            estimatedCostUsd: true,
            createdAt: true,
          },
        }),
        prisma.conversation.count({ where: { ...convWhere, isReplied: false } }),
        prisma.zaloBotConversationState.count({
          where: {
            orgId,
            needsHuman: true,
            ...(allowedIds ? { zaloAccountId: { in: allowedIds } } : {}),
            ...(q.accountId ? { zaloAccountId: q.accountId } : {}),
          },
        }),
        prisma.zaloAccount.findMany({
          where: accountWhere,
          select: { id: true, displayName: true, phone: true },
        }),
      ]);

      let totalInbound = logs.length;
      let totalReplied = 0;
      let totalFailed = 0;
      let totalSkipped = 0;
      let totalHandoff = 0;
      let totalUnrepliedLogs = 0;
      let totalTokens = 0;
      let totalCostUsd = 0;

      const byAccountMap = new Map<string, any>();
      for (const acc of accountsList) {
        byAccountMap.set(acc.id, {
          accountId: acc.id,
          accountName: acc.displayName || acc.phone || acc.id,
          totalInbound: 0,
          replied: 0,
          failed: 0,
          handoff: 0,
          tokens: 0,
          costUsd: 0,
        });
      }

      const byDayMap = new Map<string, { date: string; total: number; replied: number; failed: number }>();

      for (const l of logs) {
        if (l.status === 'SUCCESS') totalReplied++;
        else if (l.status === 'FAILED') totalFailed++;
        else if (l.status === 'HANDOFF') totalHandoff++;
        else if (l.status === 'UNREPLIED') totalUnrepliedLogs++;
        else totalSkipped++;

        totalTokens += l.totalTokens;
        totalCostUsd += l.estimatedCostUsd;

        const accRow = byAccountMap.get(l.zaloAccountId) ?? {
          accountId: l.zaloAccountId,
          accountName: l.accountName || l.zaloAccountId,
          totalInbound: 0,
          replied: 0,
          failed: 0,
          handoff: 0,
          tokens: 0,
          costUsd: 0,
        };
        accRow.totalInbound++;
        if (l.status === 'SUCCESS') accRow.replied++;
        else if (l.status === 'FAILED') accRow.failed++;
        else if (l.status === 'HANDOFF') accRow.handoff++;
        accRow.tokens += l.totalTokens;
        accRow.costUsd = Number((accRow.costUsd + l.estimatedCostUsd).toFixed(6));
        byAccountMap.set(l.zaloAccountId, accRow);

        const dayKey = l.createdAt.toISOString().slice(0, 10);
        const dayRow = byDayMap.get(dayKey) ?? { date: dayKey, total: 0, replied: 0, failed: 0 };
        dayRow.total++;
        if (l.status === 'SUCCESS') dayRow.replied++;
        else if (l.status === 'FAILED') dayRow.failed++;
        byDayMap.set(dayKey, dayRow);
      }

      return {
        summary: {
          totalAccounts,
          activeBots,
          totalInbound,
          totalReplied,
          totalUnreplied: unrepliedConversations,
          totalUnrepliedLogs,
          totalFailed,
          totalSkipped,
          totalHandoff,
          needsHumanCount,
          totalTokens,
          totalCostUsd: Number(totalCostUsd.toFixed(6)),
        },
        byAccount: [...byAccountMap.values()],
        byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      };
    },
  );
}
