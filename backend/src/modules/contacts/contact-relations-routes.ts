// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyen Tien Loc
/**
 * contact-relations-routes.ts — Duplicates, intelligence recompute, friendships,
 * ensure-conversation, resolve-by-keys, merge/link-parent, parent-candidates,
 * and backfill/admin endpoints.
 *
 * Extracted from contact-routes.ts to keep both files under 1,500 lines.
 * Registered inside contactRoutes(app) so authMiddleware preHandler applies.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { prisma, tenantTransaction } from '../../shared/database/prisma-client.js';
import { requireAnyGrant, requireGrant } from '../rbac/rbac-middleware.js';
import { logger } from '../../shared/utils/logger.js';
import { mergeContacts } from './merge-service.js';
import { findExistingUserConversation } from '../chat/conversation-resolver.js';
import { runContactIntelligence } from './contact-intelligence.js';
import { backfillGlobalId, backfillOrphanFriends } from './backfill-global-id.js';
import { backfillMissingFriends } from './backfill-missing-friends.js';
import { backfillFriendDisplayName } from './backfill-friend-display-name.js';
import { migrateStatusTable } from './status-migration.js';
import { getContactScope, assertContactVisible, assertContactEditable } from './contact-scope.js';
import { getZaloScope } from '../zalo/zalo-scope.js';
import { normalizePhone } from '../../shared/utils/phone.js';
import { logActivity } from '../activity/activity-logger.js';
import { emitWebhook } from '../api/webhook-service.js';

type QueryParams = Record<string, string>;
export function registerContactRelationsRoutes(app: FastifyInstance): void {  // ── GET /api/v1/contacts/duplicates — list unresolved duplicate groups ────
  app.get('/api/v1/contacts/duplicates', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { page = '1', limit = '20', resolved = 'false' } = request.query as QueryParams;

      const pageNum = parseInt(page);
      const limitNum = parseInt(limit);
      const where = { orgId: user.orgId, resolved: resolved === 'true' };

      const [groups, total] = await Promise.all([
        prisma.duplicateGroup.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (pageNum - 1) * limitNum,
          take: limitNum,
        }),
        prisma.duplicateGroup.count({ where }),
      ]);

      // Expand contact data for each group. Sort theo "richness" — KH có nhiều
      // data hơn (friends, convs, fullName, phone, globalId) đứng TRƯỚC làm
      // primary đề xuất. Tie-break: createdAt cũ hơn lên trước.
      const expanded = await Promise.all(
        groups.map(async (group) => {
          const contacts = await prisma.contact.findMany({
            where: { id: { in: group.contactIds } },
            select: {
              id: true, fullName: true, crmName: true, phone: true, email: true,
              zaloUid: true, zaloGlobalId: true, zaloUsername: true,
              avatarUrl: true, source: true, status: true,
              tags: true, createdAt: true, leadScore: true, lastActivity: true,
              hasZalo: true, lastInboundAt: true, lastOutboundAt: true,
              totalInbound: true, totalOutbound: true,
              assignedUser: { select: { id: true, fullName: true } },
              statusRef: { select: { id: true, name: true, color: true } },
              _count: { select: { conversations: true, appointments: true, friends: true } },
            },
          });
          // Compute richness score — số field có data + bonus cho friends/convs/apts.
          const scored = contacts.map(c => {
            const richness =
              (c.fullName ? 1 : 0) + (c.crmName ? 1 : 0) + (c.phone ? 1 : 0) +
              (c.email ? 1 : 0) + (c.zaloUid ? 1 : 0) + (c.zaloGlobalId ? 1 : 0) +
              (c.zaloUsername ? 1 : 0) + (c.avatarUrl ? 1 : 0) +
              (c._count.friends || 0) * 3 +
              (c._count.conversations || 0) * 2 +
              (c._count.appointments || 0) * 2 +
              (Array.isArray(c.tags) && c.tags.length > 0 ? 1 : 0);
            return { ...c, _richness: richness };
          });
          // Sort: richness DESC, then createdAt ASC (older first)
          scored.sort((a, b) => {
            if (a._richness !== b._richness) return b._richness - a._richness;
            return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          });
          return { ...group, contacts: scored };
        }),
      );

      // PRIVACY 2026-06-11 (audit H6): blur PII KH thuộc nick main non-owner trong
      // các nhóm trùng (detector gom toàn org). Batch 1 lần qua tất cả contactId.
      const { buildPrivacyContext, buildOffendingContactIds, redactContact } =
        await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const allIds = expanded.flatMap((g) => g.contacts.map((c: any) => c.id));
      const offending = await buildOffendingContactIds(allIds, privacyCtx);
      const safeGroups = expanded.map((g) => ({
        ...g,
        contacts: g.contacts.map((c: any) => (offending.has(c.id) ? redactContact(c, privacyCtx) : c)),
      }));

      return { groups: safeGroups, total, page: pageNum, limit: limitNum };
    } catch (err) {
      logger.error('[contacts] Duplicates list error:', err);
      return reply.status(500).send({ error: 'Failed to fetch duplicate groups' });
    }
  });

  // ── POST /api/v1/contacts/duplicates/:groupId/dismiss — bỏ qua group (false positive) ──
  // Mark group resolved without merging. Dùng khi sale review thấy 2 contact thực sự
  // là 2 người khác nhau (vd cùng tên SDT nhưng khác Zalo identity / khác giới tính).
  app.post('/api/v1/contacts/duplicates/:groupId/dismiss', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { groupId } = request.params as { groupId: string };
      const group = await prisma.duplicateGroup.findFirst({
        where: { id: groupId, orgId: user.orgId, resolved: false },
      });
      if (!group) return reply.status(404).send({ error: 'Duplicate group not found' });
      await prisma.duplicateGroup.update({ where: { id: groupId }, data: { resolved: true } });
      await prisma.activityLog.create({
        data: {
          orgId: user.orgId, userId: user.id,
          action: 'duplicate_group_dismissed', entityType: 'duplicate_group', entityId: groupId,
          details: { contactIds: group.contactIds, matchType: group.matchType },
        },
      }).catch(() => {});
      return reply.send({ dismissed: true });
    } catch (err) {
      logger.error('[contacts] Dismiss duplicate error:', err);
      return reply.status(500).send({ error: 'Failed to dismiss duplicate group' });
    }
  });

  // ── POST /api/v1/contacts/duplicates/:groupId/merge — merge a group ──────
  app.post('/api/v1/contacts/duplicates/:groupId/merge', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { groupId } = request.params as { groupId: string };
      const { primaryContactId } = request.body as { primaryContactId: string };

      if (!primaryContactId) return reply.status(400).send({ error: 'primaryContactId is required' });

      const group = await prisma.duplicateGroup.findFirst({
        where: { id: groupId, orgId: user.orgId, resolved: false },
      });
      if (!group) return reply.status(404).send({ error: 'Duplicate group not found' });

      const secondaryIds = group.contactIds.filter((id) => id !== primaryContactId);
      if (secondaryIds.length === 0) return reply.status(400).send({ error: 'Primary must be in the group' });

      const merged = await mergeContacts(user.orgId, user.id, primaryContactId, secondaryIds);

      // Resolve the group
      await prisma.duplicateGroup.update({ where: { id: groupId }, data: { resolved: true } });

      return merged;
    } catch (err: any) {
      logger.error('[contacts] Merge error:', err);
      return reply.status(400).send({ error: err.message || 'Failed to merge contacts' });
    }
  });

  // ── POST /api/v1/contacts/intelligence/recompute — manual trigger ────────
  app.post('/api/v1/contacts/intelligence/recompute', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      // Fire and forget — return 202 immediately
      runContactIntelligence().catch((err) => {
        logger.error('[contacts] Recompute error:', err);
      });
      return reply.status(202).send({ message: 'Intelligence recompute started' });
    } catch (err) {
      logger.error('[contacts] Recompute trigger error:', err);
      return reply.status(500).send({ error: 'Failed to start recompute' });
    }
  });

  // ── GET /api/v1/contacts/:id/friendships — list Friend rows (per CRM nick chăm KH) ─
  // Sprint v3 Tuần 3 Row 6.9 (2026-06-03): wrap RBAC. Dùng requireAnyGrant để sale
  // (chỉ có contact.access) lẫn admin (có friend.access) đều dùng được dropdown nick.
  app.get('/api/v1/contacts/:id/friendships', {
    preHandler: [requireAnyGrant(['contact', 'access'], ['friend', 'access'])],
    config: { contentClass: 'metadata', rbacResource: 'contact', rbacAction: 'access' },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const contact = await prisma.contact.findFirst({
        where: { id, orgId: user.orgId },
        select: { id: true },
      });
      if (!contact) return reply.status(404).send({ error: 'Contact not found' });

      const friendships = await prisma.friend.findMany({
        // FIX 4 nick-ghost (2026-06-13): lọc Friend thẻ ma/đã ẩn + dòng quan hệ ghost
        // (đồng bộ với AGGREGATE_INCLUDE) → panel "Cùng chăm" của 1 KH không hiện 3 thẻ ma.
        where: {
          contactId: id,
          orgId: user.orgId,
          relationshipKind: { not: 'ghost' },
          zaloAccount: { archivedAt: null },
        },
        include: {
          zaloAccount: {
            select: {
              id: true,
              displayName: true,
              phone: true,
              zaloUid: true,
              avatarUrl: true,
              // PRIVACY 2026-06-11 (audit H4): cần để redactFriend quyết định blur.
              privacyMode: true,
              ownerUserId: true,
              owner: { select: { id: true, fullName: true } },
            },
          },
        },
        orderBy: { lastInboundAt: { sort: 'desc', nulls: 'last' } },
      });
      // Blur alias/zaloUidInNick/danh tính + che phone/zaloUid của nick main non-owner.
      const { buildPrivacyContext, redactFriend } = await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const redactedFriendships = friendships.map((f) => {
        const rf: any = redactFriend(f as any, privacyCtx);
        // Che thêm field trên zaloAccount (nick main non-owner): phone + zaloUid của nick.
        if (rf.redacted && rf.zaloAccount && rf.zaloAccount.privacyMode === 'main') {
          rf.zaloAccount = { ...rf.zaloAccount, phone: null, zaloUid: null };
        }
        return rf;
      });
      return { friendships: redactedFriendships };
    } catch (err) {
      logger.error('[contacts] List friendships error:', err);
      return reply.status(500).send({ error: 'Failed to list friendships' });
    }
  });

  // ── POST /api/v1/contacts/backfill-global-id — one-off Zalo globalId backfill ──
  // Resolve zaloGlobalId + zaloUsername cho contact đã có zaloUid, sau đó auto-merge
  // những contact có cùng globalId (cross-account dedup). Sync (block) để admin
  // thấy result ngay, có thể chạy lại idempotent.
  app.post('/api/v1/contacts/backfill-global-id', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const result = await backfillGlobalId();
      return reply.send(result);
    } catch (err) {
      logger.error('[contacts] Backfill globalId error:', err);
      return reply.status(500).send({ error: 'Backfill failed', detail: String(err) });
    }
  });

  // ── PATCH /api/v1/friends/:id — update per-pair status / leadScore / tags ──
  app.patch('/api/v1/friends/:id', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const body = (request.body || {}) as {
        statusId?: string | null;
        leadScore?: number;
        crmTagsPerNick?: string[];
        aliasInNick?: string | null;
      };
      const friend = await prisma.friend.findFirst({
        where: { id, orgId: user.orgId },
        select: {
          id: true, contactId: true, statusId: true, leadScore: true,
          crmTagsPerNick: true, aliasInNick: true,
          zaloAccountId: true, zaloUidInNick: true,  // cần để push alias qua SDK
        },
      });
      if (!friend) return reply.status(404).send({ error: 'Friend not found' });

      if (body.statusId !== undefined && body.statusId !== null) {
        const s = await prisma.status.findFirst({ where: { id: body.statusId, orgId: user.orgId } });
        if (!s) return reply.status(400).send({ error: 'Invalid statusId' });
      }
      // Tags: chỉ accept array string, dedup, trim, max 20 tags để tránh abuse.
      let cleanTags: string[] | undefined;
      if (body.crmTagsPerNick !== undefined) {
        if (!Array.isArray(body.crmTagsPerNick)) {
          return reply.status(400).send({ error: 'crmTagsPerNick must be array of strings' });
        }
        cleanTags = [...new Set(
          body.crmTagsPerNick.map(t => String(t).trim()).filter(Boolean),
        )].slice(0, 20);
      }
      const updated = await prisma.friend.update({
        where: { id },
        data: {
          ...(body.statusId !== undefined ? { statusId: body.statusId } : {}),
          ...(body.leadScore !== undefined ? { leadScore: Math.max(0, Math.min(100, body.leadScore)) } : {}),
          ...(cleanTags !== undefined ? { crmTagsPerNick: cleanTags } : {}),
          ...(body.aliasInNick !== undefined ? { aliasInNick: body.aliasInNick } : {}),
        },
      });

      // ── ACTIVITY LOG — per-pair mutations log với entityType='contact' để timeline KH thấy
      const entityId = friend.contactId;
      if (entityId) {
        if (body.statusId !== undefined && body.statusId !== friend.statusId) {
          logActivity({
            orgId: user.orgId,
            userId: user.id,
            action: 'status_change',
            entityType: 'contact',
            entityId,
            details: { old: friend.statusId, new: body.statusId, scope: 'friend', friendId: friend.id },
          });
        }
        if (body.leadScore !== undefined && body.leadScore !== friend.leadScore) {
          logActivity({
            orgId: user.orgId,
            userId: user.id,
            action: 'score_change',
            entityType: 'contact',
            entityId,
            details: { old: friend.leadScore, new: body.leadScore, delta: body.leadScore - friend.leadScore, scope: 'friend', friendId: friend.id },
          });
        }
        if (body.aliasInNick !== undefined && body.aliasInNick !== friend.aliasInNick) {
          logActivity({
            orgId: user.orgId,
            userId: user.id,
            action: 'friend_alias_change',
            entityType: 'contact',
            entityId,
            details: { old: friend.aliasInNick, new: body.aliasInNick, friendId: friend.id, trigger: 'crm_edit' },
          });

          // CRM → Zalo Real: push alias via SDK. Fire-and-forget — không block PUT
          // response. Nếu SDK fail (account offline / network), log warn; lần sync
          // alias periodic sẽ thấy mismatch và reconcile (CRM là source of truth ở
          // moment user edit, nhưng nếu Zalo Real bị thay đổi parallel → race lần
          // touch sau resolve).
          const newAlias = body.aliasInNick;
          const uidToTarget = friend.zaloUidInNick;
          const accountIdToCall = friend.zaloAccountId;
          if (uidToTarget && accountIdToCall) {
            void (async () => {
              try {
                const { zaloOps } = await import('../../shared/zalo-operations.js');
                if (newAlias && newAlias.trim()) {
                  await zaloOps.changeFriendAlias(accountIdToCall, newAlias.trim(), uidToTarget);
                  logger.info(`[friends] Pushed alias "${newAlias}" → Zalo for uid=${uidToTarget}`);
                } else {
                  await zaloOps.removeFriendAlias(accountIdToCall, uidToTarget);
                  logger.info(`[friends] Removed alias on Zalo for uid=${uidToTarget}`);
                }
              } catch (err) {
                logger.warn(`[friends] Push alias to Zalo failed (uid=${uidToTarget}):`, err);
              }
            })();
          }
        }
        if (cleanTags !== undefined) {
          const oldT = Array.isArray(friend.crmTagsPerNick) ? (friend.crmTagsPerNick as string[]) : [];
          const added = cleanTags.filter(t => !oldT.includes(t));
          const removed = oldT.filter(t => !cleanTags!.includes(t));
          for (const t of added) {
            logActivity({
              orgId: user.orgId, userId: user.id, action: 'tag_add_crm',
              entityType: 'contact', entityId,
              details: { tag: t, level: 'friend', friendId: friend.id },
            });
          }
          for (const t of removed) {
            logActivity({
              orgId: user.orgId, userId: user.id, action: 'tag_remove_crm',
              entityType: 'contact', entityId,
              details: { tag: t, level: 'friend', friendId: friend.id },
            });
          }
        }
      }

      // Outbound webhook cho external systems (vd GetFly sync per-pair) — fire-and-forget.
      // Mỗi loại change emit event riêng để external system filter dễ hơn.
      if (entityId) {
        if (body.aliasInNick !== undefined && body.aliasInNick !== friend.aliasInNick) {
          void emitWebhook(user.orgId, 'friend.alias_changed', {
            friendId: friend.id, contactId: entityId,
            zaloAccountId: friend.zaloAccountId, zaloUidInNick: friend.zaloUidInNick,
            old: friend.aliasInNick, new: body.aliasInNick,
            origin: 'crm',
          });
        }
        if (body.statusId !== undefined && body.statusId !== friend.statusId) {
          void emitWebhook(user.orgId, 'friend.status_changed', {
            friendId: friend.id, contactId: entityId,
            old: friend.statusId, new: body.statusId,
          });
        }
        if (body.leadScore !== undefined && body.leadScore !== friend.leadScore) {
          void emitWebhook(user.orgId, 'friend.score_changed', {
            friendId: friend.id, contactId: entityId,
            old: friend.leadScore, new: body.leadScore,
          });
        }
      }

      return reply.send(updated);
    } catch (err) {
      logger.error('[friends] update error:', err);
      return reply.status(500).send({ error: 'Failed to update friend' });
    }
  });

  // ── POST /api/v1/friends/:id/ensure-conversation — tạo (hoặc lấy) Conversation cho Friend ──
  // Use case: sale muốn nhắn KH lần đầu (Friend từ sync, chưa có hội thoại). Trả convId
  // để FE router.push thẳng vào Chat. Idempotent — gọi nhiều lần vẫn trả cùng convId.
  // Sprint v3 Tuần 3 Row 6.9 (2026-06-03): wrap RBAC sale switch nick trong header.
  app.post('/api/v1/friends/:id/ensure-conversation', {
    preHandler: [requireAnyGrant(['contact', 'access'], ['friend', 'access'])],
    config: { contentClass: 'metadata', rbacResource: 'friend', rbacAction: 'access' },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id: friendId } = request.params as { id: string };

      const friend = await prisma.friend.findFirst({
        where: { id: friendId, orgId: user.orgId },
        select: { id: true, contactId: true, zaloAccountId: true, zaloUidInNick: true },
      });
      if (!friend) return reply.status(404).send({ error: 'Friend not found' });

      // Find-or-create conversation for (zaloAccount, externalThreadId=zaloUidInNick).
      // threadType='user' vì Friend = 1-1 Zalo identity (group conv không qua đây).
      // CHỐNG XÉ globalId-aware (anh chốt 2026-06-22): mở chat theo Friend → nếu KH này đã có
      // hội thoại trên nick (UID khác do drift / cùng globalId) → mở cái đó, KHÔNG đẻ hội thoại 2.
      const reuseId = await findExistingUserConversation({
        orgId: user.orgId, nickId: friend.zaloAccountId, externalThreadId: friend.zaloUidInNick, contactId: friend.contactId,
      });
      if (reuseId) return reply.send({ conversationId: reuseId, created: false });

      const created = await prisma.conversation.create({
        data: {
          orgId: user.orgId,
          zaloAccountId: friend.zaloAccountId,
          contactId: friend.contactId,
          threadType: 'user',
          externalThreadId: friend.zaloUidInNick,
          // 2026-05-28: NULL cho conv vừa tạo từ ensure-conversation (Lead Pool /
          // Friend click "Bắt đầu chat") — KHÔNG set new Date() vì conv chưa có
          // message thật → bug pin-top vĩnh viễn nếu set timestamp.
          lastMessageAt: null,
          unreadCount: 0,
          isReplied: false,
        },
        select: { id: true },
      });
      return reply.send({ conversationId: created.id, created: true });
    } catch (err) {
      logger.error('[friends] ensure-conversation error:', err);
      return reply.status(500).send({ error: 'Ensure conversation failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/zalo-accounts/:accountId/groups/:groupId/ensure-conversation ─
  //    Tạo (hoặc lấy) Conversation cho 1 nhóm Zalo. Use case: sale click nút "Mở
  //    chat" từ danh sách group trong tab Nhóm → cần convId để nav /chat/:convId.
  //    Idempotent — gọi nhiều lần vẫn trả cùng convId.
  app.post('/api/v1/zalo-accounts/:accountId/groups/:groupId/ensure-conversation', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { accountId, groupId } = request.params as { accountId: string; groupId: string };

      // Verify account thuộc org user (security)
      const account = await prisma.zaloAccount.findFirst({
        where: { id: accountId, orgId: user.orgId },
        select: { id: true },
      });
      if (!account) return reply.status(404).send({ error: 'Zalo account not found' });
      if (!groupId) return reply.status(400).send({ error: 'groupId required' });

      // Find existing — group conv uniqueness: (zaloAccountId, externalThreadId, threadType='group')
      const existing = await prisma.conversation.findFirst({
        where: {
          zaloAccountId: accountId,
          externalThreadId: groupId,
          threadType: 'group',
        },
        select: { id: true },
      });
      if (existing) return reply.send({ conversationId: existing.id, created: false });

      // Group conv chưa có → tạo. Note: contactId nullable (group conv không bind 1
      // contact cụ thể, listener sẽ tạo group-contact khi có msg đầu).
      const created = await prisma.conversation.create({
        data: {
          orgId: user.orgId,
          zaloAccountId: accountId,
          contactId: null,
          threadType: 'group',
          externalThreadId: groupId,
          // 2026-05-28: NULL cho conv vừa tạo từ ensure-conversation (Lead Pool /
          // Friend click "Bắt đầu chat") — KHÔNG set new Date() vì conv chưa có
          // message thật → bug pin-top vĩnh viễn nếu set timestamp.
          lastMessageAt: null,
          unreadCount: 0,
          isReplied: false,
        },
        select: { id: true },
      });
      return reply.send({ conversationId: created.id, created: true });
    } catch (err) {
      logger.error('[groups] ensure-conversation error:', err);
      return reply.status(500).send({ error: 'Ensure conversation failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/resolve-by-keys — server exhaustive lookup ────────
  // Tìm Contact theo thứ tự độ tin cậy: globalId > username > zaloUid > phone.
  // Dùng cho NewMessageDialog sau Zalo lookup: tra đúng Contact đã có trong CRM
  // (không bị giới hạn bởi search results frontend).
  app.post('/api/v1/contacts/resolve-by-keys', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const body = (request.body || {}) as {
        zaloGlobalId?: string;
        zaloUsername?: string;
        zaloUid?: string;
        phone?: string;
      };
      const baseWhere = { orgId: user.orgId, mergedInto: null };
      const include = {
        assignedUser: { select: { id: true, fullName: true, email: true } },
        statusRef: { select: { id: true, name: true, color: true, order: true, isTerminal: true } },
        _count: { select: { conversations: true, appointments: true } },
      };

      // PRIVACY 2026-06-11 (audit C5) — endpoint này trước đây KHÔNG scope + KHÔNG
      // redact: POST 1 SĐT/zaloUid là harvest full PII KH của nick main sale khác.
      // Helper: chỉ trả KH viewer có quyền scope, và redact PII nếu thuộc nick main
      // non-owner. Ngoài scope → coi như không khớp (matched:false, không lộ tồn tại).
      const { buildPrivacyContext, shouldRedactContactPii, redactContact } =
        await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      async function gateContact(c: any, by: string) {
        const visible = await assertContactVisible({
          userId: user.id, orgId: user.orgId, legacyRole: user.role, contactId: c.id,
        });
        if (!visible) return reply.send({ matched: false });
        const out = (await shouldRedactContactPii(c.id, privacyCtx)) ? redactContact(c, privacyCtx) : c;
        return reply.send({ matched: true, by, contact: out });
      }

      // Order: globally-unique trước, phone sau cùng (vì có thể trùng/đổi chủ).
      if (body.zaloGlobalId) {
        const c = await prisma.contact.findFirst({
          where: { ...baseWhere, zaloGlobalId: body.zaloGlobalId },
          include,
        });
        if (c) return gateContact(c, 'zaloGlobalId');
      }
      if (body.zaloUsername) {
        const c = await prisma.contact.findFirst({
          where: { ...baseWhere, zaloUsername: body.zaloUsername },
          include,
        });
        if (c) return gateContact(c, 'zaloUsername');
      }
      if (body.zaloUid) {
        const c = await prisma.contact.findFirst({
          where: { ...baseWhere, zaloUid: body.zaloUid },
          include,
        });
        if (c) return gateContact(c, 'zaloUid');
      }
      const canonicalPhone = normalizePhone(body.phone);
      if (canonicalPhone) {
        const c = await prisma.contact.findFirst({
          where: { ...baseWhere, phoneNormalized: canonicalPhone },
          include,
        });
        if (c) return gateContact(c, 'phone');
      }
      return reply.send({ matched: false });
    } catch (err) {
      logger.error('[contacts] resolve-by-keys error:', err);
      return reply.status(500).send({ error: 'Resolve failed', detail: String(err) });
    }
  });

  // 2026-06-12 — Tìm Contact đang trùng unique key (zaloGlobalId/zaloUsername/zaloUid/phone)
  // KỂ CẢ KH đã bị gộp (merged_into != null), rồi đi theo chuỗi mergedInto tới KH ĐÍCH còn
  // sống. Dùng để tránh contact.create đụng unique index (index zaloGlobalId không lọc
  // merged → P2002 → 500). Trả về contactId đích còn sống, hoặc null nếu không có trùng.
  async function resolveExistingContactId(
    orgId: string,
    uid?: string,
    zaloGlobalId?: string,
    zaloUsername?: string,
    phone?: string,
  ): Promise<string | null> {
    // Tìm theo độ tin cậy globally-unique: globalId > username > uid > phone. KHÔNG lọc
    // mergedInto (mục đích là phát hiện cả row đã gộp đang chiếm unique).
    let found: { id: string; mergedInto: string | null } | null = null;
    if (zaloGlobalId) {
      found = await prisma.contact.findFirst({ where: { orgId, zaloGlobalId }, select: { id: true, mergedInto: true } });
    }
    if (!found && zaloUsername) {
      found = await prisma.contact.findFirst({ where: { orgId, zaloUsername }, select: { id: true, mergedInto: true } });
    }
    if (!found && uid) {
      found = await prisma.contact.findFirst({ where: { orgId, zaloUid: uid }, select: { id: true, mergedInto: true } });
    }
    if (!found && phone) {
      const canonical = normalizePhone(phone);
      if (canonical) {
        found = await prisma.contact.findFirst({ where: { orgId, phoneNormalized: canonical }, select: { id: true, mergedInto: true } });
      }
    }
    if (!found) return null;
    // Đi theo chuỗi mergedInto tới KH đích còn sống (giới hạn 10 bước chống vòng lặp dữ liệu hỏng).
    let cur = found;
    for (let hop = 0; hop < 10 && cur.mergedInto; hop++) {
      const next = await prisma.contact.findFirst({
        where: { id: cur.mergedInto, orgId },
        select: { id: true, mergedInto: true },
      });
      if (!next) break; // target không còn (dữ liệu lệch) → dùng row hiện tại
      cur = next;
    }
    return cur.id;
  }

  // ── POST /api/v1/conversations/ensure-by-uid — find-or-create Conv (account, uid) ─
  // Use case: user click "Nhắn tin" trong ZaloUserInfoDialog HOẶC sau khi
  // lookup-by-phone discover UID per-nick. UID phải là **UID per-viewer của nick này**
  // (lấy từ findUser/getUserInfo của chính account đó) — UID từ nick khác sẽ KHÔNG
  // gửi tin được vì Zalo per-account UID.
  //
  // Body cờ `commit=true` (default false): khi true sẽ upsert Friend row + link/backfill
  // Contact — dùng cho NewMessageDialog "Bắt đầu chat" (commitment). Khi false (default,
  // dùng cho ZaloUserInfoDialog avatar click) chỉ tạo Conv, KHÔNG sinh Friend row "ma"
  // để Contacts view không hiện KH Con chưa thực sự chat.
  //
  // Friend row chính thức sinh ra khi:
  //  - Có inbound/outbound msg đầu tiên (qua applyFriendAggregate)
  //  - Friend sync từ Zalo getAllFriends (đã kết bạn)
  //  - commit=true ở đây (explicit user action)
  app.post('/api/v1/conversations/ensure-by-uid', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const body = (request.body || {}) as {
        zaloAccountId?: string;
        uid?: string;
        // commit=true → tạo Friend + link Contact ngay (explicit "Bắt đầu chat")
        commit?: boolean;
        // Snapshot từ lookup result (chỉ dùng khi commit=true)
        zaloName?: string;
        zaloAvatarUrl?: string;
        zaloGlobalId?: string;
        zaloUsername?: string;
        phone?: string;
        // Contact link mode khi commit=true:
        //   'auto' (default) = match theo zaloUid/zaloGlobalId/phone, không tạo mới
        //   'attach:<contactId>' = attach Friend vào Contact cụ thể (user picked)
        //   'create' = tạo Contact mới
        contactMode?: string;
      };
      if (!body.zaloAccountId || !body.uid) {
        return reply.status(400).send({ error: 'zaloAccountId và uid required' });
      }
      const account = await prisma.zaloAccount.findFirst({
        where: { id: body.zaloAccountId, orgId: user.orgId },
        select: { id: true },
      });
      if (!account) return reply.status(404).send({ error: 'Zalo account not found' });

      // Resolve contactId (chỉ tìm, KHÔNG tạo Friend ở chế độ default).
      // Order: zaloGlobalId > zaloUsername > zaloUid > phone (theo độ tin cậy globally-unique).
      let linkedContactId: string | null = null;
      if (body.zaloGlobalId) {
        const c = await prisma.contact.findFirst({
          where: { orgId: user.orgId, zaloGlobalId: body.zaloGlobalId, mergedInto: null },
          select: { id: true },
        });
        if (c) linkedContactId = c.id;
      }
      if (!linkedContactId && body.zaloUsername) {
        const c = await prisma.contact.findFirst({
          where: { orgId: user.orgId, zaloUsername: body.zaloUsername, mergedInto: null },
          select: { id: true },
        });
        if (c) linkedContactId = c.id;
      }
      if (!linkedContactId) {
        const c = await prisma.contact.findFirst({
          where: { orgId: user.orgId, zaloUid: body.uid, mergedInto: null },
          select: { id: true },
        });
        if (c) linkedContactId = c.id;
      }
      if (!linkedContactId && body.phone) {
        const canonical = normalizePhone(body.phone);
        if (canonical) {
          const c = await prisma.contact.findFirst({
            where: { orgId: user.orgId, phoneNormalized: canonical, mergedInto: null },
            select: { id: true },
          });
          if (c) linkedContactId = c.id;
        }
      }

      // commit=true → explicit commitment (NewMessageDialog "Bắt đầu chat")
      if (body.commit) {
        // contactMode handling
        if (body.contactMode?.startsWith('attach:')) {
          const cid = body.contactMode.slice(7);
          const c = await prisma.contact.findFirst({
            where: { id: cid, orgId: user.orgId, mergedInto: null },
            select: { id: true },
          });
          if (!c) return reply.status(400).send({ error: 'attach contact not found' });
          linkedContactId = cid;
        } else if (body.contactMode === 'create' || (!linkedContactId && body.phone)) {
          // Tạo Contact mới khi không match, hoặc khi user explicit chọn 'create'.
          // 2026-06-12 (anh báo lỗi "Ensure conversation failed" 500): trước khi tạo,
          // tìm Contact trùng unique key KỂ CẢ ĐÃ MERGE. Lý do: unique index
          // contacts_org_id_zalo_global_id_key KHÔNG có WHERE merged_into IS NULL (khác
          // index phone), nên 1 KH cùng zaloGlobalId đã bị gộp (merged_into != null) vẫn
          // chiếm unique → contact.create đụng P2002 → 500. Bước tìm trùng ở trên lọc
          // mergedInto:null nên KHÔNG thấy KH đã gộp → rơi vào create → crash. Có 342 KH
          // đã gộp còn giữ zaloGlobalId trong 1 org → lỗi diện rộng. Giải: tìm trùng
          // (không lọc merged) → đi theo mergedInto tới KH ĐÍCH còn sống → dùng lại.
          const dupId = await resolveExistingContactId(user.orgId, body.uid, body.zaloGlobalId, body.zaloUsername, body.phone);
          if (dupId) {
            linkedContactId = dupId;
            // Backfill zaloUid/global/username vào KH đích nếu thiếu (giống nhánh else-if dưới).
            await prisma.contact.update({
              where: { id: dupId },
              data: {
                ...(body.uid ? { zaloUid: body.uid } : {}),
                ...(body.zaloGlobalId ? { zaloGlobalId: body.zaloGlobalId } : {}),
                ...(body.zaloUsername ? { zaloUsername: body.zaloUsername } : {}),
                hasZalo: true,
              },
            }).catch(() => {});
          } else {
            try {
              const newC = await prisma.contact.create({
                data: {
                  orgId: user.orgId,
                  zaloUid: body.uid,
                  zaloGlobalId: body.zaloGlobalId || null,
                  zaloUsername: body.zaloUsername || null,
                  phone: body.phone || null,
                  fullName: body.zaloName || (body.phone ? `KH ${body.phone}` : `KH-${body.uid.slice(-4)}`),
                  avatarUrl: body.zaloAvatarUrl || null,
                  hasZalo: true,
                  source: 'compose_new',
                },
                select: { id: true },
              });
              linkedContactId = newC.id;
            } catch (createErr: unknown) {
              // Fail-safe race: nếu vẫn đụng unique (P2002) do row đã merge / KH song song
              // tạo cùng lúc → resolve lại + dùng KH đích thay vì crash 500.
              if ((createErr as { code?: string })?.code === 'P2002') {
                const fallbackId = await resolveExistingContactId(user.orgId, body.uid, body.zaloGlobalId, body.zaloUsername, body.phone);
                if (!fallbackId) throw createErr;
                linkedContactId = fallbackId;
              } else {
                throw createErr;
              }
            }
          }
        } else if (linkedContactId) {
          // Backfill zaloUid/global/username vào Contact đã có (nếu thiếu)
          await prisma.contact.update({
            where: { id: linkedContactId },
            data: {
              ...(body.uid ? { zaloUid: body.uid } : {}),
              ...(body.zaloGlobalId ? { zaloGlobalId: body.zaloGlobalId } : {}),
              ...(body.zaloUsername ? { zaloUsername: body.zaloUsername } : {}),
              hasZalo: true,
            },
          }).catch(() => {});
        }

        // Upsert Friend cho cặp (nick, uid) — commitment thực sự
        if (linkedContactId) {
          await prisma.friend.upsert({
            where: {
              zaloAccountId_zaloUidInNick: {
                zaloAccountId: body.zaloAccountId,
                zaloUidInNick: body.uid,
              },
            },
            create: {
              orgId: user.orgId,
              contactId: linkedContactId,
              zaloAccountId: body.zaloAccountId,
              zaloUidInNick: body.uid,
              relationshipKind: 'chatting_stranger',
              hasConversation: true,
              zaloDisplayName: body.zaloName || null,
              zaloAvatarUrl: body.zaloAvatarUrl || null,
              zaloGlobalId: body.zaloGlobalId || null,
              zaloUsername: body.zaloUsername || null,
            },
            update: {
              hasConversation: true,
              ...(body.zaloName ? { zaloDisplayName: body.zaloName } : {}),
              ...(body.zaloAvatarUrl ? { zaloAvatarUrl: body.zaloAvatarUrl } : {}),
              ...(body.zaloGlobalId ? { zaloGlobalId: body.zaloGlobalId } : {}),
              ...(body.zaloUsername ? { zaloUsername: body.zaloUsername } : {}),
            },
          }).catch((err: unknown) => {
            logger.warn('[ensure-by-uid] Friend upsert failed:', err);
          });
        }
      }

      const existing = await prisma.conversation.findFirst({
        where: { zaloAccountId: body.zaloAccountId, externalThreadId: body.uid },
        select: { id: true, contactId: true },
      });
      if (existing) {
        // 2026-06-12 — relink conv CŨ về KH đích còn sống khi commit. Conv tạo từ lần lỗi
        // trước có thể đang trỏ contactId NULL hoặc 1 KH đã merged (merged_into != null) →
        // mở chat sẽ hiện KH đã gộp. Khi user "Bắt đầu chat" (commit) + đã resolve được KH
        // đích, cập nhật lại contactId nếu khác. Không đụng khi không commit (giữ nguyên).
        if (body.commit && linkedContactId && existing.contactId !== linkedContactId) {
          await prisma.conversation.update({
            where: { id: existing.id },
            data: { contactId: linkedContactId },
          }).catch((err: unknown) => {
            logger.warn('[ensure-by-uid] relink existing conv failed:', err);
          });
        }
        return reply.send({ conversationId: existing.id, created: false });
      }

      // CHỐNG XÉ globalId-aware (anh chốt 2026-06-22): UID này chưa có conv → nếu KH (cùng globalId)
      // đã có hội thoại trên nick dưới UID khác → mở cái đó, KHÔNG đẻ hội thoại thứ 2.
      const reuseId = await findExistingUserConversation({
        orgId: user.orgId, nickId: body.zaloAccountId, externalThreadId: body.uid, contactId: linkedContactId,
      });
      if (reuseId) return reply.send({ conversationId: reuseId, created: false });

      const created = await prisma.conversation.create({
        data: {
          orgId: user.orgId,
          zaloAccountId: body.zaloAccountId,
          contactId: linkedContactId,
          threadType: 'user',
          externalThreadId: body.uid,
          // 2026-05-28: NULL cho conv vừa tạo từ ensure-conversation (Lead Pool /
          // Friend click "Bắt đầu chat") — KHÔNG set new Date() vì conv chưa có
          // message thật → bug pin-top vĩnh viễn nếu set timestamp.
          lastMessageAt: null,
          unreadCount: 0,
          isReplied: false,
        },
        select: { id: true },
      });
      return reply.send({ conversationId: created.id, created: true });
    } catch (err) {
      logger.error('[conversations] ensure-by-uid error:', err);
      return reply.status(500).send({ error: 'Ensure conversation failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/friends/:id/promote-to-parent — gỡ Friend Con thành KH Cha mới ──
  // Tạo Contact mới từ Friend (1 Zalo identity per nick CRM), move Friend +
  // Conversation tương ứng sang Contact mới. Cha cũ giữ lại các Friend khác.
  // Copy statusId + leadScore từ Friend sang Contact mới (giữ data per-pair).
  app.post('/api/v1/friends/:id/promote-to-parent', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id: friendId } = request.params as { id: string };
      const body = (request.body || {}) as { fullName?: string };

      const friend = await prisma.friend.findFirst({
        where: { id: friendId, orgId: user.orgId },
        select: {
          id: true, contactId: true, zaloAccountId: true, zaloUidInNick: true,
          statusId: true, leadScore: true, aliasInNick: true,
          zaloDisplayName: true, zaloAvatarUrl: true,
        },
      });
      if (!friend) return reply.status(404).send({ error: 'Friend not found' });

      // Get default status for org (fallback)
      const defaultStatus = await prisma.status.findFirst({
        where: { orgId: user.orgId, isDefault: true },
        select: { id: true },
      });

      // Build display name: body override > zaloDisplayName (per-identity snapshot)
      // > aliasInNick > "KH-{last4 UID}". KHÔNG dùng parent name vì sẽ leak tên Cha.
      const last4 = friend.zaloUidInNick.slice(-4);
      const fullName = body.fullName?.trim()
        || friend.zaloDisplayName
        || friend.aliasInNick
        || `KH-${last4}`;

      const result = await tenantTransaction(async (tx) => {
        // 1. Create new Contact with friend's per-pair status/score/avatar
        const newContact = await tx.contact.create({
          data: {
            orgId: user.orgId,
            zaloUid: friend.zaloUidInNick,
            fullName,
            avatarUrl: friend.zaloAvatarUrl,
            statusId: friend.statusId ?? defaultStatus?.id ?? null,
            leadScore: friend.leadScore,
            hasZalo: true,
          },
        });

        // 2. Move Friend to new Contact
        await tx.friend.update({
          where: { id: friend.id },
          data: { contactId: newContact.id },
        });

        // 3. Move Conversations matching (zaloAccountId, externalThreadId=zaloUidInNick)
        const movedConvs = await tx.conversation.updateMany({
          where: {
            zaloAccountId: friend.zaloAccountId,
            externalThreadId: friend.zaloUidInNick,
            orgId: user.orgId,
          },
          data: { contactId: newContact.id },
        });

        // 4. Audit log
        await tx.activityLog.create({
          data: {
            orgId: user.orgId,
            userId: user.id,
            action: 'friend_promoted_to_parent',
            entityType: 'contact',
            entityId: newContact.id,
            details: {
              fromContactId: friend.contactId,
              friendId: friend.id,
              zaloUidInNick: friend.zaloUidInNick,
              movedConversations: movedConvs.count,
            },
          },
        });

        return { newContact, movedConversations: movedConvs.count };
      });

      return reply.send(result);
    } catch (err) {
      logger.error('[friends] promote-to-parent error:', err);
      return reply.status(500).send({ error: 'Promote failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/:id/merge-into — gắn Contact này làm Friends của Contact Cha ──
  // Move all Friends + Conversations + Appointments từ source → target, mark source mergedInto.
  // Use case: sale realize 2 Contact thực ra là cùng person (vd 2 Zalo account khác globalId).
  app.post('/api/v1/contacts/:id/merge-into', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id: sourceId } = request.params as { id: string };
      const { parentContactId: targetId } = (request.body || {}) as { parentContactId?: string };
      if (!targetId) return reply.status(400).send({ error: 'parentContactId (target) required' });
      if (targetId === sourceId) return reply.status(400).send({ error: 'Cannot merge into itself' });

      // Validate both contacts cùng org + chưa merged
      const [source, target] = await Promise.all([
        prisma.contact.findFirst({ where: { id: sourceId, orgId: user.orgId, mergedInto: null } }),
        prisma.contact.findFirst({ where: { id: targetId, orgId: user.orgId, mergedInto: null } }),
      ]);
      if (!source) return reply.status(404).send({ error: 'Source contact not found' });
      if (!target) return reply.status(404).send({ error: 'Target contact not found' });

      // Reuse mergeContacts helper (handles Friend conflict via unique constraint).
      await mergeContacts(user.orgId, user.id, targetId, [sourceId]);
      return reply.send({ merged: true, sourceId, targetId });
    } catch (err) {
      logger.error('[contacts] merge-into error:', err);
      return reply.status(500).send({ error: 'Merge failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/:id/link-parent — gắn 1 Contact (son) vào 1 Contact khác (father) ──
  app.post('/api/v1/contacts/:id/link-parent', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const { parentContactId } = (request.body || {}) as { parentContactId?: string };
      if (!parentContactId) return reply.status(400).send({ error: 'parentContactId required' });
      if (parentContactId === id) return reply.status(400).send({ error: 'Cannot link contact to itself' });

      // Cha + con phải cùng org
      const [child, parent] = await Promise.all([
        prisma.contact.findFirst({ where: { id, orgId: user.orgId }, select: { id: true, mergedInto: true, children: { select: { id: true } } } }),
        prisma.contact.findFirst({ where: { id: parentContactId, orgId: user.orgId }, select: { id: true, parentContactId: true, mergedInto: true } }),
      ]);
      if (!child) return reply.status(404).send({ error: 'Child contact not found' });
      if (!parent) return reply.status(404).send({ error: 'Parent contact not found' });
      if (child.mergedInto) return reply.status(400).send({ error: 'Child already hard-merged via globalId' });
      if (parent.mergedInto) return reply.status(400).send({ error: 'Parent already hard-merged via globalId' });
      // Block 3-level hierarchy: parent phải là root (parentContactId=NULL)
      if (parent.parentContactId) return reply.status(400).send({ error: 'Parent must itself be a root contact (no parent)' });
      // Block cycle: nếu child đang có children, không cho biến nó thành con
      if (child.children.length > 0) return reply.status(400).send({ error: 'This contact has children — split them out first before linking as child' });

      const updated = await prisma.contact.update({
        where: { id },
        data: { parentContactId },
      });
      // Audit
      await prisma.activityLog.create({
        data: {
          orgId: user.orgId,
          userId: user.id,
          action: 'contact_link_parent',
          entityType: 'contact',
          entityId: id,
          details: { parentContactId },
        },
      });
      return reply.send(updated);
    } catch (err) {
      logger.error('[contacts] link-parent error:', err);
      return reply.status(500).send({ error: 'Failed to link parent' });
    }
  });

  // ── POST /api/v1/contacts/:id/unlink-parent — tách Contact thành KH Cha riêng ─
  app.post('/api/v1/contacts/:id/unlink-parent', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const contact = await prisma.contact.findFirst({
        where: { id, orgId: user.orgId },
        select: { id: true, parentContactId: true },
      });
      if (!contact) return reply.status(404).send({ error: 'Contact not found' });
      if (!contact.parentContactId) return reply.status(400).send({ error: 'Contact already a root (no parent)' });

      const updated = await prisma.contact.update({
        where: { id },
        data: { parentContactId: null },
      });
      await prisma.activityLog.create({
        data: {
          orgId: user.orgId,
          userId: user.id,
          action: 'contact_unlink_parent',
          entityType: 'contact',
          entityId: id,
          details: { previousParentId: contact.parentContactId },
        },
      });
      return reply.send(updated);
    } catch (err) {
      logger.error('[contacts] unlink-parent error:', err);
      return reply.status(500).send({ error: 'Failed to unlink parent' });
    }
  });

  // ── GET /api/v1/contacts/parent-candidates — list undismissed suggestion ────
  app.get('/api/v1/contacts/parent-candidates', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const candidates = await prisma.parentCandidate.findMany({
        where: { orgId: user.orgId, dismissed: false, resolvedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      // Hydrate contact info cho mỗi candidate
      const allIds = Array.from(new Set(candidates.flatMap(c => c.contactIds)));
      const contacts = allIds.length === 0 ? [] : await prisma.contact.findMany({
        where: { id: { in: allIds }, orgId: user.orgId },
        select: { id: true, fullName: true, phone: true, zaloUid: true, zaloGlobalId: true, avatarUrl: true, parentContactId: true },
      });
      // PRIVACY 2026-06-11 (audit H7): blur PII KH thuộc nick main non-owner.
      const { buildPrivacyContext, buildOffendingContactIds, redactContact } =
        await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const offending = await buildOffendingContactIds(allIds, privacyCtx);
      const byId = new Map(
        contacts.map((c) => [c.id, offending.has(c.id) ? redactContact(c, privacyCtx) : c]),
      );
      const enriched = candidates.map(c => ({
        ...c,
        contacts: c.contactIds.map(id => byId.get(id)).filter(Boolean),
      }));
      return reply.send({ candidates: enriched });
    } catch (err) {
      logger.error('[contacts] list parent-candidates error:', err);
      return reply.status(500).send({ error: 'Failed to list candidates' });
    }
  });

  // ── POST /api/v1/contacts/parent-candidates/:id/accept ───────────────────────
  // body: { parentContactId } — chỉ định contact nào làm Cha (canonical), các còn lại làm Con
  app.post('/api/v1/contacts/parent-candidates/:id/accept', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const { parentContactId } = (request.body || {}) as { parentContactId?: string };
      if (!parentContactId) return reply.status(400).send({ error: 'parentContactId required' });

      const candidate = await prisma.parentCandidate.findFirst({
        where: { id, orgId: user.orgId, dismissed: false, resolvedAt: null },
      });
      if (!candidate) return reply.status(404).send({ error: 'Candidate not found or already resolved' });
      if (!candidate.contactIds.includes(parentContactId)) {
        return reply.status(400).send({ error: 'parentContactId must be in candidate group' });
      }

      // Set parentContactId cho các contact khác trong cụm
      const childrenIds = candidate.contactIds.filter(cid => cid !== parentContactId);
      await tenantTransaction(async (tx) => {
        for (const cid of childrenIds) {
          await tx.contact.updateMany({
            where: { id: cid, orgId: user.orgId, mergedInto: null, parentContactId: null },
            data: { parentContactId },
          });
        }
        await tx.parentCandidate.update({
          where: { id },
          data: { resolvedAt: new Date(), resolvedBy: user.id, dismissed: false },
        });
        await tx.activityLog.create({
          data: {
            orgId: user.orgId, userId: user.id,
            action: 'parent_candidate_accept', entityType: 'contact', entityId: parentContactId,
            details: { candidateId: id, childrenIds, matchType: candidate.matchType },
          },
        });
      });
      return reply.send({ accepted: true, parentContactId, childrenCount: childrenIds.length });
    } catch (err) {
      logger.error('[contacts] accept parent-candidate error:', err);
      return reply.status(500).send({ error: 'Failed to accept candidate' });
    }
  });

  // ── POST /api/v1/contacts/parent-candidates/:id/dismiss ──────────────────────
  app.post('/api/v1/contacts/parent-candidates/:id/dismiss', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const candidate = await prisma.parentCandidate.findFirst({ where: { id, orgId: user.orgId } });
      if (!candidate) return reply.status(404).send({ error: 'Candidate not found' });
      await prisma.parentCandidate.update({
        where: { id },
        data: { dismissed: true, resolvedAt: new Date(), resolvedBy: user.id },
      });
      return reply.send({ dismissed: true });
    } catch (err) {
      logger.error('[contacts] dismiss parent-candidate error:', err);
      return reply.status(500).send({ error: 'Failed to dismiss candidate' });
    }
  });

  // ── POST /api/v1/admin/run-detector — chạy duplicate-detector ngay, không đợi 02:30 UTC cron
  //    Endpoint admin-only (owner/admin role). Trả về stats sau khi chạy xong.
  //    Use case: sau khi sync backfill globalId cho Contact stub legacy, anh muốn detector
  //    auto-merge ngay không đợi cron daily next.
  app.post('/api/v1/admin/run-detector', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      if (!['owner', 'admin'].includes(user.role)) {
        return reply.status(403).send({ error: 'Chỉ admin/owner được phép trigger detector' });
      }
      const startedAt = Date.now();
      logger.info(`[admin] run-detector triggered by user ${user.id}`);
      // Lazy import — tránh circular dep + chỉ load khi cần
      const { runContactIntelligence } = await import('./contact-intelligence.js');
      await runContactIntelligence();
      const durationMs = Date.now() - startedAt;
      // Stats sau khi chạy: count parent candidates undismissed, duplicate groups unresolved
      const [candidates, duplicates] = await Promise.all([
        prisma.parentCandidate.count({ where: { orgId: user.orgId, dismissed: false } }),
        prisma.duplicateGroup.count({ where: { orgId: user.orgId, resolved: false } }),
      ]);
      return reply.send({
        ok: true,
        durationMs,
        parentCandidates: candidates,
        duplicateGroups: duplicates,
      });
    } catch (err) {
      logger.error('[admin] run-detector error:', err);
      return reply.status(500).send({ error: 'Detector run failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/admin/migrate-status-table — one-off seed + convert enum ────
  app.post('/api/v1/admin/migrate-status-table', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const result = await migrateStatusTable();
      return reply.send(result);
    } catch (err) {
      logger.error('[contacts] migrate-status-table error:', err);
      return reply.status(500).send({ error: 'Migration failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/backfill-missing-friends — tạo Friend row thiếu cho conversations ──
  app.post('/api/v1/contacts/backfill-missing-friends', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const result = await backfillMissingFriends();
      return reply.send(result);
    } catch (err) {
      logger.error('[contacts] Backfill missing friends error:', err);
      return reply.status(500).send({ error: 'Backfill failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/backfill-orphan-friends — fix Friend rows trỏ vào contact đã merged ──
  app.post('/api/v1/contacts/backfill-orphan-friends', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const result = await backfillOrphanFriends();
      return reply.send(result);
    } catch (err) {
      logger.error('[contacts] Backfill orphan friends error:', err);
      return reply.status(500).send({ error: 'Backfill failed', detail: String(err) });
    }
  });

  // ── POST /api/v1/contacts/backfill-friend-display-name — resolve per-identity Zalo name+avatar ─
  app.post('/api/v1/contacts/backfill-friend-display-name', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const result = await backfillFriendDisplayName();
      return reply.send(result);
    } catch (err) {
      logger.error('[contacts] Backfill friend display name error:', err);
      return reply.status(500).send({ error: 'Backfill failed', detail: String(err) });
    }
  });
}
