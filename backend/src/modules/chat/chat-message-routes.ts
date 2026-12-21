// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyen Tien Loc
/**
 * chat-message-routes.ts — Message list, send, send-block, upload-image,
 * mark-read, handoff, tab/soft-delete/restore routes.
 *
 * Extracted from chat-routes.ts to keep both files under 1,500 lines.
 * Registered inside chatRoutes(app) so authMiddleware preHandler applies.
 */
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma, tenantTransaction } from '../../shared/database/prisma-client.js';
import { requireZaloAccess } from '../zalo/zalo-access-middleware.js';
import { zaloPool } from '../zalo/zalo-pool.js';
import { zaloRateLimiter } from '../zalo/zalo-rate-limiter.js';
import { logger } from '../../shared/utils/logger.js';
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { emitChatMessage } from '../../shared/realtime/emit-chat.js';
import { applyContactAggregateFromMessage, applyFriendAggregate } from '../contacts/contact-aggregate.js';
import { normalizePhone } from '../../shared/utils/phone.js';
import { triggerVirtualChatAiReply } from '../ai/ai-virtual-chat-service.js';
import { attachContactCollaboratorByUser } from '../contacts/contact-scope.js';
import { getUserFullName } from './chat-helpers.js';
import { zaloOps } from '../../shared/zalo-operations.js';
import { sendNativeVideo } from '../../shared/video-processor.js';
import { downloadMediaToTemp, extractZaloMsgId } from './chat-media-helpers.js';
import { resolveBlockContent, renderTemplate, renderTemplateDetailed, shiftStylesForRender, blockVisibilityWhere } from '../../shared/ee-registry/automation.js';
import { buildSendFileName } from '../media/media-routes.js';
import { bumpUsage } from '../media/media-service.js';
import { getOwnerScope } from '../rbac/owner-scope.js';
import { recordHumanTakeover } from '../auto-reply/auto-reply-engine.js';

type QueryParams = Record<string, string>;
// 2026-06-13: media gửi từ Block thường chỉ có url+mediaAssetId, THIẾU tên/mime/size. Truy Kho
// qua mediaAssetId lấy đủ → Zalo + CRM hiện đúng. Trả {} nếu không có id/không tìm thấy.
// (CRM message-bubble.vue getFileInfo CẦN đủ name+href+size(number)+mime!=rỗng+!image → mới
//  hiện file-card; thiếu mime rỗng → rơi về text '🔗 url'. Vậy mime/size phải có thật.)
async function resolveMediaMeta(
  mediaAssetId: string | undefined,
  fallback: { filename?: string; mimeType?: string; sizeBytes?: number },
): Promise<{ name: string; mime: string; size: number }> {
  let name = (fallback.filename ?? '').trim();
  let mime = (fallback.mimeType ?? '').trim();
  let size = fallback.sizeBytes ?? 0;
  if ((!name || !mime || !size) && mediaAssetId) {
    try {
      const a = await prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        select: { originalFilename: true, name: true, blobs: { where: { variantType: 'original' }, take: 1, select: { mimeType: true, sizeBytes: true } } },
      });
      if (a) {
        if (!name) name = (a.originalFilename || a.name || '').trim();
        if (!mime) mime = (a.blobs[0]?.mimeType || '').trim();
        if (!size) size = a.blobs[0]?.sizeBytes ?? 0;
      }
    } catch { /* giữ fallback */ }
  }
  return { name, mime, size };
}

function mapReplyMsgType(contentType: string): string {
  if (contentType === 'text') return 'webchat';
  if (contentType === 'image') return 'photo';
  if (contentType === 'file') return 'file';
  if (contentType === 'video') return 'video';
  if (contentType === 'voice') return 'voice';
  if (contentType === 'sticker') return 'sticker';
  if (contentType === 'gif') return 'gif';
  if (contentType === 'link') return 'link';
  if (contentType === 'location') return 'location';
  if (contentType === 'contact_card') return 'card';
  if (contentType === 'bank_transfer') return 'bank';
  if (contentType === 'call') return 'call';
  if (contentType === 'qr_code') return 'qr';
  if (contentType === 'reminder') return 'remind';
  if (contentType === 'poll') return 'poll';
  if (contentType === 'note') return 'note';
  if (contentType === 'forwarded') return 'forward';
  return contentType;
}

function buildReplyQuote(message: {
  zaloMsgId: string | null;
  senderUid: string | null;
  content: string | null;
  contentType: string;
  sentAt: Date;
}) {
  if (!message.zaloMsgId || !message.senderUid) return null;
  let quoteContent = message.content ?? '';
  if (['image', 'video', 'file'].includes(message.contentType) && quoteContent.startsWith('{')) {
    try {
      const p = JSON.parse(quoteContent);
      if (message.contentType === 'image') quoteContent = '[Hình ảnh]';
      else if (message.contentType === 'video') quoteContent = '[Video]';
      else quoteContent = `[Tệp] ${p.name || ''}`.trim();
    } catch {
      quoteContent = `[${message.contentType}]`;
    }
  }
  return {
    content: quoteContent,
    msgType: mapReplyMsgType(message.contentType),
    propertyExt: {},
    uidFrom: message.senderUid,
    msgId: message.zaloMsgId,
    cliMsgId: message.zaloMsgId,
    ts: String(message.sentAt.getTime()),
    ttl: 0,
  };
}

