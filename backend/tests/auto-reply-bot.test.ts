import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import Fastify from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/shared/database/prisma-client.js';
import { config } from '../src/config/index.js';
import { withTenant } from '../src/shared/tenant/tenant-context.js';
import {
  bulkApplyBotConfig,
  getOrCreateAccountBotConfig,
  listBotsWithAccounts,
  resolveEffectiveBotConfig,
  toggleAllBots,
  toggleBotAccount,
  upsertBotConfig,
} from '../src/modules/auto-reply/auto-reply-config-service.js';
import { decryptBotSecret, sanitizeSecretFromText } from '../src/modules/auto-reply/auto-reply-crypto.js';
import {
  cleanupExpiredBotLogs,
  evaluateBotReply,
  handleSelfMessageForAutoReply,
  isBotSentMessage,
  processIncomingMessageForBot,
  recordHumanTakeover,
  type AutoReplyDispatchAdapter,
} from '../src/modules/auto-reply/auto-reply-engine.js';
import {
  createKnowledgeBase,
  createKnowledgeItem,
  importKnowledgeFile,
} from '../src/modules/auto-reply/auto-reply-knowledge-service.js';
import type { AiProviderClient } from '../src/modules/auto-reply/auto-reply-ai-client.js';
import { autoReplyRoutes } from '../src/modules/auto-reply/auto-reply-routes.js';

const hasRealDb = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost:5432/test'),
);

