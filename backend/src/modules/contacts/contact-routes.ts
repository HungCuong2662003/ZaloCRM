// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
/**
 * contact-routes.ts — REST API for CRM contact management.
 * Supports list, detail, create, update, delete, pipeline view, and tag updates.
 * All routes require JWT auth and are scoped to user's org.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { emitChatMessage } from '../../shared/realtime/emit-chat.js';
import { prisma, tenantTransaction } from '../../shared/database/prisma-client.js';
import { authMiddleware } from '../auth/auth-middleware.js';
import { isBlurContaminated } from '../privacy/redact.js';
import { requireAnyGrant, requireGrant } from '../rbac/rbac-middleware.js';
import { logger } from '../../shared/utils/logger.js';
import { mergeContacts } from './merge-service.js';
import { findExistingUserConversation } from '../chat/conversation-resolver.js';
import { runContactIntelligence } from './contact-intelligence.js';
import { backfillGlobalId, backfillOrphanFriends } from './backfill-global-id.js';
import { backfillMissingFriends } from './backfill-missing-friends.js';
import { backfillFriendDisplayName } from './backfill-friend-display-name.js';
import { migrateStatusTable } from './status-migration.js';
import { computeAggregateDisplay, computeViewerPreview, AGGREGATE_INCLUDE } from './contact-aggregate-display.js';
import { getContactScope, assertContactVisible, attachContactCollaboratorByUser, assertContactEditable } from './contact-scope.js';
import { getZaloScope } from '../zalo/zalo-scope.js';
import { runAutomationRules } from '../../shared/ee-registry/automation.js';
import { normalizePhone } from '../../shared/utils/phone.js';
import { logActivity, computeDiff } from '../activity/activity-logger.js';
import { emitWebhook } from '../api/webhook-service.js';

type QueryParams = Record<string, string>;

import { registerContactRelationsRoutes } from './contact-relations-routes.js';

export async function contactRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);

  // ── GET /api/v1/contacts — list with filters and pagination ───────────────
  app.get('/api/v1/contacts', { preHandler: requireGrant('contact', 'access') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const {
        page = '1',
        limit = '50',
        search = '',
        source = '',
        status = '',          // legacy enum
        statusId = '',        // dynamic Status table
        assignedUserId = '',
        threadType = '',      // 'user' | 'group' — filter qua conversations relation
        hasZalo = '',         // 'true' | 'false' | 'unknown'
        multiNick = '',       // 'true' = childrenCount > 1 (đa Zalo identity)
        scoreMin = '',
        scoreMax = '',
        relationshipKindAny = '', // CSV: 'friend,pending_friend,...' — match KH có ≥1 Friend kind đó
        dateFrom = '',
        dateTo = '',
        sort = '',            // 'score' = lead score cao lên đầu; mặc định = lastActivity desc
        sequenceAttachMin = '', // #4: lọc KH đã gắn ≥ N sequence (đếm CareSession, auto+manual)
        friendInviteMin = '',   // #3: lọc KH đã được gửi kết bạn ≥ N lần
      } = request.query as QueryParams;

      const where: any = { orgId: user.orgId, mergedInto: null };
      // Phase Contact Scope Hybrid 2026-05-27: filter theo ContactAccess (primary + collaborator).
      // Sale chỉ thấy KH mình primary/collab; manager thấy KH của subordinate; admin/owner thấy all.
      const cScope = await getContactScope(user.id, user.orgId, user.role);
      if (!cScope.isOrgAdmin && cScope.accessibleContactIds !== null) {
        where.id = { in: cScope.accessibleContactIds };
      }
      // Model B: mỗi Contact tự nó là "KH Cha"; con = Friend rows. KHÔNG filter parentContactId.
      if (source) where.source = source;
      if (status) where.status = status;
      if (statusId) where.statusId = statusId;
      if (assignedUserId) where.assignedUserId = assignedUserId;
      // 2026-06-03 fix (office-hours review): filter Zalo phải KHỚP logic hiển thị
      // zaloDisplay() ở frontend — "Có Zalo" = có Friend row HOẶC zalo identity HOẶC
      // hasZalo=true (không chỉ hasZalo raw). Trước đây filter dùng hasZalo raw nên
      // 1.360 KH có Friend nhưng hasZalo=null bị filter "Có Zalo" bỏ sót (lệch 33%).
      //
      //   "Có Zalo"        = hasZalo=true OR có Friend OR có zaloUid/globalId/username
      //   "Không tìm thấy" = KHÔNG có Zalo (none of yesShape) VÀ hasZalo=false (đã quét ra no)
      //   "Chưa tìm"       = KHÔNG có Zalo VÀ hasZalo=null (chưa quét)
      // Push vào where.AND để KHÔNG đụng where.OR của search.
      if (hasZalo === 'true' || hasZalo === 'false' || hasZalo === 'unknown') {
        // hasIdentity = các nguồn suy ra "có Zalo" NGOÀI hasZalo (friend/uid/globalId/username)
        const hasIdentityShape = [
          // FIX 4 nick-ghost (2026-06-13): "có Friend" = có Friend THẬT (không tính thẻ ma) →
          // KH chỉ có Friend ma không bị xếp nhầm vào "Có Zalo".
          { friends: { some: { zaloAccount: { archivedAt: null }, relationshipKind: { not: 'ghost' } } } },
          { zaloUid: { not: null } },
          { zaloGlobalId: { not: null } },
          { zaloUsername: { not: null } },
        ];
        where.AND = where.AND ?? [];
        if (hasZalo === 'true') {
          // Có Zalo: hasZalo=true HOẶC có identity (Friend/uid/...)
          where.AND.push({ OR: [{ hasZalo: true }, ...hasIdentityShape] });
        } else {
          // Không có identity nào + KHÔNG verified true → đúng nhóm "chưa quét / không có"
          where.AND.push({ NOT: { OR: hasIdentityShape } });
          where.AND.push({ hasZalo: hasZalo === 'false' ? false : null });
        }
      }
      // Score range — fallback Contact.leadScore (aggregate displayLeadScore tính sau)
      if (scoreMin || scoreMax) {
        where.leadScore = {};
        if (scoreMin) where.leadScore.gte = Number(scoreMin) || 0;
        if (scoreMax) where.leadScore.lte = Number(scoreMax) || 100;
      }
      // Date range — theo lastActivity (sort cũng dùng field này → khớp UX intent)
      if (dateFrom || dateTo) {
        where.lastActivity = {};
        if (dateFrom) where.lastActivity.gte = new Date(dateFrom);
        if (dateTo) where.lastActivity.lte = new Date(dateTo + 'T23:59:59.999Z');
      }
      // 2026-06-03 fix: Loại = PHÂN LOẠI người vs nhóm (KHÔNG phải "có hội thoại mới lọc").
      // Nhóm = contact đại diện 1 hội thoại group Zalo ("BTC Tuyển Sinh CEOSG11"): không SĐT
      //        + có group conversation + không có user conversation.
      // Cá nhân = người thật (có SĐT HOẶC user conv HOẶC không phải nhóm). KH no-Zalo/chưa chat
      //        VẪN là cá nhân → hiện ra (trước đây 'user' bắt phải có conv nên ẩn hết no-Zalo).
      if (threadType === 'group') {
        where.AND = where.AND ?? [];
        where.AND.push({ conversations: { some: { threadType: 'group', orgId: user.orgId } } });
        where.AND.push({ conversations: { none: { threadType: 'user', orgId: user.orgId } } });
        where.AND.push({ OR: [{ phone: null }, { phone: '' }] });
      } else if (threadType === 'user') {
        // Cá nhân = KHÔNG phải nhóm thuần. NOT(group-shape).
        where.AND = where.AND ?? [];
        where.AND.push({
          NOT: {
            AND: [
              { conversations: { some: { threadType: 'group', orgId: user.orgId } } },
              { conversations: { none: { threadType: 'user', orgId: user.orgId } } },
              { OR: [{ phone: null }, { phone: '' }] },
            ],
          },
        });
      }
      // RelationshipKind aggregate: KH có ≥1 Friend với kind trong list
      if (relationshipKindAny) {
        const kinds = relationshipKindAny.split(',').map(s => s.trim()).filter(Boolean);
        if (kinds.length > 0) {
          where.friends = { some: { relationshipKind: { in: kinds } } };
        }
      }
      if (search) {
        // Fast path: phone chính match phoneNormalized indexed exact (normalize input
        // canonical về 84xxx). phone2/phone3 vẫn dùng contains variants (ít dùng).
        const canonicalPhone = normalizePhone(search);
        const digits = search.replace(/[^\d]/g, '');
        const phone2_3Variants: string[] = [];
        if (digits.length >= 9) {
          phone2_3Variants.push(digits);
          if (digits.startsWith('0')) phone2_3Variants.push('84' + digits.slice(1));
          else if (digits.startsWith('84')) phone2_3Variants.push('0' + digits.slice(2));
        }
        const phone23Clauses = phone2_3Variants.flatMap(p => [
          { phone2: { contains: p } },
          { phone3: { contains: p } },
        ]);
        where.OR = [
          { fullName: { contains: search, mode: 'insensitive' } },
          { crmName: { contains: search, mode: 'insensitive' } },
          ...(canonicalPhone ? [{ phoneNormalized: { equals: canonicalPhone } }] : []),
          ...phone23Clauses,
          { email: { contains: search, mode: 'insensitive' } },
          { zaloUid: { equals: search } },
          { zaloGlobalId: { equals: search } },
          { zaloUsername: { equals: search } },
        ];
      }

      // #4 (2026-06-20): lọc "KH đã gắn ≥ N sequence". Mỗi lần gắn (auto qua trigger HOẶC
      // manual qua sale) tạo 1 CareSession → đếm rows = số lần gắn. Pre-resolve contactId đạt
      // ngưỡng rồi GIAO với where.id (scope sale) hiện có để không vượt rào quyền.
      const seqMinN = parseInt(sequenceAttachMin) || 0;
      if (seqMinN > 0) {
        const grouped = await prisma.careSession.groupBy({
          by: ['contactId'],
          where: { orgId: user.orgId },
          _count: { contactId: true },
          having: { contactId: { _count: { gte: seqMinN } } },
        });
        const seqIds = grouped.map((g) => g.contactId);
        if (where.id?.in) {
          const allow = new Set(where.id.in as string[]);
          where.id = { in: seqIds.filter((id) => allow.has(id)) };
        } else {
          where.id = { in: seqIds };
        }
      }

      // #3 (2026-06-20): lọc "KH đã được gửi kết bạn ≥ N lần" — cột Contact.friendInviteSentCount.
      const fiMinN = parseInt(friendInviteMin) || 0;
      if (fiMinN > 0) {
        where.friendInviteSentCount = { gte: fiMinN };
      }

      const pageNum = parseInt(page);
      const limitNum = parseInt(limit);

      // Sort: tương tác mới nhất lên đầu (theo design D2 trong office-hours doc).
      // lastActivity null → cuối cùng. Indexed @@index([orgId, lastActivity]).
      const [contacts, total] = await Promise.all([
        prisma.contact.findMany({
          where,
          include: {
            assignedUser: { select: { id: true, fullName: true, email: true } },
            _count: { select: { conversations: true, appointments: true } },
            ...AGGREGATE_INCLUDE,
          },
          // sort=score → lead score cao lên đầu; mặc định = tương tác mới nhất.
          orderBy: (sort === 'score'
            ? [
                // leadScore Int @default(0) — KHÔNG nullable → Prisma chỉ nhận
                // SortOrder thuần ('desc'), không nhận {sort,nulls} (gây 500).
                { leadScore: 'desc' },
                { lastActivity: { sort: 'desc', nulls: 'last' } },
              ]
            : [
                { lastActivity: { sort: 'desc', nulls: 'last' } },
                { updatedAt: 'desc' },
              ]) as any,
          skip: (pageNum - 1) * limitNum,
          take: limitNum,
        }),
        prisma.contact.count({ where }),
      ]);

      // #4: đếm số lần gắn sequence (CareSession) cho các KH trong TRANG này — tổng + đang chạy.
      // 1 query groupBy theo (contactId, state), indexed @@index([orgId, contactId, nickId, state]).
      const pageContactIds = contacts.map((c) => c.id);
      const seqAgg = pageContactIds.length
        ? await prisma.careSession.groupBy({
            by: ['contactId', 'state'],
            where: { orgId: user.orgId, contactId: { in: pageContactIds } },
            _count: { _all: true },
          })
        : [];
      const seqCountMap = new Map<string, { total: number; active: number }>();
      for (const g of seqAgg) {
        const cur = seqCountMap.get(g.contactId) ?? { total: 0, active: 0 };
        cur.total += g._count._all;
        if (g.state === 'active') cur.active += g._count._all;
        seqCountMap.set(g.contactId, cur);
      }

      // Phase Contact Scope Hybrid 2026-05-27: per-viewer preview + aggregate.
      // Sale chỉ thấy preview/score/status từ Friend rows của nick mình; admin/owner giữ aggregate global.
      const zScope = cScope.isOrgAdmin
        ? null
        : await getZaloScope(user.id, user.orgId, user.role);
      const visibleZaloIds: Set<string> | null = zScope ? new Set(zScope.accessibleIds) : null;

      // Aggregate + multiNick post-filter (childrenCount requires friends count after load)
      const multiNickOnly = multiNick === 'true';
      const enriched = contacts
        .map((c) => {
          const nicksByKind: Record<string, number> = {};
          for (const f of c.friends ?? []) {
            nicksByKind[f.relationshipKind] = (nicksByKind[f.relationshipKind] || 0) + 1;
          }
          // Per-viewer: filter friends visible cho viewer cho aggregate display.
          const visibleFriends = visibleZaloIds
            ? (c.friends ?? []).filter((f: any) => visibleZaloIds.has(f.zaloAccountId))
            : undefined;
          const display = computeAggregateDisplay(c, visibleFriends as any);
          const preview = computeViewerPreview(c as any, visibleZaloIds);
          const isPrimary = cScope.primaryContactIds.has(c.id);
          return {
            ...c,
            ...(preview ?? {}),
            nicksByKind,
            ...display,
            // Phase Contact Scope Hybrid: badge UI render — "Phụ trách chính" vs "Đồng đội cùng chăm"
            viewerRole: cScope.isOrgAdmin ? 'admin' : (isPrimary ? 'primary' : 'collaborator'),
            // #4: số lần gắn sequence (auto+manual) ở mức Cha (SĐT) — tổng + đang chạy.
            sequenceAttachCount: seqCountMap.get(c.id)?.total ?? 0,
            sequenceActiveCount: seqCountMap.get(c.id)?.active ?? 0,
          };
        })
        .filter((c) => !multiNickOnly || (c.childrenCount ?? 0) > 1);

      // PRIVACY 2026-06-11 (audit H3): blur PII của KH thuộc nick main non-owner.
      // Detail KH đã redact, list cũng phải nhất quán (nếu không đọc list = vượt rào).
      const { buildPrivacyContext, buildOffendingContactIds, redactContact } =
        await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const offending = await buildOffendingContactIds(enriched.map((c) => c.id), privacyCtx);
      const out = enriched.map((c) => (offending.has(c.id) ? redactContact(c, privacyCtx) : c));

      return { contacts: out, total, page: pageNum, limit: limitNum };
    } catch (err) {
      logger.error('[contacts] List error:', err);
      return reply.status(500).send({ error: 'Failed to fetch contacts' });
    }
  });

  // ── GET /api/v1/contacts/stats — metrics cho stats row đầu ContactsView ──
  // Tổng hợp số liệu nhanh (count theo dimension) cho dashboard mini phía top.
  // Tất cả filter scoped theo orgId + mergedInto IS NULL (skip merged secondaries).
  app.get('/api/v1/contacts/stats', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      // Phase Contact Scope Hybrid 2026-05-27: stats theo scope của viewer
      const cScope = await getContactScope(user.id, user.orgId, user.role);
      const base: any = { orgId: user.orgId, mergedInto: null };
      if (!cScope.isOrgAdmin && cScope.accessibleContactIds !== null) {
        base.id = { in: cScope.accessibleContactIds };
      }
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
      const sevenDaysAhead = new Date(now.getTime() + 7 * 86_400_000);

      // FIX 4 nick-ghost (2026-06-13, Codex #7): filter "Friend THẬT" (loại thẻ ma/đã ẩn +
      // dòng ghost) dùng chung cho stat counter — để "có nick chăm" + "multi-claim ≥3 nick"
      // không tính thẻ ma. Đồng bộ với AGGREGATE_INCLUDE.friends.where.
      // NHÓM C YC2 (2026-06-20): GIỮ archivedAt:null — nick ĐÃ XÓA KHÔNG tính là "đang chăm"
      // (tầng ĐẾM khác tầng "hiển thị hội thoại" của chat dùng DISPLAYABLE_NICK_WHERE). ĐỪNG
      // đổi sang DISPLAYABLE ở đây → số liệu Contact sẽ phình (đếm nick đã ngừng làm việc).
      const REAL_FRIEND_SOME = { some: { zaloAccount: { archivedAt: null }, relationshipKind: { not: 'ghost' } } };
      const [
        total,
        withNick,
        multiClaim3,
        revoked,
        noZalo,
        newToday,
        activeRecently,
        upcomingApt,
        highScore,
      ] = await Promise.all([
        prisma.contact.count({ where: base }),
        // Có nick chăm = có ≥1 Friend row THẬT (không tính thẻ ma)
        prisma.contact.count({ where: { ...base, friends: REAL_FRIEND_SOME } }),
        // Multi-claim ≥3 nick THẬT (Friend per-account distinct → count distinct zaloAccountId).
        // Proxy: ≥3 Friend rows thật (đủ chính xác vì Friend unique theo (account, uid)).
        prisma.contact.findMany({
          where: { ...base, friends: REAL_FRIEND_SOME },
          select: {
            id: true,
            _count: { select: { friends: { where: { zaloAccount: { archivedAt: null }, relationshipKind: { not: 'ghost' } } } } },
          },
        }).then((rows) => rows.filter((r) => r._count.friends >= 3).length),
        prisma.contact.count({ where: { ...base, consentStatus: 'revoked' } }),
        prisma.contact.count({ where: { ...base, hasZalo: false } }),
        prisma.contact.count({ where: { ...base, createdAt: { gte: startOfToday } } }),
        prisma.contact.count({ where: { ...base, lastActivity: { gte: sevenDaysAgo } } }),
        prisma.contact.count({
          where: {
            ...base,
            appointments: { some: { appointmentDate: { gte: now, lte: sevenDaysAhead } } },
          },
        }),
        prisma.contact.count({ where: { ...base, leadScore: { gte: 50 } } }),
      ]);

      return {
        total,
        withNick,
        multiClaim: multiClaim3,
        revoked,
        noZalo,
        newToday,
        activeRecently,
        upcomingApt,
        highScore,
      };
    } catch (err) {
      logger.error('[contacts] Stats error:', err);
      return reply.status(500).send({ error: 'Failed to compute stats' });
    }
  });

  // ── GET /api/v1/contacts/sources — danh sách nguồn khách (distinct + count) ──
  // Dùng cho dropdown bộ lọc "Nguồn khách" trên mobile. Bỏ null, sắp theo count desc.
  app.get('/api/v1/contacts/sources', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const grouped = await prisma.contact.groupBy({
        by: ['source'],
        where: { orgId: user.orgId, mergedInto: null, source: { not: null } },
        _count: { source: true },
        orderBy: { _count: { source: 'desc' } },
      });
      const sources = grouped
        .filter((g) => g.source)
        .map((g) => ({ source: g.source as string, count: g._count.source }));
      return { sources };
    } catch (err) {
      logger.error('[contacts] Sources error:', err);
      return reply.status(500).send({ error: 'Failed to list sources' });
    }
  });

  // ── GET /api/v1/contacts/pipeline — kanban grouped by generic status ──────
  app.get('/api/v1/contacts/pipeline', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const orgId = user.orgId;
      // Phase Contact Scope Hybrid 2026-05-27
      const cScope = await getContactScope(user.id, user.orgId, user.role);
      const scopeWhere: any = { orgId, status: { not: null }, mergedInto: null };
      if (!cScope.isOrgAdmin && cScope.accessibleContactIds !== null) {
        scopeWhere.id = { in: cScope.accessibleContactIds };
      }

      const pipeline = await prisma.contact.groupBy({
        by: ['status'],
        where: scopeWhere,
        _count: true,
      });

      // Fetch contacts per status for kanban cards (limit 20 per column)
      const statuses = pipeline.map((g) => g.status ?? 'unknown');
      const contactsByStatus: Record<string, any[]> = {};

      await Promise.all(
        statuses.map(async (st) => {
          const where: any = { orgId, status: st ?? null, mergedInto: null };
          if (!cScope.isOrgAdmin && cScope.accessibleContactIds !== null) {
            where.id = { in: cScope.accessibleContactIds };
          }
          const contacts = await prisma.contact.findMany({
            where,
            select: {
              id: true,
              fullName: true,
              phone: true,
              email: true,
              avatarUrl: true,
              status: true,
              nextAppointment: true,
              assignedUser: { select: { id: true, fullName: true } },
            },
            orderBy: { updatedAt: 'desc' },
            take: 20,
          });
          contactsByStatus[st ?? 'unknown'] = contacts;
        }),
      );

      // PRIVACY 2026-06-11 (audit H5): blur card KH thuộc nick main non-owner.
      const { buildPrivacyContext, buildOffendingContactIds, redactContact } =
        await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const allCardIds = Object.values(contactsByStatus).flat().map((c: any) => c.id);
      const offending = await buildOffendingContactIds(allCardIds, privacyCtx);

      const result = pipeline.map((g) => ({
        status: g.status ?? 'unknown',
        count: g._count,
        contacts: (contactsByStatus[g.status ?? 'unknown'] ?? []).map((c: any) =>
          offending.has(c.id) ? redactContact(c, privacyCtx) : c,
        ),
      }));

      return { pipeline: result };
    } catch (err) {
      logger.error('[contacts] Pipeline error:', err);
      return reply.status(500).send({ error: 'Failed to fetch pipeline' });
    }
  });

  // ── GET /api/v1/contacts/:id — detail + friends (per nick) + appointments ──
  // Model B: KH Con = Friend row. Cha aggregate displayStatus/displayLeadScore/
  // displayHasZalo từ friends (xem contact-aggregate-display.ts).
  app.get('/api/v1/contacts/:id', {
    // Privacy phase integration: Contact PII (name, phone, avatar) sẽ redact nếu requester
    // không own bất kỳ main-nick conv nào với contact này. Score/engagement metadata vẫn lộ.
    config: { contentClass: 'mixed' as const, rbacResource: 'contact' as const, rbacAction: 'access' as const },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };

      // Phase Contact Scope Hybrid 2026-05-27: assert access trước khi load detail
      const visible = await assertContactVisible({
        userId: user.id,
        orgId: user.orgId,
        legacyRole: user.role,
        contactId: id,
      });
      if (!visible) return reply.status(404).send({ error: 'Contact not found' });

      const contact = await prisma.contact.findFirst({
        where: { id, orgId: user.orgId },
        include: {
          assignedUser: { select: { id: true, fullName: true, email: true } },
          appointments: { orderBy: { appointmentDate: 'desc' }, take: 10 },
          _count: { select: { conversations: true } },
          ...AGGREGATE_INCLUDE,
        },
      });

      if (!contact) return reply.status(404).send({ error: 'Contact not found' });

      // Per-viewer aggregate + preview: sale chỉ thấy data từ Friend rows visible cho mình.
      const isAdmin = user.role === 'owner' || user.role === 'admin';
      const zScope = isAdmin ? null : await getZaloScope(user.id, user.orgId, user.role);
      const visibleZaloIds: Set<string> | null = zScope ? new Set(zScope.accessibleIds) : null;
      const visibleFriends = visibleZaloIds
        ? (contact.friends ?? []).filter((f: any) => visibleZaloIds.has(f.zaloAccountId))
        : undefined;
      const display = computeAggregateDisplay(contact, visibleFriends as any);
      const preview = computeViewerPreview(contact as any, visibleZaloIds);
      const cScope = await getContactScope(user.id, user.orgId, user.role);
      const viewerRole = cScope.isOrgAdmin
        ? 'admin'
        : (cScope.primaryContactIds.has(contact.id) ? 'primary' : 'collaborator');

      // Phase Riêng Tư 2026-05-22: blur PII nếu contact có friend row thuộc main-nick non-owned (Q4 lock)
      const { buildPrivacyContext, shouldRedactContactPii, redactContact } = await import('../privacy/redact.js');
      const privacyCtx = await buildPrivacyContext(request);
      const shouldRedact = await shouldRedactContactPii(contact.id, privacyCtx);
      const merged = { ...contact, ...(preview ?? {}), ...display, viewerRole };
      return shouldRedact ? redactContact(merged as any, privacyCtx) : merged;
    } catch (err) {
      logger.error('[contacts] Detail error:', err);
      return reply.status(500).send({ error: 'Failed to fetch contact' });
    }
  });

  // ── POST /api/v1/contacts — create new contact ────────────────────────────
  app.post('/api/v1/contacts', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const body = request.body as Record<string, any>;

      // Hồ sơ KH tổng (form Thêm KH style Smax 2026-06-03): demographic + multi-phone.
      const createBirthYear = (() => {
        if (body.birthYear === undefined || body.birthYear === null || body.birthYear === '') return undefined;
        const by = typeof body.birthYear === 'string' ? parseInt(body.birthYear, 10) : body.birthYear;
        return Number.isFinite(by) && by > 1900 && by < 2100 ? by : undefined;
      })();
      // GUARD chống blur ăn vào data (anh báo 2026-06-15) — từ chối tạo với tên chứa ▒.
      if (isBlurContaminated(body.fullName) || isBlurContaminated(body.crmName)) {
        return reply.status(400).send({
          error: 'blur_contaminated_name',
          hint: 'Tên chứa ký tự che (▒) — không thể lưu giá trị đã làm mờ',
        });
      }
      const contact = await prisma.contact.create({
        data: {
          orgId: user.orgId,
          fullName: body.fullName,
          crmName: body.crmName,
          phone: body.phone,
          email: body.email,
          zaloUid: body.zaloUid,
          avatarUrl: body.avatarUrl,
          source: body.source,
          sourceDate: body.sourceDate ? new Date(body.sourceDate) : undefined,
          status: body.status ?? 'new',
          nextAppointment: body.nextAppointment ? new Date(body.nextAppointment) : undefined,
          assignedUserId: body.assignedUserId,
          notes: body.notes,
          tags: body.tags ?? [],
          metadata: body.metadata ?? {},
          gender: body.gender || undefined,
          occupation: body.occupation || undefined,
          addressLine: body.addressLine || undefined,
          birthYear: createBirthYear,
          phonesExtra: Array.isArray(body.phonesExtra)
            ? body.phonesExtra.filter((p: any) => p && typeof p.phone === 'string' && p.phone.trim())
            : undefined,
        },
      });

      // Phase Contact Scope Hybrid 2026-05-27: nếu set assignedUserId → primary;
      // creator user → collaborator (nếu chưa primary).
      if (contact.assignedUserId) {
        await prisma.contactAccess.upsert({
          where: { contactId_userId: { contactId: contact.id, userId: contact.assignedUserId } },
          update: { role: 'primary' },
          create: {
            orgId: user.orgId,
            contactId: contact.id,
            userId: contact.assignedUserId,
            role: 'primary',
            source: 'auto_from_assignment',
          },
        });
      }
      if (user.id !== contact.assignedUserId) {
        await prisma.contactAccess.upsert({
          where: { contactId_userId: { contactId: contact.id, userId: user.id } },
          update: {},
          create: {
            orgId: user.orgId,
            contactId: contact.id,
            userId: user.id,
            role: contact.assignedUserId ? 'collaborator' : 'primary',
            source: 'manual',
          },
        });
      }

      const org = await prisma.organization.findUnique({
        where: { id: user.orgId },
        select: { id: true, name: true },
      });
      void runAutomationRules({
        trigger: 'contact_created',
        orgId: user.orgId,
        org,
        contact: {
          id: contact.id,
          fullName: contact.fullName,
          phone: contact.phone,
          status: contact.status,
          source: contact.source,
          assignedUserId: contact.assignedUserId,
        },
      });

      // Phase 7 — emit AutomationEvent for engine triggers bound to contact_created
      void (async () => {
        try {
          const { automationEventBus } = await import('../../shared/ee-registry/event-bus.js');
          automationEventBus.emit({
            type: 'contact_created',
            orgId: user.orgId,
            occurredAt: new Date(),
            contactId: contact.id,
            payload: {
              source: contact.source,
              status: contact.status,
              hasPhone: Boolean(contact.phone),
              hasZalo: Boolean(contact.zaloUid || contact.zaloGlobalId),
            },
          });
        } catch {
          // engine not loaded — silent
        }
      })();

      return reply.status(201).send(contact);
    } catch (err) {
      logger.error('[contacts] Create error:', err);
      return reply.status(500).send({ error: 'Failed to create contact' });
    }
  });

  // ── POST /api/v1/contacts/quick-create — Wedge A KH-chặn-Zalo 2026-05-28 ──
  // Sale add KH no-Zalo nhanh (chỉ Họ tên + SĐT) từ Contacts FAB hoặc Chat FAB.
  // Behavior:
  //  - Normalize phone (84xxx canonical) + reject nếu format không hợp lệ
  //  - Dedup check theo phoneNormalized + phone variants
  //  - Trùng → return {exists:true, contact:{...meta}} status 200 (FE hiện warning inline)
  //  - Chưa → create Contact với hasZalo=null, source='quick_add', ContactAccess primary cho creator
  app.post('/api/v1/contacts/quick-create', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const body = request.body as { fullName?: string; phone?: string; leadSource?: string };

      const fullName = (body.fullName ?? '').trim();
      const rawPhone = (body.phone ?? '').trim();
      if (!fullName) return reply.status(400).send({ error: 'fullName required' });
      if (!rawPhone) return reply.status(400).send({ error: 'phone required' });

      const phoneNormalized = normalizePhone(rawPhone);
      if (!phoneNormalized) {
        return reply.status(400).send({ error: 'invalid_phone', message: 'SĐT không hợp lệ' });
      }

      // Dedup: search theo phoneNormalized exact + phone variants (legacy rows)
      const phoneVariants = [
        phoneNormalized,
        '+' + phoneNormalized,
        '0' + phoneNormalized.slice(2),
      ];
      const existing = await prisma.contact.findFirst({
        where: {
          orgId: user.orgId,
          OR: [
            { phoneNormalized },
            { phone: { in: phoneVariants } },
            { phone2: { in: phoneVariants } },
            { phone3: { in: phoneVariants } },
          ],
        },
        select: {
          id: true, fullName: true, crmName: true, phone: true,
          hasZalo: true, assignedUserId: true,
          assignedUser: { select: { id: true, fullName: true } },
        },
      });

      if (existing) {
        // M55 2026-05-30: Sale B add trùng SĐT KH của sale A → auto-attach
        // ContactAccess.collaborator để counter "Cùng chăm" tăng + sale B
        // thấy KH trong list của mình (không bị ẩn). Idempotent + best-effort.
        await attachContactCollaboratorByUser({
          orgId: user.orgId,
          contactId: existing.id,
          userId: user.id,
          source: 'quick_add_duplicate',
        });

        // M55.2 2026-05-30: lastNoteAt cho dialog warning — sale biết KH đã
        // được chăm gần nhất bao giờ (chỉ ngày, không nội dung — privacy + compact).
        const lastNote = await prisma.note.findFirst({
          where: { orgId: user.orgId, contactId: existing.id },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });

        return reply.status(200).send({
          exists: true,
          contact: {
            id: existing.id,
            fullName: existing.crmName || existing.fullName,
            phone: existing.phone,
            hasZalo: existing.hasZalo,
            ownerUserId: existing.assignedUserId,
            ownerName: existing.assignedUser?.fullName ?? null,
            lastNoteAt: lastNote?.createdAt?.toISOString() ?? null,
          },
        });
      }

      const leadSource = (body.leadSource ?? 'quick_add').trim() || 'quick_add';
      const contact = await prisma.contact.create({
        data: {
          orgId: user.orgId,
          fullName,
          phone: rawPhone,
          phoneNormalized,
          source: leadSource,
          status: 'new',
          hasZalo: null, // chưa search Zalo
          assignedUserId: user.id,
          tags: [],
          metadata: {},
        },
        select: {
          id: true, fullName: true, crmName: true, phone: true,
          hasZalo: true, source: true, assignedUserId: true, createdAt: true,
        },
      });

      // ContactAccess primary cho sale tạo
      await prisma.contactAccess.upsert({
        where: { contactId_userId: { contactId: contact.id, userId: user.id } },
        update: { role: 'primary' },
        create: {
          orgId: user.orgId,
          contactId: contact.id,
          userId: user.id,
          role: 'primary',
          source: 'quick_add',
        },
      });

      // Fire automation trigger (best-effort, không throw)
      void (async () => {
        try {
          const org = await prisma.organization.findUnique({
            where: { id: user.orgId },
            select: { id: true, name: true },
          });
          await runAutomationRules({
            trigger: 'contact_created',
            orgId: user.orgId,
            org,
            contact: {
              id: contact.id,
              fullName: contact.fullName,
              phone: contact.phone,
              status: 'new',
              source: contact.source,
              assignedUserId: contact.assignedUserId,
            },
          });
        } catch {
          // silent
        }
      })();

      return reply.status(201).send({ exists: false, contact });
    } catch (err) {
      logger.error('[contacts] quick-create error:', err);
      return reply.status(500).send({ error: 'Failed to create contact' });
    }
  });

  // ── POST /api/v1/contacts/:id/virtual-conversation — M53 2026-05-30 ──────
  // Anh chốt Approach A: KH no-Zalo có conversation ảo trong /chat để sale ghi nhật ký + AI trợ lý.
  // Idempotent: nếu virtual conv đã tồn tại cho cặp (contact, nick mặc định của sale) thì return luôn.
  // externalThreadId synthetic: `virtual:{contactId}:{nickId}` để né unique constraint.
  app.post('/api/v1/contacts/:id/virtual-conversation', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id: contactId } = request.params as { id: string };

      // 1. Verify contact thuộc org + visible
      const contact = await prisma.contact.findFirst({
        where: { id: contactId, orgId: user.orgId },
        select: { id: true, fullName: true, crmName: true, phone: true, hasZalo: true, assignedUserId: true },
      });
      if (!contact) return reply.status(404).send({ error: 'Contact không tồn tại' });
      await assertContactVisible({
        userId: user.id,
        orgId: user.orgId,
        legacyRole: user.role,
        contactId,
      });

      // 2. Pick nick — M55 2026-05-30: ưu tiên nick mình sở hữu, fallback nick org
      // (sale mới chưa có nick Zalo vẫn mở được virtual chat — vì virtual ko gửi SDK,
      // chỉ cần 1 zaloAccountId hợp lệ trong org để satisfy schema FK).
      const scope = await getZaloScope(user.id, user.orgId, user.role);
      let myNickId: string | null =
        scope.accessibleIds.find((id) => scope.ownedIds.has(id)) ?? scope.accessibleIds[0] ?? null;

      if (!myNickId) {
        // Fallback: pick bất kỳ ZaloAccount nào trong org (virtual chat ko cần nick thật)
        const anyNick = await prisma.zaloAccount.findFirst({
          where: { orgId: user.orgId },
          select: { id: true },
        });
        myNickId = anyNick?.id ?? null;
      }

      if (!myNickId) {
        return reply.status(400).send({
          error: 'no_nick',
          message: 'Tổ chức chưa có nick Zalo nào. Vui lòng kết nối ít nhất 1 nick để dùng chat nội bộ.',
        });
      }

      // 2b. ƯU TIÊN hội thoại Zalo THẬT đang có (fix 2026-06-24): nếu KH đã có chat
      // thật (isVirtual=false) trong phạm vi sale thấy → "Nhắn tin" mở ĐÚNG chat đó,
      // KHÔNG tạo virtual mới (trước đây bỏ qua → đẻ đoạn chat ảo trùng + welcome
      // "vừa tạo khách hàng" gây hiểu nhầm là tạo KH mới).
      const realConv = await prisma.conversation.findFirst({
        where: {
          orgId: user.orgId,
          contactId,
          isVirtual: false,
          zaloAccountId: { in: scope.accessibleIds },
        },
        orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        select: { id: true },
      });
      if (realConv) {
        await attachContactCollaboratorByUser({
          orgId: user.orgId,
          contactId,
          userId: user.id,
          source: 'virtual_chat_open',
        });
        return reply.status(200).send({ conversationId: realConv.id, created: false });
      }

      // 3. Idempotent: tìm virtual conv đã có cho cặp (contact, nick) chưa
      const externalThreadId = `virtual:${contactId}:${myNickId}`;
      const existing = await prisma.conversation.findFirst({
        where: {
          orgId: user.orgId,
          contactId,
          zaloAccountId: myNickId,
          isVirtual: true,
        },
        select: { id: true },
      });

      if (existing) {
        // M55: idempotent — sale touch virtual conv → attach collaborator
        await attachContactCollaboratorByUser({
          orgId: user.orgId,
          contactId,
          userId: user.id,
          source: 'virtual_chat_open',
        });
        // M55.3 2026-05-30: trigger AI dup-alert message nếu chưa từng gửi (idempotent)
        void sendDuplicateAlertMessage(existing.id, contactId, user.orgId, contact, myNickId, (app as any).io);
        return reply.status(200).send({ conversationId: existing.id, created: false });
      }

      // 4. Create virtual conv mới
      const created = await prisma.conversation.create({
        data: {
          orgId: user.orgId,
          zaloAccountId: myNickId,
          contactId,
          threadType: 'user',
          externalThreadId,
          isVirtual: true,
          lastMessageAt: new Date(),
          tab: 'main',
        },
        select: { id: true },
      });

      // M55 2026-05-30: Sale vừa mở virtual chat → auto-attach collaborator.
      // Đảm bảo counter "Cùng chăm" tự tăng, KH hiện trong list của sale.
      await attachContactCollaboratorByUser({
        orgId: user.orgId,
        contactId,
        userId: user.id,
        source: 'virtual_chat_open',
      });

      // 5. M53.1 2026-05-30: Welcome AI message lần đầu — hardcode (KHÔNG gọi Gemini)
      // Anh chốt: khi sale tạo KH mới chưa có Zalo, AI Trợ Lý chào ngay + hướng dẫn
      // sale chat vào để lưu thông tin bổ sung. Không tốn token Gemini.
      const khName = contact.crmName || contact.fullName || 'KH';
      const khPhone = contact.phone || 'chưa có SĐT';
      const welcomeContent =
        `Chào anh/chị! Đây là kênh nhật ký chăm sóc cho KH **${khName}** (SĐT ${khPhone}) — KH này chưa có Zalo công khai.\n\n` +
        `Anh/chị có thể chat vào đây để ghi nhật ký chăm sóc + bổ sung thông tin KH. ` +
        `Mỗi tin anh/chị gõ, em sẽ tự động gợi ý câu hỏi khai thác và đề xuất cập nhật thông tin lên hệ thống.\n\n` +
        `Để bắt đầu, anh/chị thử gõ vài thông tin đã biết về KH ${khName} (vd: tuổi, nghề nghiệp, khu vực muốn mua, ngân sách...) để em hỗ trợ nhé!`;

      const welcomeLocalId = `local:${randomUUID()}`;
      const welcomeMessage = await prisma.message.create({
        data: {
          id: randomUUID(),
          conversationId: created.id,
          zaloMsgId: welcomeLocalId,
          zaloMsgIdNum: null,
          senderType: 'ai_assistant',
          senderUid: 'ai:virtual-chat',
          senderName: 'Trợ lý',
          content: welcomeContent,
          contentType: 'text',
          sentAt: new Date(),
          isLocal: true,
          sentVia: 'system',
        },
      });

      // Update conversation lastMessageAt + preview
      await prisma.conversation.update({
        where: { id: created.id },
        data: { lastMessageAt: new Date() },
      });

      // Emit socket cho realtime (nếu sale đang mở /chat)
      // PRIVACY 2026-06-11: qua emit-chat (redact + scope org). myNickId là nick nội
      // bộ của chính sale (owner=sale) nên chính chủ vẫn nhận thật; nếu nick để main,
      // người khác nhận bản mờ.
      const io = (app as any).io as Server | undefined;
      const myNickPriv = await prisma.zaloAccount.findUnique({
        where: { id: myNickId },
        select: { privacyMode: true, ownerUserId: true },
      });
      await emitChatMessage({
        io,
        orgId: user.orgId,
        accountId: myNickId,
        conversationId: created.id,
        message: { ...welcomeMessage, zaloMsgIdNum: null as string | null },
        privacyMode: myNickPriv?.privacyMode ?? 'sub',
        ownerUserId: myNickPriv?.ownerUserId ?? null,
        extra: { _virtual: true, _aiAssistant: true, _welcome: true },
      });

      // M55.3 2026-05-30: AI message #2 — Cảnh báo KH duplicate sau welcome 2.5s.
      // Detect duplicate: collaborator count > 1 HOẶC có note cũ. Fire-and-forget.
      void sendDuplicateAlertMessage(created.id, contactId, user.orgId, contact, myNickId, io);

      // 6. Audit log (fire-and-forget)
      logActivity({
        orgId: user.orgId,
        userId: user.id,
        category: 'system',
        action: 'virtual_conversation_created',
        entityType: 'contact',
        entityId: contactId,
        details: {
          conversationId: created.id,
          nickId: myNickId,
          contactHasZalo: contact.hasZalo,
          welcomeMessageId: welcomeMessage.id,
        },
      });

      return reply.status(201).send({ conversationId: created.id, created: true });
    } catch (err) {
      logger.error('[contacts] virtual-conversation error:', err);
      return reply.status(500).send({ error: 'Failed to create virtual conversation' });
    }
  });

  // ── PUT /api/v1/contacts/:id — update CRM fields ─────────────────────────
  app.put('/api/v1/contacts/:id', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const body = request.body as Record<string, any>;

      const existing = await prisma.contact.findFirst({
        where: { id, orgId: user.orgId },
        select: {
          id: true, status: true, statusId: true, fullName: true, phone: true, source: true,
          assignedUserId: true, crmName: true, email: true, gender: true,
          birthDate: true, leadScore: true, addressLine: true, occupation: true,
        },
      });
      if (!existing) return reply.status(404).send({ error: 'Contact not found' });

      // M55 2026-05-30: Gate edit theo ContactAccess (RBAC hole trước đây — ai
      // trong org cũng PUT được). Bây giờ chỉ owner/admin + primary/collaborator
      // mới sửa được. Sale khác → 403 "KH không thuộc danh sách chăm của bạn".
      try {
        await assertContactEditable({
          userId: user.id,
          orgId: user.orgId,
          legacyRole: user.role,
          contactId: id,
        });
      } catch (permErr: any) {
        const code = permErr?.statusCode ?? 403;
        return reply.status(code).send({
          error: permErr?.code || 'CONTACT_EDIT_FORBIDDEN',
          message: permErr?.message || 'Không có quyền sửa KH này',
        });
      }

      // ── Ngày 1 open issue: PUT contacts accept statusId ─────────────────────
      // body.statusId truyền string / null / undefined.
      //   undefined → KHÔNG đụng statusId (giữ nguyên DB).
      //   null      → clear statusId (đặt về null) — workflow "tháo trạng thái".
      //   string    → verify Status row exists trong cùng orgId trước khi update.
      let statusIdPatch: string | null | undefined;
      if (body.statusId !== undefined) {
        if (body.statusId === null) {
          statusIdPatch = null;
        } else if (typeof body.statusId === 'string' && body.statusId.trim()) {
          const trimmed = body.statusId.trim();
          const statusRow = await prisma.status.findFirst({
            where: { id: trimmed, orgId: user.orgId },
            select: { id: true },
          });
          if (!statusRow) {
            return reply.status(400).send({
              error: 'status_not_found',
              hint: 'statusId không thuộc org hoặc không tồn tại',
            });
          }
          statusIdPatch = trimmed;
        } else {
          return reply.status(400).send({ error: 'statusId_invalid' });
        }
      }

      // GUARD chống "blur ăn vào data" (anh báo 2026-06-15): từ chối ghi tên chứa ▒
      // (giá trị đã-blur bị lưu ngược). Bảo vệ tên thật KH khỏi bị BLUR_TOKEN đè.
      if (isBlurContaminated(body.fullName) || isBlurContaminated(body.crmName)) {
        return reply.status(400).send({
          error: 'blur_contaminated_name',
          hint: 'Tên chứa ký tự che (▒) — không thể lưu giá trị đã làm mờ vào dữ liệu gốc',
        });
      }

      const updateData: any = {
        fullName: body.fullName,
        crmName: body.crmName,
        phone: body.phone,
        email: body.email,
        avatarUrl: body.avatarUrl,
        source: body.source,
        sourceDate: body.sourceDate ? new Date(body.sourceDate) : undefined,
        status: body.status,
        nextAppointment: body.nextAppointment ? new Date(body.nextAppointment) : undefined,
        assignedUserId: body.assignedUserId,
        notes: body.notes,
        tags: body.tags,
        metadata: body.metadata,
      };
      // Hồ sơ KH tổng (CustomerProfileDialog 2026-06-03): cho sửa demographic +
      // multi-phone từ UI hồ sơ. Chỉ patch khi field xuất hiện trong body (undefined → giữ nguyên).
      // Sale chỉnh giới tính TAY → khoá để sync SDK (zinstant/cron) không đè ngược (#2 2026-06-18).
      // Bỏ trống = mở khoá lại (cho SDK tự điền).
      if (body.gender !== undefined) {
        updateData.gender = body.gender || null;
        updateData.genderLocked = !!body.gender;
      }
      if (body.occupation !== undefined) updateData.occupation = body.occupation || null;
      if (body.addressLine !== undefined) updateData.addressLine = body.addressLine || null;
      if (body.province !== undefined) updateData.province = body.province || null;
      if (body.district !== undefined) updateData.district = body.district || null;
      if (body.birthYear !== undefined) {
        const by = typeof body.birthYear === 'string' ? parseInt(body.birthYear, 10) : body.birthYear;
        updateData.birthYear = Number.isFinite(by) && by > 1900 && by < 2100 ? by : null;
      }
      if (body.phonesExtra !== undefined) {
        updateData.phonesExtra = Array.isArray(body.phonesExtra)
          ? body.phonesExtra.filter((p: any) => p && typeof p.phone === 'string' && p.phone.trim())
          : null;
      }
      if (statusIdPatch !== undefined) {
        updateData.statusId = statusIdPatch;
      }
      if (body.firstContactDate !== undefined) {
        updateData.firstContactDate = body.firstContactDate ? new Date(body.firstContactDate) : null;
      }

      const updated = await prisma.contact.update({
        where: { id },
        data: updateData,
        include: {
          assignedUser: { select: { id: true, fullName: true, email: true } },
          appointments: { orderBy: { appointmentDate: 'desc' }, take: 10 },
          _count: { select: { conversations: true } },
        },
      });

      if (existing.status !== updated.status) {
        const org = await prisma.organization.findUnique({
          where: { id: user.orgId },
          select: { id: true, name: true },
        });
        void runAutomationRules({
          trigger: 'status_changed',
          orgId: user.orgId,
          org,
          contact: {
            id: updated.id,
            fullName: updated.fullName,
            phone: updated.phone,
            status: updated.status,
            source: updated.source,
            assignedUserId: updated.assignedUserId,
          },
        });
      }

      // Ngày 1 fix: trigger automation rule cho contact_status_changed khi statusId (dynamic) đổi.
      // Legacy `status` enum đã fire 'status_changed' ở trên — đây là trigger MỚI cho Status table.
      if (existing.statusId !== updated.statusId) {
        const org = await prisma.organization.findUnique({
          where: { id: user.orgId },
          select: { id: true, name: true },
        });
        void runAutomationRules({
          trigger: 'contact_status_changed',
          orgId: user.orgId,
          org,
          contact: {
            id: updated.id,
            fullName: updated.fullName,
            phone: updated.phone,
            status: updated.status,
            source: updated.source,
            assignedUserId: updated.assignedUserId,
            // Truyền statusId mới + cũ để rule filter
            statusId: updated.statusId,
            previousStatusId: existing.statusId,
          } as any,
        });

        // 2026-06-06 (Anh chốt) — emit 'friend:updated' (kênh có sẵn) để sync realtime
        // giai đoạn KH cross-device: cột 3 header / cột 4 / friend row / trang /friends.
        // FE use-friend-socket mutate cache theo patch.statusId. Emit cho MỌI friend của contact.
        try {
          const io = (app as any).io as Server | undefined;
          if (io) {
            const friends = await prisma.friend.findMany({
              where: { contactId: updated.id },
              select: { id: true, zaloAccountId: true, zaloUidInNick: true },
            });
            for (const f of friends) {
              io.to(`org:${user.orgId}`).emit('friend:updated', {
                friendId: f.id,
                contactId: updated.id,
                zaloAccountId: f.zaloAccountId,
                zaloUidInNick: f.zaloUidInNick,
                patch: { statusId: updated.statusId },
              });
            }
          }
        } catch (err) {
          logger.warn('[contacts] emit friend:updated (statusId) failed: %s', (err as Error).message);
        }
      }

      // ── ACTIVITY LOG — diff với existing để log đúng action types ─────────
      // Tách action-specific logs (status, score) vs bulk customer_update.
      // Status change ưu tiên (workflow critical), score change track delta.
      if (existing.status !== updated.status) {
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'status_change',
          entityType: 'contact',
          entityId: updated.id,
          details: { old: existing.status, new: updated.status },
        });
      }
      // Ngày 1 fix: log status_id diff song song với legacy status enum.
      // Khi sale đổi trạng thái dynamic (Status table) → activity feed phải show.
      // 2026-06-06 (Anh): lookup TÊN status để timeline hiện "Tiếp Cận → Hẹn gặp"
      // (giống tag Zalo old→new). ActivityItem đọc details.old/.new → lưu tên vào đó.
      if (existing.statusId !== updated.statusId) {
        const statusIds = [existing.statusId, updated.statusId].filter(
          (id): id is string => !!id,
        );
        const statusRows = statusIds.length
          ? await prisma.status.findMany({
              where: { id: { in: statusIds }, orgId: user.orgId },
              select: { id: true, name: true },
            })
          : [];
        const nameById = new Map(statusRows.map((s) => [s.id, s.name]));
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'status_change',
          entityType: 'contact',
          entityId: updated.id,
          details: {
            old: existing.statusId ? nameById.get(existing.statusId) ?? null : null,
            new: updated.statusId ? nameById.get(updated.statusId) ?? null : null,
            oldStatusId: existing.statusId,
            newStatusId: updated.statusId,
          },
        });
      }
      if (existing.leadScore !== updated.leadScore) {
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'score_change',
          entityType: 'contact',
          entityId: updated.id,
          details: { old: existing.leadScore, new: updated.leadScore, delta: updated.leadScore - existing.leadScore },
        });
      }
      // Bulk customer_info changes (fullName/phone/email/gender/birthDate/...) → 1 log
      const infoDiff = computeDiff(
        existing as Record<string, unknown>,
        updated as Record<string, unknown>,
        ['fullName', 'crmName', 'phone', 'email', 'gender', 'birthDate', 'addressLine', 'occupation', 'assignedUserId'],
      );
      if (Object.keys(infoDiff).length > 0) {
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'customer_update',
          entityType: 'contact',
          entityId: updated.id,
          details: { changes: infoDiff },
        });
        // Outbound webhook cho external systems (vd GetFly sync) — fire-and-forget
        void emitWebhook(user.orgId, 'contact.updated', {
          contactId: updated.id,
          changes: infoDiff,
          contact: {
            id: updated.id,
            fullName: updated.fullName,
            crmName: updated.crmName,
            phone: updated.phone,
            email: updated.email,
            source: updated.source,
            status: updated.status,
            gender: updated.gender,
            leadScore: updated.leadScore,
          },
        });

        // M55 2026-05-30: Emit socket cho collaborator để FE toast "Sale X
        // vừa sửa SDT KH Y lúc HH:mm" — đồng bộ realtime giữa các sale cùng chăm.
        const io = (app as any).io as Server | undefined;
        if (io) {
          // Lấy tên sale + list collaborator userIds
          const [actor, accesses] = await Promise.all([
            prisma.user.findUnique({
              where: { id: user.id },
              select: { fullName: true, email: true },
            }),
            prisma.contactAccess.findMany({
              where: { contactId: updated.id, orgId: user.orgId },
              select: { userId: true },
            }),
          ]);
          io.emit('contact:updated', {
            contactId: updated.id,
            contactName: updated.crmName || updated.fullName,
            changedBy: {
              userId: user.id,
              fullName: actor?.fullName || actor?.email || 'Sale',
            },
            changedFields: Object.keys(infoDiff),
            changes: infoDiff,
            notifyUserIds: accesses.map((a) => a.userId).filter((uid) => uid !== user.id),
            at: new Date().toISOString(),
          });
        }
      }

      return updated;
    } catch (err) {
      logger.error('[contacts] Update error:', err);
      return reply.status(500).send({ error: 'Failed to update contact' });
    }
  });

  // ── PUT /api/v1/contacts/:id/tags — update tags only ─────────────────────
  app.put('/api/v1/contacts/:id/tags', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };
      const { tags } = request.body as { tags: string[] };

      if (!Array.isArray(tags)) return reply.status(400).send({ error: 'tags must be an array' });

      // Defensive: strip Zalo-mirror tags (🔵 X) trước khi ghi Contact.tags.
      // Zalo-mirror là per-nick, sống ở Friend.crmTagsPerNick — KHÔNG bao giờ
      // được phép viết vào Contact.tags (cross-nick) qua endpoint này.
      const filteredTags = tags.filter(t => typeof t === 'string' && !t.startsWith('🔵 '));

      const existing = await prisma.contact.findFirst({ where: { id, orgId: user.orgId }, select: { id: true, tags: true } });
      if (!existing) return reply.status(404).send({ error: 'Contact not found' });

      // M55 2026-05-30: Gate edit theo ContactAccess (cùng pattern PUT /contacts/:id)
      try {
        await assertContactEditable({
          userId: user.id,
          orgId: user.orgId,
          legacyRole: user.role,
          contactId: id,
        });
      } catch (permErr: any) {
        const code = permErr?.statusCode ?? 403;
        return reply.status(code).send({
          error: permErr?.code || 'CONTACT_EDIT_FORBIDDEN',
          message: permErr?.message || 'Không có quyền sửa tags KH này',
        });
      }

      const oldTags = Array.isArray(existing.tags) ? (existing.tags as string[]) : [];

      // Wave 3 M57 /plan-eng-review: route qua tag-service để dual-write junction + legacy.
      // Diff old vs new → call addCrmTag/removeCrmTag để mỗi op atomic transaction.
      const { addCrmTag, removeCrmTag } = await import('../tags/tag-service.js');
      const added = filteredTags.filter((t) => !oldTags.includes(t));
      const removed = oldTags.filter((t) => !filteredTags.includes(t));

      for (const tagName of added) {
        try {
          const res = await addCrmTag({
            contactId: id,
            tagName,
            source: 'manual_crm',
            addedBy: user.id,
            autoCreate: true,
          });
          // CareSession 2026-06-07: gắn CRM tag → đóng phiên nếu ∈ closeConditions.
          if (res?.tag?.id) {
            const { onTagAdded } = await import('../../shared/ee-registry/automation.js');
            await onTagAdded({ orgId: user.orgId, contactId: id, tagKind: 'crmTag', tagId: res.tag.id });
          }
        } catch (err) {
          logger.warn('[PUT /contacts/:id/tags] addCrmTag fail %s: %s', tagName, (err as Error).message);
        }
      }
      for (const tagName of removed) {
        try {
          // Lookup Tag.id qua slug
          const { slugifyTag } = await import('../../shared/tag-slug.js');
          const slug = slugifyTag(tagName);
          const tag = await prisma.tag.findFirst({
            where: { orgId: user.orgId, scope: 'crm', slug, zaloAccountId: null },
          });
          if (tag) {
            await removeCrmTag({ contactId: id, tagId: tag.id, removedBy: user.id });
          }
        } catch (err) {
          logger.warn('[PUT /contacts/:id/tags] removeCrmTag fail %s: %s', tagName, (err as Error).message);
        }
      }

      // dual-write đã ghi Contact.tags qua service, đọc lại để return latest
      const updated = await prisma.contact.findUnique({ where: { id } });
      if (!updated) return reply.status(404).send({ error: 'Contact not found after update' });

      // ── ACTIVITY LOG — diff tags added/removed (so với filteredTags vì đó là DB state mới)
      // (added/removed đã compute ở trên cho dual-write)
      for (const t of added) {
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'tag_add_crm',
          entityType: 'contact',
          entityId: updated.id,
          details: { tag: t, level: 'contact' },
        });
      }
      for (const t of removed) {
        logActivity({
          orgId: user.orgId,
          userId: user.id,
          action: 'tag_remove_crm',
          entityType: 'contact',
          entityId: updated.id,
          details: { tag: t, level: 'contact' },
        });
      }

      // ── Phase 6 polish P2 quick win — VIP tag → +intent signal ───────────
      if (added.length > 0) {
        const { onCrmTagsAdded } = await import('../scoring/scoring-hooks.js');
        onCrmTagsAdded(user.orgId, updated.id, added);
      }

      return updated;
    } catch (err) {
      logger.error('[contacts] Update tags error:', err);
      return reply.status(500).send({ error: 'Failed to update tags' });
    }
  });

  // ── DELETE /api/v1/contacts/:id ───────────────────────────────────────────
  // RBAC Phase Phân Quyền 2026-05-21: require contact.delete grant
  app.delete('/api/v1/contacts/:id', {
    preHandler: async (request, reply) => {
      const { requireGrant } = await import('../rbac/rbac-middleware.js');
      return requireGrant('contact', 'delete')(request, reply);
    },
    config: { contentClass: 'mixed', rbacResource: 'contact', rbacAction: 'delete' },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const user = request.user!;
      const { id } = request.params as { id: string };

      const existing = await prisma.contact.findFirst({ where: { id, orgId: user.orgId }, select: { id: true } });
      if (!existing) return reply.status(404).send({ error: 'Contact not found' });

      await prisma.contact.delete({ where: { id } });
      return { success: true };
    } catch (err) {
      logger.error('[contacts] Delete error:', err);
      return reply.status(500).send({ error: 'Failed to delete contact' });
    }
  });


  registerContactRelationsRoutes(app);
}


// M55.3 2026-05-30 — AI dup-alert message #2 cho virtual chat.
// Trigger sau welcome ~2.5s khi KH đã có sale chăm (collaborator >= 2) hoặc có note cũ.
// Idempotent: chỉ gửi 1 lần / conv (guard bằng count AI message senderUid='ai:virtual-chat').
// Hardcode content tiếng Việt, KHÔNG gọi Gemini (tiết kiệm token).
async function sendDuplicateAlertMessage(
  conversationId: string,
  contactId: string,
  orgId: string,
  contact: { fullName: string | null; crmName: string | null; phone: string | null; assignedUserId: string | null },
  myNickId: string,
  io: Server | undefined,
): Promise<void> {
  try {
    // Detect duplicate
    const [collabCount, lastNote, primarySale] = await Promise.all([
      prisma.contactAccess.count({
        where: { contactId, role: { in: ['primary', 'collaborator'] } },
      }),
      prisma.note.findFirst({
        where: { orgId, contactId },
        orderBy: { createdAt: 'desc' },
        select: {
          body: true,
          createdAt: true,
          author: { select: { fullName: true, email: true } },
        },
      }),
      contact.assignedUserId
        ? prisma.user.findUnique({
            where: { id: contact.assignedUserId },
            select: { fullName: true, email: true },
          })
        : Promise.resolve(null),
    ]);

    const isDuplicate = collabCount > 1 || !!lastNote;
    if (!isDuplicate) return;

    // Guard idempotent: chỉ gửi 1 dup-alert / conv
    const alertCount = await prisma.message.count({
      where: {
        conversationId,
        senderUid: 'ai:virtual-chat',
        // Hash key: dup-alert có prefix "📌 **Lưu ý:**" trong content
        content: { startsWith: '📌 **Lưu ý:**' },
      },
    });
    if (alertCount > 0) return;

    const khName = contact.crmName || contact.fullName || 'KH';
    const saleName = primarySale?.fullName || primarySale?.email || 'sale khác';
    const noteSnippet = lastNote
      ? `📝 Note gần nhất từ **${lastNote.author?.fullName || lastNote.author?.email || '—'}** (${new Date(lastNote.createdAt).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })}):\n> "${(lastNote.body || '').slice(0, 120)}${(lastNote.body || '').length > 120 ? '…' : ''}"`
      : 'Chưa có note nào.';

    const dupContent =
      `📌 **Lưu ý:** KH **${khName}** đã có trong hệ thống — sale **${saleName}** đang phụ trách chính.\n\n` +
      `Tổng ${collabCount} sale đang/đã chăm KH này.\n\n` +
      `${noteSnippet}\n\n` +
      `Anh/chị check kỹ trước khi tư vấn để tránh trùng/đụng nhau nhé!`;

    // Delay 2.5s rồi insert + emit
    setTimeout(async () => {
      try {
        const dupMsg = await prisma.message.create({
          data: {
            id: randomUUID(),
            conversationId,
            zaloMsgId: `local:${randomUUID()}`,
            zaloMsgIdNum: null,
            senderType: 'ai_assistant',
            senderUid: 'ai:virtual-chat',
            senderName: 'Trợ lý',
            content: dupContent,
            contentType: 'text',
            sentAt: new Date(),
            isLocal: true,
            sentVia: 'system',
          },
        });
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: new Date() },
        });
        // PRIVACY 2026-06-11: qua emit-chat (redact + scope org).
        const nickPriv = await prisma.zaloAccount.findUnique({
          where: { id: myNickId },
          select: { privacyMode: true, ownerUserId: true },
        });
        await emitChatMessage({
          io,
          orgId,
          accountId: myNickId,
          conversationId,
          message: { ...dupMsg, zaloMsgIdNum: null as string | null },
          privacyMode: nickPriv?.privacyMode ?? 'sub',
          ownerUserId: nickPriv?.ownerUserId ?? null,
          extra: { _virtual: true, _aiAssistant: true, _dupAlert: true },
        });
      } catch (err) {
        logger.warn(`[virtual-conv] dup-alert send failed: ${String(err)}`);
      }
    }, 2500);
  } catch (err) {
    logger.warn(`[virtual-conv] dup-alert detect failed: ${String(err)}`);
  }
}