export function registerChatMessageRoutes(app: FastifyInstance): void {
  // ── List messages for a conversation (paginated, newest first) ──────────
  app.get('/api/v1/conversations/:id/messages', {
    preHandler: requireZaloAccess('read'),
    // Privacy phase integration: main-nick conv content sẽ bị redact ▒▒▒▒ ở middleware Privacy
    config: { contentClass: 'content' as const, rbacResource: 'conversation' as const, rbacAction: 'access' as const },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const { page = '1', limit = '50' } = request.query as QueryParams;

    const conversation = await prisma.conversation.findFirst({
      where: { id, orgId: user.orgId },
      select: {
        id: true,
        // 2026-06-20: displayName+avatar của NICK để hiển thị reaction do sale thả qua CRM
        // theo DANH TÍNH NICK ZALO (anh chốt: không hiện email tài khoản sale CRM).
        zaloAccount: { select: { privacyMode: true, ownerUserId: true, displayName: true, avatarUrl: true } },
      },
    });
    if (!conversation) return reply.status(404).send({ error: 'Conversation not found' });

    // Phase Riêng Tư 2026-05-22: redact content nếu conv main-nick + viewer không own + chưa unlock
    const { buildPrivacyContext, redactMessage } = await import('../privacy/redact.js');
    const privacyCtx = await buildPrivacyContext(request);

    const [messages, total] = await Promise.all([
      prisma.message.findMany({
        where: { conversationId: id },
        // Primary sort by Zalo Snowflake (zaloMsgIdNum) — match Zalo Web order.
        // sentAt fallback chỉ kick in cho row chưa có zaloMsgIdNum (CRM in-flight).
        orderBy: [{ zaloMsgIdNum: { sort: 'desc', nulls: 'last' } }, { sentAt: 'desc' }],
        skip: (parseInt(page) - 1) * parseInt(limit),
        take: parseInt(limit),
        select: {
          id: true,
          zaloMsgId: true,
          zaloMsgIdNum: true, // FE primary sort key (string format vì BigInt → JSON via serializer)
          senderUid: true,
          senderName: true,
          content: true,
          contentType: true,
          senderType: true,
          sentAt: true,
          isDeleted: true,
          // Edit audit (2026-05-21) — FE render badge "(đã sửa)" + tooltip nội dung gốc
          originalContent: true,
          editedAt: true,
          // Read receipts (Wave 1+2 2026-05-21) — FE render tick xám / tick xanh
          deliveredAt: true,
          seenAt: true,
          quote: true,
          attachments: true,
          albumKey: true,
          albumIndex: true,
          albumTotal: true,
          reactions: { select: { emoji: true, reactorId: true, reactorName: true, reactorSource: true } },
          // M55 2026-05-30 — sender attribution cho multi-sale cùng chăm.
          // Tin self (sale gửi qua CRM) lưu repliedByUserId — FE render mini avatar
          // tên sale phía trên bubble khi sale khác (không phải mình) gửi.
          repliedByUserId: true,
          repliedBy: { select: { id: true, fullName: true, email: true } },
          // M55: isLocal/metadata cho virtual chat (đã có sẵn nhưng chưa expose)
          isLocal: true,
          metadata: true,
          // M11 Source Badge (Anh chốt 2026-06-02) — fix 2026-06-03:
          // FE MessageSourceBadge.vue cần sentVia để phân loại 5 variant
          // (user/user_native/automation/ai_assistant/system). Thiếu field
          // này → fallback senderName='Staff' khiến badge hiện sai.
          sentVia: true,
          // Anh chốt 2026-06-03 — mentions persist từ Zalo SDK:
          // FE dùng pos+len bôi đúng 100%, không cần đoán regex.
          mentions: true,
        },
      }),
      prisma.message.count({ where: { conversationId: id } }),
    ]);

    const ordered = messages.reverse();

    // ── INBOUND sender name resolver (Anh chốt 2026-06-03) ─────────────────
    // 3 case Anh chốt:
    //   A. Nick lẻ ngoài hệ thống:
    //      - Có Contact.crmName → hiện "Chị Lan · Lan Nguyen" (crmName + zalo)
    //      - Không có crmName → hiện tên Zalo thật
    //   B. Nick có owner trong org (sale khác): hiện "Tuan HS · Sale: Anh Tuấn"
    //   C. senderUid null → senderResolved=null, FE skip render
    // 3 batch query song song (0 N+1). Tên ưu tiên: crmName → aliasInNick → senderName.
    const inboundUids = Array.from(
      new Set(
        ordered
          .filter((m) => m.senderType === 'contact' && m.senderUid)
          .map((m) => m.senderUid as string),
      ),
    );
    let resolverMaps: {
      internalNicks: Map<string, { displayName: string | null; ownerId: string | null; ownerFullName: string | null; avatarUrl: string | null }>;
      contacts: Map<string, { id: string; crmName: string | null; fullName: string | null; avatarUrl: string | null }>;
      friends: Map<string, { aliasInNick: string | null; zaloDisplayName: string | null; zaloAvatarUrl: string | null }>;
    } = { internalNicks: new Map(), contacts: new Map(), friends: new Map() };

    if (inboundUids.length > 0) {
      const [internalNickRows, contactRows, friendRows] = await Promise.all([
        prisma.zaloAccount.findMany({
          where: { orgId: user.orgId, zaloUid: { in: inboundUids } },
          select: {
            zaloUid: true,
            displayName: true,
            ownerUserId: true,
            avatarUrl: true,
            owner: { select: { id: true, fullName: true } },
          },
        }),
        prisma.contact.findMany({
          where: { orgId: user.orgId, zaloUid: { in: inboundUids } },
          select: { id: true, zaloUid: true, crmName: true, fullName: true, avatarUrl: true },
        }),
        prisma.friend.findMany({
          where: {
            orgId: user.orgId,
            zaloUidInNick: { in: inboundUids },
          },
          select: { zaloUidInNick: true, aliasInNick: true, zaloDisplayName: true, zaloAvatarUrl: true },
        }),
      ]);
      for (const r of internalNickRows) {
        if (r.zaloUid) {
          resolverMaps.internalNicks.set(r.zaloUid, {
            displayName: r.displayName,
            ownerId: r.owner?.id ?? r.ownerUserId,
            ownerFullName: r.owner?.fullName ?? null,
            avatarUrl: r.avatarUrl ?? null,
          });
        }
      }
      for (const r of contactRows) {
        if (r.zaloUid) {
          resolverMaps.contacts.set(r.zaloUid, {
            id: r.id,
            crmName: r.crmName,
            fullName: r.fullName,
            avatarUrl: r.avatarUrl ?? null,
          });
        }
      }
      for (const r of friendRows) {
        resolverMaps.friends.set(r.zaloUidInNick, {
          aliasInNick: r.aliasInNick,
          zaloDisplayName: r.zaloDisplayName,
          zaloAvatarUrl: r.zaloAvatarUrl ?? null,
        });
      }
    }

    function resolveSender(msg: typeof ordered[number]) {
      if (msg.senderType !== 'contact' || !msg.senderUid) return null;
      const internal = resolverMaps.internalNicks.get(msg.senderUid);
      const contact = resolverMaps.contacts.get(msg.senderUid);
      const friend = resolverMaps.friends.get(msg.senderUid);
      const crmName = contact?.crmName ?? friend?.aliasInNick ?? null;
      const zaloName = msg.senderName ?? friend?.zaloDisplayName ?? contact?.fullName ?? null;
      const displayName = crmName ?? zaloName ?? 'Người lạ';
      // Avatar người gửi (group member): Contact > Friend(zalo) > nick nội bộ. null → FE initials.
      const senderAvatarUrl = contact?.avatarUrl ?? friend?.zaloAvatarUrl ?? internal?.avatarUrl ?? null;
      return {
        senderDisplayName: displayName,
        senderAvatarUrl,
        senderCrmName: crmName,
        senderZaloName: zaloName,
        senderIsInternalNick: !!internal,
        senderInternalNickLabel: internal?.displayName ?? null,
        senderInternalNickOwner: internal?.ownerFullName ?? null,
        senderInternalNickOwnerId: internal?.ownerId ?? null,
        senderCase: internal ? 'B' : 'A',
      };
    }

    // 2026-06-20 (anh báo popup cảm xúc chỉ hiện "Người dùng"/email): resolve người thả → tên+avatar.
    //  - reactor 'zalo' → Friend.zaloUidInNick (của nick) → aliasInNick/zaloDisplayName + zaloAvatarUrl
    //    (Zalo event NHÓM không kèm tên → reactor_name rỗng → bắt buộc tra).
    //  - reactor 'crm'  → DANH TÍNH NICK ZALO của hội thoại (anh chốt: KHÔNG hiện email sale CRM —
    //    cảm xúc sale thả qua CRM gửi đi DƯỚI nick này, khách thấy nick thả).
    // Batch Friend 0 N+1, chỉ chạy khi có reaction zalo.
    const nickName = conversation.zaloAccount?.displayName || null;
    const nickAvatar = conversation.zaloAccount?.avatarUrl || null;
    const reactorZaloUids = new Set<string>();
    for (const m of ordered) {
      for (const rx of ((m as { reactions?: Array<{ reactorId: string; reactorSource: string | null }> }).reactions || [])) {
        if (rx.reactorId && rx.reactorSource !== 'crm') reactorZaloUids.add(rx.reactorId);
      }
    }
    const reactorMap = new Map<string, { name: string | null; avatar: string | null }>();
    if (reactorZaloUids.size > 0) {
      const frx = await prisma.friend.findMany({
        where: { orgId: user.orgId, zaloUidInNick: { in: [...reactorZaloUids] } },
        select: { zaloUidInNick: true, aliasInNick: true, zaloDisplayName: true, zaloAvatarUrl: true },
      });
      for (const f of frx) {
        if (!reactorMap.has(f.zaloUidInNick)) {
          reactorMap.set(f.zaloUidInNick, { name: f.aliasInNick || f.zaloDisplayName || null, avatar: f.zaloAvatarUrl || null });
        }
      }
    }

    const redacted = ordered.map((m) => {
      const r = redactMessage(m as any, conversation as any, privacyCtx);
      // PRIVACY 2026-06-11 (audit H1): senderResolved (tên/crmName/alias KH) gán SAU
      // redactMessage → KHÔNG gán cho tin đã redact, nếu không cấp trên vẫn đọc được
      // DANH SÁCH tên KH riêng tư dù nội dung đã mờ.
      const isRedacted = (r as any).redacted === true;
      // Enrich reaction reactor: tên + avatar resolved (tin redact → ẩn danh tính, giữ emoji/count).
      const rawReactions = ((r as { reactions?: Array<{ emoji: string; reactorId: string; reactorName: string | null; reactorSource: string | null }> }).reactions) || [];
      const enrichedReactions = rawReactions.map((rx) => {
        if (isRedacted) return { ...rx, reactorName: null, reactorAvatar: null };
        if (rx.reactorSource === 'crm') {
          // Sale thả qua CRM → hiện DANH TÍNH NICK ZALO (không phải email tài khoản sale).
          return { ...rx, reactorName: nickName || rx.reactorName || null, reactorAvatar: nickAvatar };
        }
        const hit = reactorMap.get(rx.reactorId);
        return { ...rx, reactorName: rx.reactorName || hit?.name || null, reactorAvatar: hit?.avatar || null };
      });
      // BigInt zaloMsgIdNum → string cho JSON serialize
      return {
        ...r,
        reactions: enrichedReactions,
        zaloMsgIdNum: (r as any).zaloMsgIdNum?.toString() ?? null,
        senderResolved: isRedacted ? null : resolveSender(m),
      };
    });
    return { messages: redacted, total, page: parseInt(page), limit: parseInt(limit) };
  });

  // ── Send message ─────────────────────────────────────────────────────────
  app.post('/api/v1/conversations/:id/messages', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    // 2026-05-21: thêm `styles` cho Zalo RTF (bold/italic/underline/strikethrough).
    // Format: [{st: 'b'|'i'|'u'|'s', start: number, len: number}, ...]
    // FE extract từ Tiptap editor JSON, BE pass thẳng vào api.sendMessage.
    const { content, replyMessageId, styles, mentions, echoId: echoIdRaw, clientMessageId } = request.body as {
      content: string;
      replyMessageId?: string;
      styles?: Array<{ st: string; start: number; len: number }>;
      mentions?: Array<{ uid: string; pos: number; len: number }>;
      echoId?: string;
      clientMessageId?: string;
    };

    if (!content?.trim()) return reply.status(400).send({ error: 'Content required' });

    // 2026-06-15 IDEMPOTENCY: app outbox offline retry → khách nhận tin trùng.
    // echoId (uuid app tự sinh) dedup TRƯỚC khi gửi Zalo. Field chính `echoId`,
    // fallback `clientMessageId` cho app cũ. Null khi không gửi → backward compat.
    const echoId = (typeof echoIdRaw === 'string' && echoIdRaw.trim())
      ? echoIdRaw.trim()
      : (typeof clientMessageId === 'string' && clientMessageId.trim() ? clientMessageId.trim() : null);

    const conversation = await prisma.conversation.findFirst({
      where: { id, orgId: user.orgId },
      include: { zaloAccount: true },
    });
    if (!conversation) return reply.status(404).send({ error: 'Conversation not found' });

    // T7 (YC2 2026-06-20): CHẶN GỬI qua nick ĐÃ XÓA (archivedAt) — kể cả hội thoại ảo. Đặt
    // TRƯỚC isVirtual + TRƯỚC mọi nhánh tạo Message. Sau T5/T6 hội thoại nick xóa hiện lại
    // (đọc-only) → guard này chặn sale gửi nhầm. Nick chưa-kết-nối (status) để nhánh gửi thật lo.
    if (conversation.zaloAccount.archivedAt) {
      return reply.status(409).send({
        error: 'Nick này đã bị xóa — chỉ xem lại lịch sử, không gửi được. Kết nối lại nick để tiếp tục.',
        code: 'NICK_ARCHIVED',
      });
    }

    // Fix 2026-06-03 (optimistic badge): lookup User.fullName cho metadata.sender
    // → socket emit ngay sau khi insert message có đủ tên sale → FE hiện badge
    // "Sale CRM · {tên}" đúng ngay, KHÔNG đợi reload page. Cache 5 phút.
    const userFullName = await getUserFullName(user.id);

    // ── M53 2026-05-30: Virtual conversation gate ──────────────────────────
    // KH no-Zalo có conversation ảo trong /chat. Tin nhắn lưu thẳng DB, KHÔNG qua Zalo SDK.
    // Skip rate-limit + privacy check + SDK send. Anh chốt Approach A — sale dùng làm nhật ký.
    if (conversation.isVirtual) {
      try {
        const localMsgId = `local:${randomUUID()}`;
        const message = await prisma.message.create({
          data: {
            id: randomUUID(),
            conversationId: id,
            zaloMsgId: localMsgId, // synthetic — né NULL collision trên @@unique([conversationId, zaloMsgId])
            zaloMsgIdNum: null,
            senderType: 'self',
            senderUid: conversation.zaloAccount.zaloUid || '',
            senderName: 'Staff',
            content,
            contentType: 'text',
            sentAt: new Date(),
            repliedByUserId: user.id,
            isLocal: true,
            sentVia: 'user',
            // Fix 2026-06-03 (Anh báo): optimistic badge "Sale CRM · Staff"
            metadata: {
              sender: { kind: 'user_crm', name: await getUserFullName(user.id) },
            },
          },
          include: { repliedBy: { select: { id: true, fullName: true, email: true } } },
        });

        await prisma.conversation.update({
          where: { id },
          data: { lastMessageAt: new Date(), isReplied: true, unreadCount: 0 },
        });

        const safeMessage = { ...message, zaloMsgIdNum: null as string | null };
        const io = (app as any).io as Server;
        // PRIVACY 2026-06-11: qua emit-chat (redact + scope org). Virtual conv vẫn
        // theo privacy của nick để nhất quán (kèm cờ _virtual).
        await emitChatMessage({
          io,
          orgId: user.orgId,
          accountId: conversation.zaloAccountId,
          conversationId: id,
          message: safeMessage,
          privacyMode: conversation.zaloAccount.privacyMode,
          ownerUserId: conversation.zaloAccount.ownerUserId,
          extra: { _virtual: true },
        });

        // M53 AI Trợ Lý — fire-and-forget, KHÔNG block response
        void triggerVirtualChatAiReply(
          { conversationId: id, triggerMessageId: message.id, orgId: user.orgId },
          io,
        );

        // M55 2026-05-30 — Auto-attach collaborator khi sale gửi tin virtual.
        // Sale chăm KH qua chat = counter "Cùng chăm" +1 (idempotent).
        // Fire-and-forget, không block response.
        if (conversation.contactId) {
          void attachContactCollaboratorByUser({
            orgId: user.orgId,
            contactId: conversation.contactId,
            userId: user.id,
            source: 'virtual_chat_message',
          });
        }

        return safeMessage;
      } catch (err) {
        logger.error('[chat] Virtual message save error:', err);
        return reply.status(500).send({ error: 'Failed to save virtual message' });
      }
    }
    // ── END M53 Virtual gate ───────────────────────────────────────────────

    const instance = zaloPool.getInstance(conversation.zaloAccountId);
    if (!instance?.api) return reply.status(400).send({ error: 'Zalo account not connected' });

    // PRIVACY GUARD 2026-05-22: nick privacy='main' → chỉ chính chủ (owner) gửi được
    // qua UI. Bot/automation đi qua zaloPool trực tiếp (không qua route này) → vẫn OK.
    if (conversation.zaloAccount.privacyMode === 'main') {
      const senderUserId = (user as any).userId ?? user.id;
      if (conversation.zaloAccount.ownerUserId !== senderUserId) {
        return reply.status(403).send({
          error: 'Nick này đang bật Riêng tư — chỉ chính chủ mới gửi tin nhắn được. Vui lòng nhờ chủ nick gửi.',
          code: 'PRIVACY_LOCKED',
        });
      }
    }

    // Rate limit check — prevent account blocking
    const limits = await zaloRateLimiter.checkLimits(conversation.zaloAccountId);
    if (!limits.allowed) {
      return reply.status(429).send({ error: limits.reason });
    }

    try {
      // 2026-06-15 IDEMPOTENCY pre-check: nếu echoId đã tồn tại cho conversation này
      // → tin đã gửi Zalo thành công ở lần trước (app retry vì mất response). KHÔNG
      // gửi lại → trả về tin cũ (cùng shape) kèm echoId, coi như success.
      if (echoId) {
        const existing = await prisma.message.findUnique({
          where: { conversationId_clientEchoId: { conversationId: id, clientEchoId: echoId } },
          include: { repliedBy: { select: { id: true, fullName: true, email: true } } },
        });
        if (existing) {
          return {
            ...existing,
            zaloMsgIdNum: existing.zaloMsgIdNum?.toString() ?? null,
            echoId,
          };
        }
      }

      const threadId = conversation.externalThreadId || '';
      // zca-js sendMessage(message, threadId, type) — type: 0=User, 1=Group
      const threadType = conversation.threadType === 'group' ? 1 : 0;

      let quote: ReturnType<typeof buildReplyQuote> | null = null;
      if (replyMessageId) {
        const replyMessage = await prisma.message.findFirst({
          where: { id: replyMessageId, conversationId: id },
          select: { zaloMsgId: true, senderUid: true, content: true, contentType: true, sentAt: true },
        });
        if (!replyMessage) {
          return reply.status(404).send({ error: 'Reply message not found' });
        }
        quote = buildReplyQuote(replyMessage);
        if (!quote) {
          return reply.status(400).send({ error: 'Reply message is missing remote ids' });
        }
      }

      zaloRateLimiter.recordSend(conversation.zaloAccountId);
      // 2026-05-21 RTF: nếu có styles từ FE rich-text-editor → pass vào zca-js MessageContent.
      // zca-js sendMessage signature: { msg, styles?, quote?, ... } → Zalo server encode + broadcast format.
      const sendPayload: Record<string, unknown> = { msg: content };
      if (Array.isArray(styles) && styles.length > 0) {
        sendPayload.styles = styles;
      }
      // @tag thành viên nhóm (group): zca-js nhận mentions [{uid,pos,len}] để Zalo
      // render mention thật (highlight + thông báo cho người được tag).
      if (Array.isArray(mentions) && mentions.length > 0 && threadType === 1) {
        sendPayload.mentions = mentions;
      }
      if (quote) sendPayload.quote = quote;
      // 2026-06-24 (anh chốt): Zalo TỪ CHỐI gửi (vd KH chặn tin người lạ, 119, 127...) →
      // KHÔNG fail cứng 422/toast nữa. Thay vào đó LƯU tin dạng "gửi thất bại" + lý do để
      // hiện ngay trong đoạn chat (như Zalo/Messenger). Lỗi hệ thống thật (non-Zalo) vẫn
      // ném ra ngoài → outer catch → 500.
      let zaloMsgId = '';
      let sendFail: { reason: string; code: string | null } | null = null;
      try {
        const sendResult = await instance.api.sendMessage(sendPayload, threadId, threadType);
        // zca-js trả về { message: { msgId } | null, attachment: [{ msgId }] }
        // Extract zaloMsgId từ message (text) hoặc attachment[0] (media) để dedup với selfListen
        const sr = sendResult as unknown as { message?: { msgId?: number | string } | null; attachment?: Array<{ msgId?: number | string }> };
        const rawId = sr?.message?.msgId ?? sr?.attachment?.[0]?.msgId ?? '';
        zaloMsgId = String(rawId || '');
        if (!zaloMsgId) {
          logger.warn(`[chat] sendMessage không trả msgId — shape=${JSON.stringify(sendResult).slice(0, 200)}`);
        }
      } catch (sendErr) {
        const se = sendErr as { name?: string; message?: string };
        const raw = String(se?.message || '');
        const isZaloBusiness =
          se?.name === 'ZaloApiError' || se?.name === 'ZcaApiError' ||
          /ZaloApiError|ZcaApiError/.test(String(se?.name || '')) ||
          /chặn không nhận tin|người lạ|chưa thể gửi tin|không muốn nhận tin|Không thể nhận tin nhắn|Tham số không hợp lệ|\[zalo:\d+\]/i.test(raw);
        if (!isZaloBusiness) throw sendErr; // lỗi hệ thống thật → outer catch → 500
        const codeMatch = raw.match(/\[zalo:(\d+)\]/);
        const reason =
          raw.replace(/^sendMessage failed:\s*/i, '').replace(/\s*\[zalo:\d+\]\s*$/i, '').trim() ||
          'Zalo từ chối gửi tin này';
        sendFail = { reason, code: codeMatch ? codeMatch[1] : null };
        logger.warn(`[chat] send rejected → lưu tin failed: reason="${reason}" code=${sendFail.code ?? '-'}`);
      }

      // 2026-05-21 RTF: nếu có styles → lưu content dạng JSON rich (matches Zalo echo format)
      // + contentType='rich' để special-message-renderer render đúng bold/italic. Listener echo
      // sau dedup sẽ update content theo Zalo echo (cùng shape) → vẫn đẹp.
      const hasStyles = Array.isArray(styles) && styles.length > 0;
      const persistedContent = hasStyles
        ? JSON.stringify({ title: content, action: 'rtf', params: JSON.stringify({ styles }) })
        : content;
      const persistedContentType = hasStyles ? 'rich' : 'text';

      // ── Fix 2026-06-03 (Anh báo bug optimistic Sale CRM · Staff) ──
      // Set metadata.sender.name = user.fullName (M11 explicit) để socket
      // emit có đủ data → FE render badge "Sale CRM · {tên}" đúng ngay
      // optimistic, KHÔNG cần đợi reload page.
      // Include repliedBy relation trong response → defense in depth nếu
      // FE đọc theo repliedBy.fullName.
      let message;
      try {
        message = await prisma.message.create({
          data: {
            id: randomUUID(),
            conversationId: id,
            zaloMsgId: zaloMsgId || null,
            zaloMsgIdNum: zaloMsgId && /^\d+$/.test(zaloMsgId) ? BigInt(zaloMsgId) : null,
            senderType: 'self',
            senderUid: conversation.zaloAccount.zaloUid || '',
            senderName: 'Staff',
            content: persistedContent,
            contentType: persistedContentType,
            quote: quote ?? undefined,
            sentAt: new Date(),
            repliedByUserId: user.id,
            sentVia: 'user',
            // 2026-06-15 IDEMPOTENCY: lưu echoId để dedup retry lần sau (null nếu app cũ).
            clientEchoId: echoId,
            metadata: {
              sender: { kind: 'user_crm', name: await getUserFullName(user.id) },
              // 2026-06-24 — tin gửi THẤT BẠI (Zalo từ chối): lưu theo schema Bug B 2026-06-22
              // (message-bubble đọc metadata.sendStatus + failReason) → hiện "Gửi thất bại: <lý do>".
              ...(sendFail
                ? { sendStatus: 'failed', failReason: sendFail.reason, failCode: sendFail.code, failedAt: new Date().toISOString() }
                : {}),
            },
          },
          include: { repliedBy: { select: { id: true, fullName: true, email: true } } },
        });
      } catch (createErr) {
        // 2026-06-15 IDEMPOTENCY RACE: 2 request cùng echoId chạy ~đồng thời → create
        // thứ 2 ném P2002 (unique violation conversationId_clientEchoId). Đã gửi Zalo
        // rồi nhưng tin đã được request kia lưu → query lại tin đó & trả về, KHÔNG 500.
        if (echoId && (createErr as { code?: string })?.code === 'P2002') {
          const winner = await prisma.message.findUnique({
            where: { conversationId_clientEchoId: { conversationId: id, clientEchoId: echoId } },
            include: { repliedBy: { select: { id: true, fullName: true, email: true } } },
          });
          if (winner) {
            return {
              ...winner,
              zaloMsgIdNum: winner.zaloMsgIdNum?.toString() ?? null,
              echoId,
            };
          }
        }
        throw createErr;
      }

      await prisma.conversation.update({
        where: { id },
        data: { lastMessageAt: new Date(), isReplied: true, unreadCount: 0 },
      });

      // Tin gửi THẤT BẠI: KHÔNG cộng vào thống kê outbound (chưa thật sự tới khách).
      if (!sendFail) {
        const aggInput = {
          conversationId: id,
          message: {
            id: message.id,
            content: message.content,
            contentType: message.contentType,
            sentAt: message.sentAt,
            senderType: 'self' as const,
          },
          outboundUserId: user.id,
        };
        void applyContactAggregateFromMessage(aggInput);
        void applyFriendAggregate(aggInput);
      }

      // FIX 2026-05-21: BigInt zaloMsgIdNum không serialize được trong socket.io + JSON.
      // Cast trước khi emit + return.
      // 2026-06-15 IDEMPOTENCY: kèm echoId vào response + socket payload (chat:message)
      // để app khớp tin optimistic. null khi app cũ không gửi echoId.
      const safeMessage = { ...message, zaloMsgIdNum: message.zaloMsgIdNum?.toString() ?? null, echoId };
      const io = (app as any).io as Server;
      // PRIVACY 2026-06-11: redact server-side + scope org (emit-chat). Nick main →
      // room org nhận bản mờ, chính chủ đã unlock nhận bản thật ở room riêng.
      await emitChatMessage({
        io,
        orgId: user.orgId,
        accountId: conversation.zaloAccountId,
        conversationId: id,
        message: safeMessage,
        privacyMode: conversation.zaloAccount.privacyMode,
        ownerUserId: conversation.zaloAccount.ownerUserId,
        // 2026-06-15 IDEMPOTENCY: echoId ở top-level payload (ngoài message) để app
        // khớp tin optimistic kể cả khi message bị redact (nick Riêng tư).
        ...(echoId ? { extra: { echoId } } : {}),
      });

      // Nhân viên trả lời thủ công -> tạm dừng Auto Reply Bot cho hội thoại này
      Promise.resolve(recordHumanTakeover(user.orgId, id, conversation.zaloAccountId, user.id)).catch(() => {});

      return safeMessage;
    } catch (err) {
      logger.error('[chat] Send message error:', err);
      // 2026-06-09 (anh báo "Máy chủ lỗi" khi gửi tin): phân biệt lỗi ZALO nghiệp vụ
      // (vd "người này chặn không nhận tin từ người lạ") với lỗi hệ thống thật.
      // Lỗi Zalo có message tiếng Việt sẵn → trả 422 + message thật để sale HIỂU
      // (KHÔNG còn toast 500 "Máy chủ lỗi" che mất lý do). Lỗi khác giữ 500.
      const e = err as { name?: string; message?: string };
      const isZaloError =
        e?.name === 'ZaloApiError' ||
        e?.name === 'ZcaApiError' ||
        /ZaloApiError|ZcaApiError/.test(String(e?.name || '')) ||
        /chặn không nhận tin|người lạ|chưa thể gửi tin|Tham số không hợp lệ/i.test(String(e?.message || ''));
      if (isZaloError && e?.message) {
        return reply.status(422).send({ error: e.message, code: 'ZALO_SEND_REJECTED' });
      }
      return reply.status(500).send({ error: 'Không gửi được tin nhắn, vui lòng thử lại' });
    }
  });

  // ── Gửi cả 1 Khối Marketing vào hội thoại (cột 4 tab Automation) 2026-06-07 ──
  // Sale chọn Khối → gửi ĐỦ MỌI THÀNH PHẦN (text/image/album/file/video) theo ĐÚNG
  // THỨ TỰ, giữ rich-text styles, render {gender}/{name}/{sale}, có delay 0.8–2.5s
  // giữa các tin (chống Zalo coi spam). Tái dùng đường media đã chứng minh ở forward:
  // tải URL về tmp → đưa LOCAL PATH cho zca-js (attachments cần path, không nhận URL).
  //
  // KHÔNG idempotent: sale có thể gửi lại Khối. Chống double-send: FE disable nút khi
  // đang gửi; BE break khi gửi dở (đã gửi ≥1 tin mà tin sau lỗi → KHÔNG retry). KHÔNG
  // được bọc route này bằng retry kiểu BullMQ.
  app.post('/api/v1/conversations/:id/send-block', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const { blockId } = (request.body ?? {}) as { blockId?: string };
    if (!blockId || typeof blockId !== 'string') {
      return reply.status(400).send({ error: 'blockId required' });
    }

    // ── Gate 1: load conversation ──────────────────────────────────────────
    const conversation = await prisma.conversation.findFirst({
      where: { id, orgId: user.orgId },
      include: { zaloAccount: true },
    });
    if (!conversation) return reply.status(404).send({ error: 'Conversation not found' });

    // ── Gate 2: virtual conv = KH no-Zalo → không dispatch SDK được ────────
    if (conversation.isVirtual) {
      return reply.status(400).send({ error: 'Không thể gửi Khối vào hội thoại ảo (KH chưa có Zalo)' });
    }

    // ── Gate 3: nick đã kết nối ────────────────────────────────────────────
    const instance = zaloPool.getInstance(conversation.zaloAccountId);
    if (!instance?.api) return reply.status(400).send({ error: 'Zalo account not connected' });

    // ── Gate 4: privacy (nick 'main' chỉ chính chủ gửi) ────────────────────
    if (conversation.zaloAccount.privacyMode === 'main') {
      const senderUserId = (user as any).userId ?? user.id;
      if (conversation.zaloAccount.ownerUserId !== senderUserId) {
        return reply.status(403).send({
          error: 'Nick này đang bật Riêng tư — chỉ chính chủ mới gửi tin nhắn được. Vui lòng nhờ chủ nick gửi.',
          code: 'PRIVACY_LOCKED',
        });
      }
    }

    // ── Gate 5: rate-limit up-front (per-tin vẫn check trong zaloOps.exec) ──
    const limits = await zaloRateLimiter.checkLimits(conversation.zaloAccountId);
    if (!limits.allowed) {
      return reply.status(429).send({ error: limits.reason });
    }

    // ── Gate 6: load + authorize block (owner-scope như block-list) ────────
    const ownerScope = await getOwnerScope({
      userId: user.id, orgId: user.orgId, legacyRole: user.role, resource: 'block',
    });
    const block = await prisma.block.findFirst({
      // 2026-06-18: lọc theo THƯ MỤC công khai/riêng tư (blockVisibilityWhere) — KHÔNG theo
      // người tạo (applyOwnerScope cũ) → sale gửi được khối CÔNG KHAI do người khác tạo,
      // nhưng vẫn KHÔNG gửi được khối riêng tư của người khác. Đồng bộ với màn chọn khối.
      where: { id: blockId, orgId: user.orgId, archivedAt: null, ...blockVisibilityWhere(ownerScope, user.id) },
    });
    if (!block) return reply.status(404).send({ error: 'block not found' });
    if (block.actionType !== 'send_message') {
      return reply.status(422).send({
        error: 'UNSUPPORTED_BLOCK',
        detail: 'Chỉ Khối gửi tin (send_message) mới gửi được từ chat',
      });
    }

    // ── Resolve Khối → danh sách tin theo ĐÚNG THỨ TỰ (module dùng chung) ──
    const resolveResult = resolveBlockContent('send_message', block.content as Record<string, unknown>);
    if (!resolveResult.ok || resolveResult.resolved.length === 0) {
      return reply.status(422).send({ error: resolveResult.error ?? 'BLOCK_EMPTY', detail: resolveResult.detail });
    }
    const resolved = resolveResult.resolved;
    if (resolved.length > 20) {
      return reply.status(422).send({ error: 'TOO_MANY_COMPONENTS', detail: 'Khối tối đa 20 thành phần khi gửi từ chat' });
    }

    const threadId = conversation.externalThreadId || '';
    const threadType = conversation.threadType === 'group' ? 1 : 0;
    const contactId = conversation.contactId;
    const zaloAccountId = conversation.zaloAccountId;
    const userFullName = await getUserFullName(user.id);
    const io = (app as any).io as Server;
    // Bubble hiện như tin sale bình thường; attribution Khối trong metadata.detail/blockId.
    const senderMeta = {
      sender: { kind: 'user_crm' as const, name: userFullName, detail: `Khối: ${block.name}`, blockId: block.id },
    };

    // ── STUB QA: không chạm Zalo, log chuỗi resolved đã render ─────────────
    if (process.env.AUTOMATION_STUB_MODE === 'true') {
      const seq = resolved.map((m) => m.messageType).join(' → ');
      logger.info(`[send-block STUB] would send ${resolved.length} tin (${seq}) từ nick=${zaloAccountId} → conv=${id} block="${block.name}"`);
      return { ok: true, sentCount: resolved.length, totalMessages: resolved.length, partial: false, errors: [], stub: true };
    }

    // Render caption media (có thể chứa {name}) — helper nhỏ.
    const renderCaption = (cap?: string) =>
      cap && contactId ? renderTemplate(cap, contactId, zaloAccountId) : Promise.resolve(cap ?? '');

    // 2026-06-13 (anh báo timeout): gửi Khối media mất >30s (nhiều tin + delay chống spam + tải
    // media + video retry) → FE axios timeout 30s báo lỗi DÙ đã gửi xong. Anh chốt: GỬI NỀN — trả về
    // NGAY {accepted}, vòng gửi chạy detached. Tin vẫn hiện live qua socket (emitChatMessage mỗi tin).
    // Lỗi từng tin chỉ log (không có HTTP response để trả). Gate validation phía trên VẪN đồng bộ.
    void (async () => {
    let sentCount = 0;
    const errors: Array<{ index: number; type: string; message: string }> = [];
    let lastMessageRow: { id: string; content: string | null; contentType: string; sentAt: Date } | null = null;

    for (let i = 0; i < resolved.length; i++) {
      const m = resolved[i];
      if (i > 0) await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 1700))); // 0.8–2.5s

      const cleanups: Array<() => Promise<void>> = [];
      // 1 component → 1+ tin cần persist. Album = N ảnh gửi riêng từng cái (mỗi cái
      // 1 zaloMsgId riêng → tránh đụng @@unique([conversationId, zaloMsgId])).
      // content lưu THEO shape chat UI native render: image {href,thumb,size},
      // file {href,name,size,mime}, video {href,thumb,...} (khớp chat-attachment-routes).
      // album*: gom N ảnh album thành 1 cụm trong CRM (message-bubble gom theo albumKey).
      const toPersist: Array<{ sdkResult: unknown; content: string; contentType: string; albumKey?: string; albumIndex?: number; albumTotal?: number }> = [];
      try {
        if (m.messageType === 'text') {
          // D6 (2026-06-13): GIỮ format khi có biến — dịch offset style theo giá trị thật (an toàn).
          const rawStyles = Array.isArray(m.payload.styles) ? m.payload.styles : [];
          let rendered = m.payload.text;
          let styles = rawStyles;
          if (contactId) {
            const det = await renderTemplateDetailed(m.payload.text, contactId, zaloAccountId);
            rendered = det.rendered;
            styles = rawStyles.length ? (shiftStylesForRender(m.payload.text, rawStyles, det.values) ?? []) : rawStyles;
          }
          const useStyles = styles.length > 0;
          const sendPayload: Record<string, unknown> = { msg: rendered };
          if (useStyles) sendPayload.styles = styles;
          const sdkResult = await zaloOps.sendMessage(zaloAccountId, threadId, threadType, sendPayload, io);
          toPersist.push({
            sdkResult,
            content: useStyles
              ? JSON.stringify({ title: rendered, action: 'rtf', params: JSON.stringify({ styles }) })
              : rendered,
            contentType: useStyles ? 'rich' : 'text',
          });
        } else if (m.messageType === 'image') {
          const caption = await renderCaption(m.payload.caption);
          const dl = await downloadMediaToTemp({ url: m.payload.url }, 'image');
          cleanups.push(dl.cleanup);
          const sdkResult = await zaloOps.sendFile(zaloAccountId, threadId, threadType, [dl.path], io, caption);
          toPersist.push({
            sdkResult,
            content: JSON.stringify({ href: m.payload.url, thumb: m.payload.url, size: 0 }),
            contentType: 'image',
          });
        } else if (m.messageType === 'album') {
          // D2 (2026-06-13): THỐNG NHẤT với automation — gửi GỘP 1 cụm album (sendImage nhiều path)
          // thay vì từng ảnh lẻ, để khách thấy GIỐNG nhau dù gửi tay hay tự động. Cap 12 ảnh/lần.
          const allItems = m.payload.items.slice(0, 12);
          if (m.payload.items.length > 12) {
            logger.warn(`[send-block] album ${m.payload.items.length} ảnh > 12 — chỉ gửi 12 ảnh đầu (giới hạn SDK).`);
          }
          const paths: string[] = [];
          for (const it of allItems) {
            const dl = await downloadMediaToTemp({ url: it.url }, 'image');
            cleanups.push(dl.cleanup);
            paths.push(dl.path);
          }
          const albumCaption = await renderCaption(allItems[0]?.caption);
          const sdkResult = await zaloOps.sendImage(zaloAccountId, threadId, threadType, paths, io, albumCaption);
          // Khách nhận 1 cụm album (gửi gộp). CRM render mỗi ảnh = 1 Message {href,thumb} NHƯNG gắn
          // albumKey/albumIndex/albumTotal để message-bubble GOM lại thành 1 album (MessageThread:2302).
          // sdkResult gắn ảnh đầu (lấy zaloMsgId), ảnh sau để trống id.
          const albumKey = randomUUID();
          allItems.forEach((it, k) => {
            toPersist.push({
              sdkResult: k === 0 ? sdkResult : {},
              content: JSON.stringify({ href: it.url, thumb: it.url, size: 0 }),
              contentType: 'image',
              albumKey, albumIndex: k, albumTotal: allItems.length,
            });
          });
        } else if (m.messageType === 'video') {
          const caption = await renderCaption(m.payload.caption);
          const dl = await downloadMediaToTemp({ url: m.payload.url }, 'video');
          cleanups.push(dl.cleanup);
          let sdkResult: unknown;
          try {
            sdkResult = await sendNativeVideo({ api: instance.api as any, threadId, threadType, videoPath: dl.path });
          } catch (vErr) {
            logger.warn('[send-block] native video lỗi, fallback sendFile:', vErr);
            sdkResult = await zaloOps.sendFile(zaloAccountId, threadId, threadType, [dl.path], io, caption);
          }
          const thumb = m.payload.thumbnailUrl ?? m.payload.url;
          toPersist.push({
            sdkResult,
            content: JSON.stringify({ href: m.payload.url, thumb, thumbUrl: thumb, thumbnail: thumb, size: 0 }),
            contentType: 'video',
          });
        } else if (m.messageType === 'file') {
          const caption = await renderCaption(m.payload.caption);
          // 2026-06-13: block file thường chỉ có url+mediaAssetId → truy Kho lấy đủ tên+mime+size.
          const meta = await resolveMediaMeta(m.payload.mediaAssetId, { filename: m.payload.filename, mimeType: m.payload.mimeType, sizeBytes: m.payload.sizeBytes });
          // D4: suy tên+đuôi đúng (buildSendFileName) — tránh khách nhận file .bin.
          const sendName = buildSendFileName(
            { name: meta.name, originalFilename: meta.name || null },
            { mimeType: meta.mime, publicUrl: m.payload.url },
          );
          const dl = await downloadMediaToTemp({ url: m.payload.url, filename: sendName }, 'file');
          cleanups.push(dl.cleanup);
          const sdkResult = await zaloOps.sendFile(zaloAccountId, threadId, threadType, [dl.path], io, caption);
          toPersist.push({
            sdkResult,
            // name+mime+size đủ → CRM message-bubble getFileInfo hiện file-card (không rơi về '🔗 url').
            // mime trống → ép octet-stream (vẫn !=rỗng + !image → getFileInfo nhận).
            content: JSON.stringify({ href: m.payload.url, name: sendName, size: meta.size || 0, mime: meta.mime || 'application/octet-stream' }),
            contentType: 'file',
          });
        } else {
          continue; // friend_request / update_status không áp dụng cho send_message block
        }

        for (const p of toPersist) {
          const zaloMsgId = extractZaloMsgId(p.sdkResult);
          const created = await prisma.message.create({
            data: {
              id: randomUUID(),
              conversationId: id,
              zaloMsgId: zaloMsgId || null,
              zaloMsgIdNum: zaloMsgId && /^\d+$/.test(zaloMsgId) ? BigInt(zaloMsgId) : null,
              senderType: 'self',
              senderUid: conversation.zaloAccount.zaloUid || '',
              senderName: 'Staff',
              content: p.content,
              contentType: p.contentType,
              sentAt: new Date(),
              repliedByUserId: user.id,
              sentVia: 'user',
              metadata: senderMeta,
              // album: gom N ảnh thành 1 cụm trong CRM (message-bubble gom theo albumKey).
              ...(p.albumKey ? { albumKey: p.albumKey, albumIndex: p.albumIndex, albumTotal: p.albumTotal } : {}),
            },
            select: { id: true, content: true, contentType: true, sentAt: true, zaloMsgId: true, zaloMsgIdNum: true, senderType: true, senderUid: true, senderName: true, conversationId: true, repliedByUserId: true, sentVia: true, metadata: true, albumKey: true, albumIndex: true, albumTotal: true },
          });
          lastMessageRow = { id: created.id, content: created.content, contentType: created.contentType, sentAt: created.sentAt };
          sentCount++;

          const safeMessage = { ...created, zaloMsgIdNum: created.zaloMsgIdNum?.toString() ?? null };
          // PRIVACY 2026-06-11: redact + scope org (emit-chat).
          await emitChatMessage({
            io,
            orgId: user.orgId,
            accountId: zaloAccountId,
            conversationId: id,
            message: safeMessage,
            privacyMode: conversation.zaloAccount.privacyMode,
            ownerUserId: conversation.zaloAccount.ownerUserId,
          });
        }
        // D3 (2026-06-13): gửi media qua Khối (gửi tay) → bump usageCount để đo ảnh/file hiệu quả.
        // Fire-and-forget, không chặn. album: bump từng item; image/video/file: 1 id.
        {
          const p = m.payload as Record<string, unknown>;
          const ids: string[] = m.messageType === 'album'
            ? ((p.items as Array<{ mediaAssetId?: string }>) ?? []).map((it) => it.mediaAssetId).filter((x): x is string => !!x)
            : (m.messageType === 'image' || m.messageType === 'video' || m.messageType === 'file') && p.mediaAssetId
              ? [p.mediaAssetId as string]
              : [];
          for (const aid of ids) bumpUsage(aid).catch(() => {});
        }
      } catch (err: any) {
        const code = err?.code as string | undefined;
        const msg = err?.message ?? String(err);
        errors.push({ index: i, type: m.messageType, message: msg });
        // GỬI NỀN: không còn HTTP response để trả lỗi → chỉ LOG + dừng (tin đã stream live qua socket;
        // FE đã nhận {accepted} từ trước). Lỗi tin đầu = không gửi được gì, sale gửi lại được.
        logger.warn(`[send-block] tin ${i + 1}/${resolved.length} (${m.messageType}) lỗi [${code ?? '?'}]: ${msg} — dừng (đã gửi ${sentCount} tin)`);
        break;
      } finally {
        for (const c of cleanups) await c().catch(() => {});
      }
    }

    if (sentCount === 0) {
      logger.warn(`[send-block] KHÔNG gửi được tin nào (conv=${id} block="${block.name}") errors=${JSON.stringify(errors)}`);
      return; // thoát IIFE nền — FE đã nhận {accepted}, lỗi này chỉ log.
    }

    // Cập nhật aggregate (theo tin cuối) + bump usage Khối.
    if (lastMessageRow) {
      try {
        await prisma.conversation.update({
          where: { id },
          data: { lastMessageAt: lastMessageRow.sentAt, isReplied: true, unreadCount: 0 },
        });
      } catch (err) {
        logger.warn(`[send-block] conversation aggregate update failed (conv=${id}):`, err);
      }
      const aggInput = {
        conversationId: id,
        message: {
          id: lastMessageRow.id,
          content: lastMessageRow.content,
          contentType: lastMessageRow.contentType,
          sentAt: lastMessageRow.sentAt,
          senderType: 'self' as const,
        },
        outboundUserId: user.id,
      };
      void applyContactAggregateFromMessage(aggInput);
      void applyFriendAggregate(aggInput);
    }
    // Bump cả usageCount (tổng) + manualSendCount (RIÊNG gửi tay, không tính automation).
    void prisma.block.update({
      where: { id: block.id },
      data: {
        lastUsedAt: new Date(),
        usageCount: { increment: 1 },
        manualSendCount: { increment: 1 },
        lastManualSentAt: new Date(),
      },
    }).catch((err) => logger.warn(`[send-block] bump usage failed: ${err}`));

    logger.info(`[send-block] sent ${sentCount}/${resolved.length} tin từ nick=${zaloAccountId} → conv=${id} block="${block.name}"`);
    })().catch((err) => logger.error(`[send-block] vòng gửi nền lỗi: ${err?.message ?? err}`));

    // GỬI NỀN: trả về NGAY (không chờ vòng gửi) → FE báo "đang gửi", tin hiện live qua socket,
    // KHÔNG bao giờ timeout. totalMessages để FE hiển thị tiến độ mong đợi.
    return { ok: true, accepted: true, totalMessages: resolved.length };
  });

  // ── Upload image(s) and send qua Zalo (paste image / nút Gửi ảnh) ────────
  app.post('/api/v1/conversations/:id/upload-image', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };

    const conversation = await prisma.conversation.findFirst({
      where: { id, orgId: user.orgId },
      include: { zaloAccount: true },
    });
    if (!conversation) return reply.status(404).send({ error: 'Conversation not found' });
    if (!conversation.externalThreadId) return reply.status(400).send({ error: 'No external thread ID' });

    const instance = zaloPool.getInstance(conversation.zaloAccountId);
    if (!instance?.api) return reply.status(400).send({ error: 'Zalo account not connected' });

    const limits = await zaloRateLimiter.checkLimits(conversation.zaloAccountId);
    if (!limits.allowed) return reply.status(429).send({ error: limits.reason });

    const path = await import('node:path');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const { pipeline } = await import('node:stream/promises');

    const tmpFiles: string[] = [];
    try {
      const parts = (request as unknown as { parts(): AsyncIterable<{ type: string; file: NodeJS.ReadableStream; filename: string }> }).parts();
      for await (const part of parts) {
        if (part.type === 'file' && part.file) {
          const safeName = (part.filename || 'image').replace(/[^a-zA-Z0-9._-]/g, '_');
          const tmpPath = path.join(os.tmpdir(), `zalo-upload-${randomUUID()}-${safeName}`);
          await pipeline(part.file, fs.createWriteStream(tmpPath));
          tmpFiles.push(tmpPath);
        }
      }
      if (!tmpFiles.length) return reply.status(400).send({ error: 'No files uploaded' });

      const threadType = conversation.threadType === 'group' ? 1 : 0;
      zaloRateLimiter.recordSend(conversation.zaloAccountId);

      // Bước 1: upload lên Zalo CDN trước để lấy URLs thật (hdUrl/normalUrl/thumbUrl)
      // Phải làm trước vì sendMessage chỉ trả {msgId}, không lộ URLs.
      const uploadResults = await instance.api.uploadAttachment(tmpFiles, conversation.externalThreadId, threadType);

      // Bước 2: send message — zca-js sẽ re-upload (chấp nhận để có URLs đúng từ bước 1)
      const sendResult = await instance.api.sendMessage(
        { msg: '', attachments: tmpFiles },
        conversation.externalThreadId,
        threadType,
      );

      // zca-js trả { message, attachment: [{msgId}, ...] } — match với uploadResults theo index
      const sr = sendResult as unknown as {
        message?: { msgId?: number | string } | null;
        attachment?: Array<{ msgId?: number | string }>;
      };

      // Tạo Message rows với URLs thật từ uploadResults
      const createdMessages = [];
      for (let i = 0; i < uploadResults.length; i++) {
        const up = uploadResults[i] as unknown as {
          fileType: 'image' | 'video' | 'others';
          hdUrl?: string; normalUrl?: string; thumbUrl?: string;
          fileUrl?: string; fileName?: string; totalSize?: number;
          width?: number; height?: number;
        };
        const zaloMsgId = String(sr.attachment?.[i]?.msgId || '');

        let content: string;
        let contentType: string;
        if (up.fileType === 'image') {
          content = JSON.stringify({
            hdUrl: up.hdUrl || up.normalUrl || '',
            href: up.normalUrl || up.hdUrl || '',
            thumb: up.thumbUrl || up.normalUrl || '',
            thumbUrl: up.thumbUrl || '',
            normalUrl: up.normalUrl || '',
            width: up.width, height: up.height,
          });
          contentType = 'image';
        } else if (up.fileType === 'video') {
          content = JSON.stringify({ href: up.fileUrl || '', fileName: up.fileName, totalSize: up.totalSize });
          contentType = 'video';
        } else {
          content = JSON.stringify({ href: up.fileUrl || '', fileName: up.fileName, totalSize: up.totalSize });
          contentType = 'file';
        }

        const msg = await prisma.message.create({
          data: {
            id: randomUUID(),
            conversationId: id,
            zaloMsgId: zaloMsgId || null,
            zaloMsgIdNum: zaloMsgId && /^\d+$/.test(zaloMsgId) ? BigInt(zaloMsgId) : null,
            senderType: 'self',
            senderUid: conversation.zaloAccount.zaloUid || '',
            senderName: 'Staff',
            content,
            contentType,
            sentAt: new Date(),
            repliedByUserId: user.id,
            sentVia: 'user',
            // Fix 2026-06-03 (Anh báo): optimistic badge "Sale CRM · Staff"
            metadata: {
              sender: { kind: 'user_crm', name: await getUserFullName(user.id) },
            },
          },
          include: { repliedBy: { select: { id: true, fullName: true, email: true } } },
        });
        createdMessages.push(msg);
      }

      await prisma.conversation.update({
        where: { id },
        data: { lastMessageAt: new Date(), isReplied: true, unreadCount: 0 },
      });

      const io = (app as any).io as Server;
      for (const m of createdMessages) {
        // PRIVACY 2026-06-11: redact + scope org (emit-chat).
        await emitChatMessage({
          io,
          orgId: user.orgId,
          accountId: conversation.zaloAccountId,
          conversationId: id,
          message: m,
          privacyMode: conversation.zaloAccount.privacyMode,
          ownerUserId: conversation.zaloAccount.ownerUserId,
        });
      }

      return { success: true, count: tmpFiles.length, messages: createdMessages };
    } catch (err) {
      logger.error('[chat] Upload image error:', err);
      return reply.status(500).send({ error: 'Upload failed', detail: String(err) });
    } finally {
      // Cleanup tmp files
      for (const f of tmpFiles) {
        fs.promises.unlink(f).catch(() => { /* ignore */ });
      }
    }
  });

  // ── Mark conversation as read ────────────────────────────────────────────
  app.post('/api/v1/conversations/:id/mark-read', async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };

    await prisma.conversation.updateMany({
      where: { id, orgId: user.orgId },
      data: { unreadCount: 0 },
    });

    return { success: true };
  });

  // ── POST /chat/send-handoff ─ gửi tin nội bộ giữa 2 nick CRM (sale-to-sale). 2026-05-22 ─
  // Dùng cho tab "🎯 CRM" widget "Đồng đội cùng chăm KH": sale A (đang online nick X)
  // nhắn nick chính (target nick) của sale B đang cùng chăm KH này.
  //
  // Body: { senderZaloAccountId, targetUserId, content }
  // Response: { success: true, zaloMsgId, targetNickName, targetZaloUidInSenderView }
  //
  // CỐT LÕI per-nick UID trap (memory ref):
  //   Zalo UID là per-account perspective. ZaloAccount.zaloUid của Evo Sport là UID
  //   Evo Sport tự xưng. Khi Thành Phạm gọi sendMessage(threadId=Evo-Sport-uid),
  //   Zalo trả "Tham số không hợp lệ" vì sender không nhìn thấy threadId ấy.
  //   Phải dùng Friend.zaloUidInNick (perspective sender → target identity).
  //
  // Lookup chain:
  //   1. targetUserId → các ZaloAccount của user (ưu tiên main)
  //   2. Mỗi target nick lấy phone → normalize
  //   3. Tìm Contact phoneNormalized match trong org → Friend per (sender, contact)
  //   4. Dùng Friend.zaloUidInNick làm threadId → sendMessage
  //   5. Nếu không có match → báo lỗi rõ "sender chưa kết bạn nick target"
  app.post('/api/v1/chat/send-handoff', async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const body = request.body as { senderZaloAccountId?: string; targetUserId?: string; content?: string };
    if (!body.senderZaloAccountId) return reply.status(400).send({ error: 'senderZaloAccountId required' });
    if (!body.targetUserId) return reply.status(400).send({ error: 'targetUserId required' });
    if (!body.content?.trim()) return reply.status(400).send({ error: 'content required' });
    if (body.content.length > 2000) return reply.status(400).send({ error: 'Tin quá dài (tối đa 2000 ký tự)' });

    // Verify sender nick thuộc cùng org + user có access
    const senderNick = await prisma.zaloAccount.findFirst({
      where: { id: body.senderZaloAccountId, orgId: user.orgId },
      select: { id: true, ownerUserId: true, status: true, displayName: true },
    });
    if (!senderNick) return reply.status(404).send({ error: 'Sender nick not found' });

    if (!['owner', 'admin'].includes(user.role)) {
      const access = await prisma.zaloAccountAccess.findFirst({
        where: { zaloAccountId: senderNick.id, userId: user.id },
        select: { permission: true },
      });
      const isOwnerOfNick = senderNick.ownerUserId === user.id;
      if (!access && !isOwnerOfNick) {
        return reply.status(403).send({ error: 'Không có quyền gửi từ nick này' });
      }
    }

    const instance = zaloPool.getInstance(senderNick.id);
    if (!instance?.api) {
      return reply.status(400).send({ error: 'Nick gửi chưa kết nối Zalo — vui lòng đăng nhập lại nick này' });
    }

    // Lấy danh sách nick của target sale, ưu tiên main, có zaloUid + phone
    const targetNicks = await prisma.zaloAccount.findMany({
      where: { orgId: user.orgId, ownerUserId: body.targetUserId, zaloUid: { not: null } },
      orderBy: [{ privacyMode: 'asc' }, { lastConnectedAt: 'desc' }],
      select: { id: true, zaloUid: true, displayName: true, phone: true },
    });

    if (!targetNicks.length) {
      return reply.status(404).send({ error: 'Sale target chưa có nick Zalo đăng nhập CRM' });
    }

    // 2-tier lookup để có threadId hợp lệ (per-nick UID perspective):
    //   Tier 1 — Friend.zaloUidInNick (sender đã kết bạn target qua Zalo)
    //   Tier 2 — instance.api.findUser(phone) (sender chưa kết bạn, Zalo SDK resolve UID
    //            cho perspective của sender. Tốn 1 Zalo API call nhưng OK vì handoff
    //            không phải hot path.)
    let threadId: string | null = null;
    let targetNickName: string | null = null;
    let lookupVia: 'friend' | 'findUser' | null = null;
    for (const tn of targetNicks) {
      const phone = normalizePhone(tn.phone);
      if (!phone) continue;

      // Tier 1: đã kết bạn → dùng Friend.zaloUidInNick (clean, không tốn Zalo API)
      const friend = await prisma.friend.findFirst({
        where: {
          orgId: user.orgId,
          zaloAccountId: senderNick.id,
          contact: { phoneNormalized: phone },
        },
        select: { zaloUidInNick: true },
      });
      if (friend?.zaloUidInNick) {
        threadId = friend.zaloUidInNick;
        targetNickName = tn.displayName;
        lookupVia = 'friend';
        break;
      }

      // Tier 2: chưa kết bạn → findUser(phone) qua Zalo SDK
      try {
        const found = await (instance.api as unknown as { findUser?: (p: string) => Promise<{ uid?: string | number } | null> }).findUser?.(phone);
        const uid = found?.uid != null ? String(found.uid) : null;
        if (uid) {
          threadId = uid;
          targetNickName = tn.displayName;
          lookupVia = 'findUser';
          break;
        }
      } catch (e: unknown) {
        logger.warn(`[chat/send-handoff] findUser fail phone=${phone}: ${(e as Error).message}`);
      }
    }

    if (!threadId) {
      return reply.status(404).send({
        error: `Không tìm được nick Zalo của sale target — nick target có thể chưa có số điện thoại hoặc Zalo chặn search. Vui lòng kết bạn thủ công trước.`,
      });
    }

    // Rate-limit gating
    const limits = await zaloRateLimiter.checkLimits(senderNick.id);
    if (!limits.allowed) return reply.status(429).send({ error: limits.reason });

    try {
      zaloRateLimiter.recordSend(senderNick.id);
      const sendResult = await instance.api.sendMessage({ msg: body.content }, threadId, 0);
      const sr = sendResult as unknown as { message?: { msgId?: number | string } | null };
      const zaloMsgId = String(sr?.message?.msgId ?? '');
      // Listener echo sẽ tự lưu Message + Conversation vào DB qua message-handler
      return {
        success: true,
        zaloMsgId,
        targetNickName,
        targetZaloUidInSenderView: threadId,
        lookupVia,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`[chat/send-handoff] failed: ${msg}`);
      return reply.status(500).send({ error: 'Gửi tin nội bộ thất bại — ' + msg });
    }
  });

  // ── Move conversation to a different tab (main / other) ────────────────
  app.patch('/api/v1/conversations/:id/tab', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const { tab } = request.body as { tab: string };

    if (!tab || !['main', 'other'].includes(tab)) {
      return reply.status(400).send({ error: 'tab must be "main" or "other"' });
    }

    const updated = await prisma.conversation.updateMany({
      where: { id, orgId: user.orgId },
      data: { tab },
    });

    if (updated.count === 0) return reply.status(404).send({ error: 'Conversation not found' });
    return { success: true, tab };
  });

  // ── Soft-delete (ẩn) đoạn hội thoại từ cột 2 ───────────────────────────────
  // 2026-06-11 (anh chốt) — xóa MỀM: set deletedAt, KHÔNG xóa Message vật lý.
  // Hội thoại biến mất khỏi list/count nhưng có thể khôi phục (POST .../restore).
  // Scope orgId + requireZaloAccess('chat') để tránh xóa chéo tenant/nick (privacy).
  app.delete('/api/v1/conversations/:id', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };

    const updated = await prisma.conversation.updateMany({
      where: { id, orgId: user.orgId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    if (updated.count === 0) return reply.status(404).send({ error: 'Conversation not found' });
    return { success: true };
  });

  // Khôi phục hội thoại đã ẩn (dự phòng — chưa gắn UI, để có đường khôi phục).
  app.post('/api/v1/conversations/:id/restore', { preHandler: requireZaloAccess('chat') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user!;
    const { id } = request.params as { id: string };

    const updated = await prisma.conversation.updateMany({
      where: { id, orgId: user.orgId },
      data: { deletedAt: null },
    });

    if (updated.count === 0) return reply.status(404).send({ error: 'Conversation not found' });
    return { success: true };
  });
}