function buildMinimalPdfBuffer(textLine: string): Buffer {
  const escaped = textLine.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const contentStream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const compressed = deflateSync(Buffer.from(contentStream, 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
}

describe.skipIf(!hasRealDb)('Module ZALO AUTO REPLY BOT (PostgreSQL + Multi-Account)', () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const accountAId = randomUUID();
  const accountBId = randomUUID();
  const nickAUid = `bot-uid-a-${orgId.slice(0, 6)}`;
  const nickBUid = `bot-uid-b-${orgId.slice(0, 6)}`;
  const customerUid = `cust-${orgId.slice(0, 6)}`;
  const convAId = randomUUID();
  const convBId = randomUUID();
  const groupConvAId = randomUUID();
  const allowedGroupId = `grp-ok-${orgId.slice(0, 6)}`;
  const deniedGroupId = `grp-denied-${orgId.slice(0, 6)}`;

  let authToken = '';
  const app = Fastify({ logger: false });

  beforeAll(async () => {
    await prisma.organization.create({ data: { id: orgId, name: 'Test Auto Reply Bot Org' } });
    await prisma.user.create({
      data: {
        id: userId,
        orgId,
        email: `bot-${orgId.slice(0, 8)}@test.local`,
        passwordHash: 'hash',
        fullName: 'Bot Tester Admin',
        role: 'owner',
      },
    });
    await prisma.zaloAccount.createMany({
      data: [
        {
          id: accountAId,
          orgId,
          ownerUserId: userId,
          zaloUid: nickAUid,
          displayName: 'Nick Tư Vấn A',
          status: 'connected',
        },
        {
          id: accountBId,
          orgId,
          ownerUserId: userId,
          zaloUid: nickBUid,
          displayName: 'Nick Tư Vấn B',
          status: 'connected',
        },
      ],
    });
    await prisma.conversation.createMany({
      data: [
        {
          id: convAId,
          orgId,
          zaloAccountId: accountAId,
          threadType: 'user',
          externalThreadId: customerUid,
        },
        {
          id: convBId,
          orgId,
          zaloAccountId: accountBId,
          threadType: 'user',
          externalThreadId: customerUid,
        },
        {
          id: groupConvAId,
          orgId,
          zaloAccountId: accountAId,
          threadType: 'group',
          externalThreadId: allowedGroupId,
          groupName: 'Nhóm Hỗ Trợ VIP',
        },
      ],
    });
    await prisma.zaloSourceGroup.createMany({
      data: [
        { orgId, groupId: allowedGroupId, name: 'Nhóm Hỗ Trợ VIP', totalMembers: 50 },
        { orgId, groupId: deniedGroupId, name: 'Nhóm Loại Trừ', totalMembers: 20 },
      ],
    });

    await app.register(fastifyJwt, { secret: config.jwtSecret });
    await app.register(fastifyMultipart);
    await app.register(autoReplyRoutes);
    await app.ready();
    authToken = app.jwt.sign({
      id: userId,
      orgId,
      email: `bot-${orgId.slice(0, 8)}@test.local`,
      role: 'owner',
    });
  });

  afterAll(async () => {
    await app.close().catch(() => {});
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
  });

  it('mặc định TẮT khi tạo mới, bảo vệ API Key bằng AES-256-GCM và không tạo trùng cấu hình', async () => {
    await withTenant(orgId, async () => {
      const cfgA1 = await getOrCreateAccountBotConfig(orgId, accountAId);
      const cfgA2 = await getOrCreateAccountBotConfig(orgId, accountAId);
      expect(cfgA1.id).toBe(cfgA2.id);
      expect(cfgA1.enabled).toBe(false);

      const secretKey = 'sk-test-secret-1234567890abcdef';
      const savedDef = await upsertBotConfig(orgId, null, {
        aiProvider: 'openai',
        aiApiKey: secretKey,
        aiModel: 'gpt-4o-mini',
        replyMode: 'hybrid',
      });
      expect(savedDef.hasAiApiKey).toBe(true);
      expect(savedDef.aiApiKeyMask).toBe('••••cdef');
      expect((savedDef as any).aiApiKeyEncrypted).toBeUndefined();
      expect(JSON.stringify(savedDef)).not.toContain(secretKey);

      const rawDbRow = await prisma.zaloBotConfig.findUnique({ where: { id: savedDef.id } });
      expect(rawDbRow?.aiApiKeyEncrypted).toBeTruthy();
      expect(rawDbRow?.aiApiKeyEncrypted).not.toContain(secretKey);
      expect(decryptBotSecret(rawDbRow?.aiApiKeyEncrypted)).toBe(secretKey);

      // Mask key/cookie/password trong thông báo lỗi
      const sanitized = sanitizeSecretFromText('Failed key=sk-abc1234567890 cookie=zpw_sek=xyz password=pass123');
      expect(sanitized).not.toContain('sk-abc1234567890');
      expect(sanitized).not.toContain('zpw_sek=xyz');
      expect(sanitized).not.toContain('pass123');
    });
  });

  it('hỗ trợ bật/tắt riêng, bật/tắt tất cả, cấu hình chung nhiều nick và ghi đè mặc định', async () => {
    await withTenant(orgId, async () => {
      await toggleAllBots(orgId, true);
      let list = await listBotsWithAccounts(orgId);
      expect(list.bots.every((b) => b.enabled)).toBe(true);

      await toggleBotAccount(orgId, accountBId, false);
      list = await listBotsWithAccounts(orgId);
      expect(list.bots.find((b) => b.accountId === accountAId)?.enabled).toBe(true);
      expect(list.bots.find((b) => b.accountId === accountBId)?.enabled).toBe(false);

      await bulkApplyBotConfig(orgId, [accountAId, accountBId], {
        overrideDefault: true,
        replyCooldownSec: 0,
        maxReplyLength: 180,
      });
      const effA = await resolveEffectiveBotConfig(orgId, accountAId);
      const effB = await resolveEffectiveBotConfig(orgId, accountBId);
      expect(effA.overrideDefault).toBe(true);
      expect(effA.maxReplyLength).toBe(180);
      expect(effB.enabled).toBe(false); // bulkApply không đổi enabled nếu không truyền

      // Ghi đè riêng cho account B khác account A
      await upsertBotConfig(orgId, accountBId, {
        enabled: true,
        overrideDefault: true,
        replyMode: 'keyword',
        maxReplyLength: 320,
      });
      const updatedA = await resolveEffectiveBotConfig(orgId, accountAId);
      const updatedB = await resolveEffectiveBotConfig(orgId, accountBId);
      expect(updatedA.replyMode).toBe('hybrid');
      expect(updatedB.replyMode).toBe('keyword');
    });
  });

  it('hỗ trợ import kho kiến thức TXT / Excel / PDF và dùng chung giữa nhiều bot', async () => {
    await withTenant(orgId, async () => {
      const kb = await createKnowledgeBase(orgId, {
        name: 'Kho Kiến Thức Chung',
        isShared: true,
      });

      const txtRes = await importKnowledgeFile(
        orgId,
        kb.id,
        'faq.txt',
        Buffer.from('Hỏi: Giờ mở cửa?\nĐáp: Shop mở cửa 08:00 đến 21:00 hàng ngày.', 'utf8'),
        'faq',
      );
      expect(txtRes.imported).toBe(1);

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet1');
      ws.addRow(['Danh mục', 'Tiêu đề', 'Nội dung', 'Từ khóa']);
      ws.addRow(['Bảng giá', 'Gói CRM Pro', 'Giá gói CRM Pro là 499.000đ/tháng, bảo hành trọn đời.', 'crm pro, gia goi']);
      const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
      const xlsxRes = await importKnowledgeFile(orgId, kb.id, 'pricing.xlsx', xlsxBuf, 'pricing');
      expect(xlsxRes.imported).toBe(1);

      const pdfBuf = buildMinimalPdfBuffer('Ho tro giao hang toan quoc trong 24 gio.');
      const pdfRes = await importKnowledgeFile(orgId, kb.id, 'shipping.pdf', pdfBuf, 'policy');
      expect(pdfRes.imported).toBe(1);

      await createKnowledgeItem(orgId, kb.id, {
        category: 'business_info',
        title: 'Thông tin ZaloCRM',
        content: 'Công ty HS Holding cung cấp giải pháp ZaloCRM.',
        keywords: ['hs holding', 'cong ty'],
      });
    });
  });

  it('kiểm tra 4 chế độ trả lời (keyword priority, AI + anti-hallucination + history tách biệt, hybrid fallback, default off-hours/busy)', async () => {
    await withTenant(orgId, async () => {
      const cfgA = await getOrCreateAccountBotConfig(orgId, accountAId);
      const cfgB = await getOrCreateAccountBotConfig(orgId, accountBId);

      // Quy tắc từ khóa chung & ưu tiên
      await prisma.zaloBotKeywordRule.createMany({
        data: [
          {
            id: randomUUID(),
            orgId,
            botConfigId: null,
            name: 'Rule chứa từ khóa ưu tiên thấp',
            keywords: ['khuyến mãi'],
            matchType: 'contains',
            replyContent: 'Ưu đãi chung 10%',
            priority: 50,
            enabled: true,
          },
          {
            id: randomUUID(),
            orgId,
            botConfigId: null,
            name: 'Rule exact ưu tiên cao',
            keywords: ['khuyến mãi'],
            matchType: 'exact',
            replyContent: 'Khuyến mãi VIP 30% cho bạn!',
            priority: 10,
            enabled: true,
          },
          {
            id: randomUUID(),
            orgId,
            botConfigId: cfgB.id,
            name: 'Rule riêng của Nick B',
            keywords: ['bảo hành'],
            matchType: 'contains',
            replyContent: 'Nick B bảo hành 24 tháng chính hãng.',
            priority: 5,
            enabled: true,
          },
        ],
      });

      const sentPayloads: Array<{ accountId: string; threadId: string; threadType: string; message: string }> = [];
      const mockAdapter: AutoReplyDispatchAdapter = {
        async sendMessage(accountId, threadId, threadType, message) {
          sentPayloads.push({ accountId, threadId, threadType, message });
          return { ok: true, outboundMessageId: `out-${sentPayloads.length}` };
        },
      };

      const seenHistories: Array<{ userMsg: string; historyLen: number; systemHasPricing: boolean }> = [];
      const mockAi: AiProviderClient = {
        async generateReply(params) {
          seenHistories.push({
            userMsg: params.userMessage,
            historyLen: params.history.length,
            systemHasPricing: params.systemPrompt.includes('499.000đ'),
          });
          if (params.userMessage.includes('lỗi_ai')) {
            throw new Error('AI timeout sk-secret123456789');
          }
          if (params.userMessage.includes('ngoài_kiến_thức')) {
            return {
              text: '[NEED_HUMAN]',
              promptTokens: 50,
              completionTokens: 10,
              totalTokens: 60,
              estimatedCostUsd: 0.0001,
              model: params.model,
              provider: params.provider,
            };
          }
          return {
            text: `Gói CRM Pro hiện giá 499.000đ/tháng ạ. `.repeat(8), // Test cắt theo maxReplyLength=180
            promptTokens: 120,
            completionTokens: 45,
            totalTokens: 165,
            estimatedCostUsd: 0.000045,
            model: params.model,
            provider: params.provider,
          };
        },
      };

      // 1) Hybrid trên Nick A: khớp từ khóa ưu tiên cao (exact) -> KHÔNG gọi AI
      await upsertBotConfig(orgId, accountAId, {
        overrideDefault: true,
        enabled: true,
        replyMode: 'hybrid',
        maxReplyLength: 180,
        fallbackMessage: 'Hệ thống AI đang bận, nhân viên sẽ phản hồi ngay ạ.',
        handoffMessage: 'Câu hỏi này em xin phép chuyển nhân viên hỗ trợ mình ngay ạ.',
        strictKnowledgeOnly: true,
      });

      const r1 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'msg-kw-1',
          senderUid: customerUid,
          senderName: 'Khách A',
          content: 'Khuyến mãi?',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter, aiClient: mockAi },
      );
      expect(r1.status).toBe('SUCCESS');
      expect(sentPayloads[0]).toMatchObject({
        accountId: accountAId,
        threadId: customerUid,
        message: 'Khuyến mãi VIP 30% cho bạn!',
      });
      expect(seenHistories.length).toBe(0);

      // 2) Hybrid fallback sang AI (câu hỏi có trong Kho kiến thức) & giới hạn độ dài <= 180
      const r2 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'msg-ai-2',
          senderUid: customerUid,
          senderName: 'Khách A',
          content: 'Cho anh hỏi giá gói crm pro?',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter, aiClient: mockAi },
      );
      expect(r2.status).toBe('SUCCESS');
      expect(seenHistories[0].systemHasPricing).toBe(true);
      expect(sentPayloads[1].message.length).toBeLessThanOrEqual(180);

      // 3) Tài khoản B gửi tin nhắn cùng customerUid -> lịch sử tách biệt với tài khoản A & trả lời đúng tài khoản B
      const rB = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountBId,
          conversationId: convBId,
          inboundMessageId: 'msg-b-1',
          senderUid: customerUid,
          senderName: 'Khách B',
          content: 'Cho hỏi chính sách bảo hành?',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter, aiClient: mockAi },
      );
      expect(rB.status).toBe('SUCCESS');
      expect(sentPayloads[2].accountId).toBe(accountBId);
      expect(sentPayloads[2].message).toBe('Nick B bảo hành 24 tháng chính hãng.');

      // 4) Không có dữ liệu kiến thức -> không tự bịa, chuyển nhân viên (HANDOFF)
      const r3 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'msg-handoff-3',
          senderUid: customerUid,
          senderName: 'Khách A',
          content: 'xyz không có trong tài liệu nào hết zzz',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter, aiClient: mockAi },
      );
      expect(r3.status).toBe('HANDOFF');
      const convStateAfterHandoff = await prisma.zaloBotConversationState.findUnique({
        where: { conversationId: convAId },
      });
      expect(convStateAfterHandoff?.needsHuman).toBe(true);

      // 5) Hybrid gặp lỗi AI -> dùng fallbackMessage & ẩn API key khỏi errorMessage
      const r4 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'msg-fallback-4',
          senderUid: customerUid,
          senderName: 'Khách A',
          content: 'lỗi_ai giá gói crm pro',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter, aiClient: mockAi },
      );
      expect(r4.status).toBe('SUCCESS');
      expect(sentPayloads[sentPayloads.length - 1].message).toContain('nhân viên sẽ phản hồi ngay');
      const fallbackLog = await prisma.zaloBotActivityLog.findFirst({
        where: { orgId, inboundMessageId: 'msg-fallback-4' },
      });
      expect(fallbackLog?.replyMode).toBe('hybrid_fallback');
      expect(fallbackLog?.errorMessage).not.toContain('sk-secret123456789');

      // 6) Chế độ mặc định + ngoài giờ làm việc (22:00 VN = 15:00 UTC)
      const effA = await resolveEffectiveBotConfig(orgId, accountAId);
      const offHoursEval = await evaluateBotReply({
        orgId,
        config: {
          ...effA,
          workingHoursEnabled: true,
          workingHoursJson: { timezone: '+07:00', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' },
          offHoursMessage: 'Hiện đang ngoài giờ làm việc, sáng mai bên em hỗ trợ nhé.',
        },
        zaloAccountId: accountAId,
        inboundText: 'Alo còn ai không?',
        now: new Date('2026-12-18T15:00:00Z'), // 22:00 +07:00
      });
      expect(offHoursEval.replyMode).toBe('default');
      expect(offHoursEval.replyText).toContain('ngoài giờ làm việc');
    });
  });

  it('chống xử lý trùng Message ID, chống vòng lặp bot/tin của chính bot, kiểm soát phạm vi nhóm & chuyển tiếp nhân viên', async () => {
    await withTenant(orgId, async () => {
      let sendCount = 0;
      const mockAdapter: AutoReplyDispatchAdapter = {
        async sendMessage(_a, _t, _tt, _m) {
          sendCount++;
          return { ok: true, outboundMessageId: `loop-out-${sendCount}` };
        },
      };

      await upsertBotConfig(orgId, accountAId, {
        overrideDefault: true,
        enabled: true,
        replyMode: 'keyword',
        replyGroupMessages: true,
        allowedGroupIds: [allowedGroupId],
        excludedGroupIds: [deniedGroupId],
        groupRequireMentionOrCommand: true,
        groupTriggerKeywords: ['/bot'],
        excludedUserUids: ['blocked-uid-99'],
      });

      // 1) Duplicate Message ID -> chỉ gửi 1 lần
      const d1 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'dedup-msg-100',
          senderUid: customerUid,
          senderName: 'Khách',
          content: 'khuyến mãi',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter },
      );
      const d2 = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'dedup-msg-100',
          senderUid: customerUid,
          senderName: 'Khách',
          content: 'khuyến mãi',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter },
      );
      expect(d1.status).toBe('SUCCESS');
      expect(d2.skippedReason).toBe('duplicate_message_id');
      expect(await isBotSentMessage(accountAId, 'loop-out-1')).toBe(true);

      // 2) Tin echo của chính bot -> KHÔNG trigger takeover & KHÔNG trả lời lại
      await handleSelfMessageForAutoReply(orgId, convAId, accountAId, 'loop-out-1');
      const stateAfterBotEcho = await prisma.zaloBotConversationState.findUnique({ where: { conversationId: convAId } });
      expect(stateAfterBotEcho?.botPausedUntil).toBeNull();

      // 3) Tin từ Nick nội bộ B (bot khác trong org) -> BỊ CHẶN vòng lặp
      const botLoopRes = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'from-nick-b-200',
          senderUid: nickBUid,
          senderName: 'Nick Tư Vấn B',
          content: 'khuyến mãi',
          contentType: 'text',
          threadId: nickBUid,
          threadType: 'user',
        },
        { adapter: mockAdapter },
      );
      expect(botLoopRes.skippedReason).toBe('internal_account_loop_guard');

      // 4) Nhóm chưa nhắc tên / chưa gọi /bot -> BỊ BỎ QUA; gọi /bot ở nhóm được cấp quyền -> TRẢ LỜI
      const grpNoCmd = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: groupConvAId,
          inboundMessageId: 'grp-nocmd-1',
          senderUid: customerUid,
          senderName: 'Thành viên',
          content: 'khuyến mãi hôm nay thế nào',
          contentType: 'text',
          threadId: allowedGroupId,
          threadType: 'group',
        },
        { adapter: mockAdapter },
      );
      expect(grpNoCmd.skippedReason).toBe('group_no_trigger');

      const grpOk = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: groupConvAId,
          inboundMessageId: 'grp-cmd-2',
          senderUid: customerUid,
          senderName: 'Thành viên',
          content: '/bot khuyến mãi',
          contentType: 'text',
          threadId: allowedGroupId,
          threadType: 'group',
        },
        { adapter: mockAdapter },
      );
      expect(grpOk.status).toBe('SUCCESS');

      // 5) Lỗi mất kết nối khi gửi -> ghi FAILED, không báo thành công giả
      const failingAdapter: AutoReplyDispatchAdapter = {
        async sendMessage() {
          return { ok: false, errorCode: 'NOT_CONNECTED', errorMessage: 'Zalo account not connected' };
        },
      };
      const failRes = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'fail-msg-300',
          senderUid: customerUid,
          senderName: 'Khách',
          content: 'khuyến mãi',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: failingAdapter },
      );
      expect(failRes.status).toBe('FAILED');

      // 6) Nhân viên tiếp nhận hội thoại (hoặc tin self không phải của bot) -> Bot tạm dừng
      await recordHumanTakeover(orgId, convAId, accountAId, userId, 30);
      const pausedRes = await processIncomingMessageForBot(
        {
          orgId,
          zaloAccountId: accountAId,
          conversationId: convAId,
          inboundMessageId: 'after-takeover-400',
          senderUid: customerUid,
          senderName: 'Khách',
          content: 'khuyến mãi',
          contentType: 'text',
          threadId: customerUid,
          threadType: 'user',
        },
        { adapter: mockAdapter },
      );
      expect(pausedRes.skippedReason).toBe('human_takeover_paused');

      // 7) Cleanup log hết hạn
      await prisma.zaloBotActivityLog.updateMany({
        where: { orgId, inboundMessageId: 'fail-msg-300' },
        data: { expiresAt: new Date('2020-01-01T00:00:00Z') },
      });
      const cleaned = await cleanupExpiredBotLogs(orgId);
      expect(cleaned).toBeGreaterThanOrEqual(1);
    });
  });

  it('kiểm tra đầy đủ REST API (/api/v1/auto-reply/*) từ giao diện: cấu hình, inbox tập trung, chat thử, logs & stats', async () => {
    const authHeader = { authorization: `Bearer ${authToken}` };

    const botsRes = await app.inject({ method: 'GET', url: '/api/v1/auto-reply/bots', headers: authHeader });
    expect(botsRes.statusCode).toBe(200);
    expect(botsRes.json().bots.length).toBe(2);

    const simRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: authHeader,
      payload: { accountId: accountAId, message: 'khuyến mãi' },
    });
    expect(simRes.statusCode).toBe(200);
    expect(simRes.json().replyText).toBe('Khuyến mãi VIP 30% cho bạn!');

    const inboxRes = await app.inject({ method: 'GET', url: '/api/v1/auto-reply/inbox', headers: authHeader });
    expect(inboxRes.statusCode).toBe(200);
    expect(inboxRes.json().total).toBeGreaterThanOrEqual(2);

    // Tắt bot riêng cho convAId & gỡ tạm dừng
    const stateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/auto-reply/inbox/${convAId}/bot-state`,
      headers: authHeader,
      payload: { botEnabled: false },
    });
    expect(stateRes.statusCode).toBe(200);
    expect(stateRes.json().botEnabled).toBe(false);

    const resumeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/auto-reply/inbox/${convAId}/bot-state`,
      headers: authHeader,
      payload: { resumeBot: true },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().botEnabled).toBe(true);
    expect(resumeRes.json().botPausedUntil).toBeNull();

    const statsRes = await app.inject({ method: 'GET', url: '/api/v1/auto-reply/stats', headers: authHeader });
    expect(statsRes.statusCode).toBe(200);
    expect(statsRes.json().summary.totalAccounts).toBe(2);
    expect(statsRes.json().summary.totalReplied).toBeGreaterThanOrEqual(4);

    const exportRes = await app.inject({ method: 'GET', url: '/api/v1/auto-reply/logs/export', headers: authHeader });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('spreadsheetml');
  });
});
