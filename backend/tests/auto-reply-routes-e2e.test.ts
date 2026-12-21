// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import Fastify from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/shared/database/prisma-client.js';
import { config } from '../src/config/index.js';
import { autoReplyRoutes } from '../src/modules/auto-reply/auto-reply-routes.js';

const hasRealDb = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost:5432/test'),
);

function buildMultipartPayload(fieldName: string, filename: string, content: Buffer | string, mimeType: string) {
  const boundary = `----ZaloCrmTestBoundary${randomUUID().replace(/-/g, '')}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  );
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    boundary,
    payload: Buffer.concat([head, body, tail]),
  };
}

describe.skipIf(!hasRealDb)('E2E Full Workflow — Zalo Auto Reply Bot HTTP Routes & DB', () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const acc1Id = randomUUID();
  const acc2Id = randomUUID();
  const convId = randomUUID();
  const custUid = `e2e-cust-${orgId.slice(0, 6)}`;
  const app = Fastify({ logger: false });
  let authHeader = '';
  let botConfig1Id = '';
  let botConfig2Id = '';

  beforeAll(async () => {
    await prisma.organization.create({ data: { id: orgId, name: 'E2E AutoReply Org' } });
    await prisma.user.create({
      data: {
        id: userId,
        orgId,
        email: `e2e-${orgId.slice(0, 8)}@test.local`,
        passwordHash: 'hash',
        fullName: 'E2E Tester Admin',
        role: 'owner',
      },
    });
    await prisma.zaloAccount.createMany({
      data: [
        {
          id: acc1Id,
          orgId,
          ownerUserId: userId,
          zaloUid: `uid-acc1-${orgId.slice(0, 6)}`,
          displayName: 'Nick E2E Alpha',
          phone: '0901111111',
          status: 'connected',
        },
        {
          id: acc2Id,
          orgId,
          ownerUserId: userId,
          zaloUid: `uid-acc2-${orgId.slice(0, 6)}`,
          displayName: 'Nick E2E Beta',
          phone: '0902222222',
          status: 'disconnected',
        },
      ],
    });
    await prisma.zaloSourceGroup.create({
      data: {
        id: randomUUID(),
        orgId,
        groupId: `e2e-grp-${orgId.slice(0, 6)}`,
        name: 'Nhóm E2E Test',
        totalMembers: 42,
      },
    });
    await prisma.conversation.create({
      data: {
        id: convId,
        orgId,
        zaloAccountId: acc1Id,
        threadType: 'user',
        externalThreadId: custUid,
        isReplied: false,
        unreadCount: 2,
        lastMessageAt: new Date(),
      },
    });
    // Tạo 105 tin nhắn để xác nhận GET /messages trả về 100 tin MỚI NHẤT theo thứ tự tăng dần
    const nowMs = Date.now();
    await prisma.message.createMany({
      data: Array.from({ length: 105 }, (_, idx) => {
        const num = idx + 1;
        return {
          id: randomUUID(),
          conversationId: convId,
          zaloMsgId: `e2e-msg-${orgId.slice(0, 6)}-${num}`,
          senderType: num % 2 === 1 ? 'customer' : 'self',
          senderUid: num % 2 === 1 ? custUid : `uid-acc1-${orgId.slice(0, 6)}`,
          senderName: num % 2 === 1 ? 'Khách E2E' : 'Auto Bot',
          content: `Tin nhắn số ${String(num).padStart(3, '0')}`,
          contentType: 'text',
          sentVia: num % 2 === 1 ? 'customer' : 'auto_reply_bot',
          sentAt: new Date(nowMs - (105 - num) * 1000),
        };
      }),
    });

    await app.register(fastifyJwt, { secret: config.jwtSecret });
    await app.register(fastifyMultipart, { limits: { fileSize: 10 * 1024 * 1024, files: 5 } });
    await app.register(autoReplyRoutes);
    await app.ready();

    const token = app.jwt.sign({
      id: userId,
      orgId,
      role: 'owner',
      email: `e2e-${orgId.slice(0, 8)}@test.local`,
      typ: 'access',
    });
    authHeader = `Bearer ${token}`;
  });

  afterAll(async () => {
    await app.close();
    await prisma.zaloBotActivityLog.deleteMany({ where: { orgId } });
    await prisma.zaloBotConversationState.deleteMany({ where: { orgId } });
    await prisma.zaloBotKnowledgeItem.deleteMany({ where: { orgId } });
    await prisma.zaloBotKnowledgeBase.deleteMany({ where: { orgId } });
    await prisma.zaloBotKeywordRule.deleteMany({ where: { orgId } });
    await prisma.zaloBotConfig.deleteMany({ where: { orgId } });
    await prisma.message.deleteMany({ where: { conversationId: convId } });
    await prisma.conversation.deleteMany({ where: { orgId } });
    await prisma.zaloSourceGroup.deleteMany({ where: { orgId } });
    await prisma.zaloAccount.deleteMany({ where: { orgId } });
    await prisma.user.deleteMany({ where: { orgId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
  });

  it('1. GET /bots tự khởi tạo cấu hình mặc định (TẮT) & gắn botConfigId đầy đủ cho mọi tài khoản', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/bots',
      headers: { authorization: authHeader },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.systemDefault.isSystemDefault).toBe(true);
    expect(body.bots).toHaveLength(2);
    for (const bot of body.bots) {
      expect(bot.enabled).toBe(false);
      expect(typeof bot.botConfigId).toBe('string');
      expect(bot.botConfigId.length).toBeGreaterThan(10);
    }
    botConfig1Id = body.bots.find((b: any) => b.accountId === acc1Id).botConfigId;
    botConfig2Id = body.bots.find((b: any) => b.accountId === acc2Id).botConfigId;
  });

  it('2. PUT /configs/default & /configs/:id giữ nguyên giá trị 0, mã hóa API key & hỗ trợ danh sách nhóm', async () => {
    const grpRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/groups',
      headers: { authorization: authHeader },
    });
    expect(grpRes.statusCode).toBe(200);
    expect(grpRes.json().items.length).toBeGreaterThanOrEqual(1);

    const defPut = await app.inject({
      method: 'PUT',
      url: '/api/v1/auto-reply/configs/default',
      headers: { authorization: authHeader },
      payload: {
        replyMode: 'hybrid',
        aiProvider: 'gemini',
        aiModel: 'gemini-2.5-flash',
        aiApiKey: 'AIzaSyTestSecretKey987654',
        temperature: 0,
        maxHistoryMessages: 0,
        handoffAutoPauseMinutes: 0,
        replyCooldownSec: 0,
        greetingMessage: 'Xin chào quý khách!',
        handoffMessage: 'Em xin phép chuyển nhân viên hỗ trợ mình ạ.',
        strictKnowledgeOnly: true,
        workingHoursEnabled: true,
        workingHoursJson: { timezone: '+07:00', days: [1, 2, 3, 4, 5], start: '08:00', end: '17:30' },
      },
    });
    expect(defPut.statusCode).toBe(200);
    const savedDef = defPut.json();
    expect(savedDef.temperature).toBe(0);
    expect(savedDef.maxHistoryMessages).toBe(0);
    expect(savedDef.handoffAutoPauseMinutes).toBe(0);
    expect(savedDef.replyCooldownSec).toBe(0);
    expect(savedDef.hasAiApiKey).toBe(true);
    expect(savedDef.aiApiKeyMask).not.toContain('987654'.slice(0, 2)); // Đã che

    const accPut = await app.inject({
      method: 'PUT',
      url: `/api/v1/auto-reply/configs/${acc1Id}`,
      headers: { authorization: authHeader },
      payload: {
        overrideDefault: true,
        replyMode: 'hybrid',
        replyGroupMessages: true,
        groupRequireMentionOrCommand: true,
        groupTriggerKeywords: ['/bot', 'ad ơi'],
      },
    });
    expect(accPut.statusCode).toBe(200);
    expect(accPut.json().overrideDefault).toBe(true);
  });

  it('3. POST /bots/bulk-config, PATCH /toggle, POST /toggle-all hoạt động chính xác', async () => {
    const bulkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/bots/bulk-config',
      headers: { authorization: authHeader },
      payload: {
        accountIds: [acc2Id],
        patch: { overrideDefault: true, replyMode: 'default', applyEnabled: true, enabled: true },
      },
    });
    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.json().updatedCount).toBe(1);

    const toggleOne = await app.inject({
      method: 'PATCH',
      url: `/api/v1/auto-reply/bots/${acc1Id}/toggle`,
      headers: { authorization: authHeader },
      payload: { enabled: true },
    });
    expect(toggleOne.statusCode).toBe(200);
    expect(toggleOne.json().enabled).toBe(true);

    const toggleAllOff = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/bots/toggle-all',
      headers: { authorization: authHeader },
      payload: { enabled: false },
    });
    expect(toggleAllOff.statusCode).toBe(200);
    expect(toggleAllOff.json().updatedCount).toBe(2);

    const toggleAllOn = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/bots/toggle-all',
      headers: { authorization: authHeader },
      payload: { enabled: true },
    });
    expect(toggleAllOn.statusCode).toBe(200);
    expect(toggleAllOn.json().updatedCount).toBe(2);
  });

  it('4. Quy tắc từ khóa CRUD (dùng chung & riêng tài khoản) + lọc tìm kiếm', async () => {
    // Tạo quy tắc riêng thông qua zaloAccountId fallback
    const createPrivate = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/keywords',
      headers: { authorization: authHeader },
      payload: {
        zaloAccountId: acc1Id,
        name: 'Báo giá VIP',
        keywords: ['báo giá', 'giá sỉ'],
        matchType: 'contains',
        replyContent: 'Bảng giá VIP hiện tại là 199k/tháng ạ.',
        priority: 10,
      },
    });
    expect(createPrivate.statusCode).toBe(200);
    const createdRule = createPrivate.json();
    expect(createdRule.botConfigId).toBe(botConfig1Id);

    const createGlobal = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/keywords',
      headers: { authorization: authHeader },
      payload: {
        botConfigId: null,
        name: 'Chính xác ping',
        keywords: ['ping'],
        matchType: 'exact',
        replyContent: 'Pong! Hệ thống sẵn sàng.',
        priority: 50,
      },
    });
    expect(createGlobal.statusCode).toBe(200);
    const globalId = createGlobal.json().id;

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/auto-reply/keywords?botConfigId=${botConfig2Id}&q=Pong`,
      headers: { authorization: authHeader },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items.some((r: any) => r.id === globalId)).toBe(true);

    const upd = await app.inject({
      method: 'PUT',
      url: `/api/v1/auto-reply/keywords/${globalId}`,
      headers: { authorization: authHeader },
      payload: { enabled: false },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().enabled).toBe(false);

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auto-reply/keywords/${globalId}`,
      headers: { authorization: authHeader },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().deleted).toBe(true);
  });

  it('5. Kho kiến thức CRUD + Import TXT & Excel multipart + tìm kiếm mục', async () => {
    const kbRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/knowledge-bases',
      headers: { authorization: authHeader },
      payload: { name: 'Kho E2E Chính Sách', isShared: true, description: 'Dùng chung cho test E2E' },
    });
    expect(kbRes.statusCode).toBe(200);
    const kbId = kbRes.json().id;

    const itemRes = await app.inject({
      method: 'POST',
      url: `/api/v1/auto-reply/knowledge-bases/${kbId}/items`,
      headers: { authorization: authHeader },
      payload: {
        category: 'policy',
        title: 'Chính sách hoàn tiền',
        content: 'Hoàn tiền 100% trong vòng 7 ngày nếu lỗi kỹ thuật.',
        keywords: ['hoàn tiền', 'bảo hành'],
      },
    });
    expect(itemRes.statusCode).toBe(200);
    const itemId = itemRes.json().id;

    const txtPart = buildMultipartPayload(
      'file',
      'faq.txt',
      'Hỏi: Giờ làm việc của công ty?\nĐáp: Từ 08:00 đến 17:30 từ Thứ 2 đến Thứ 6.\n',
      'text/plain',
    );
    const impTxt = await app.inject({
      method: 'POST',
      url: `/api/v1/auto-reply/knowledge-bases/${kbId}/import?category=faq`,
      headers: {
        authorization: authHeader,
        'content-type': `multipart/form-data; boundary=${txtPart.boundary}`,
      },
      payload: txtPart.payload,
    });
    expect(impTxt.statusCode).toBe(200);
    expect(impTxt.json().imported).toBeGreaterThanOrEqual(1);

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('KB');
    sheet.addRow(['Phân loại', 'Tiêu đề', 'Nội dung', 'Từ khóa']);
    sheet.addRow(['product', 'Gói Doanh Nghiệp', 'Hỗ trợ không giới hạn tài khoản.', 'doanh nghiệp, enterprise']);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const xlsxPart = buildMultipartPayload(
      'file',
      'kb.xlsx',
      xlsxBuf,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const impXlsx = await app.inject({
      method: 'POST',
      url: `/api/v1/auto-reply/knowledge-bases/${kbId}/import?category=product`,
      headers: {
        authorization: authHeader,
        'content-type': `multipart/form-data; boundary=${xlsxPart.boundary}`,
      },
      payload: xlsxPart.payload,
    });
    expect(impXlsx.statusCode).toBe(200);
    expect(impXlsx.json().imported).toBe(1);

    const itemsGet = await app.inject({
      method: 'GET',
      url: `/api/v1/auto-reply/knowledge-bases/${kbId}/items?q=hoàn`,
      headers: { authorization: authHeader },
    });
    expect(itemsGet.statusCode).toBe(200);
    expect(itemsGet.json().items.some((i: any) => i.id === itemId)).toBe(true);
  });

  it('6. POST /simulate kiểm thử chế độ từ khóa, mặc định, strict handoff & mô phỏng tin nhóm', async () => {
    // Khớp từ khóa trong giờ làm việc (2026-12-18 10:00 +07:00 = Thứ 6)
    const kwSim = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: { authorization: authHeader },
      payload: {
        accountId: acc1Id,
        message: 'Cho em xin báo giá gói nhé',
        overrideNowIso: '2026-12-18T03:00:00.000Z', // 10:00 +07:00 Thứ 6
      },
    });
    expect(kwSim.statusCode).toBe(200);
    expect(kwSim.json().status).toBe('SUCCESS');
    expect(kwSim.json().replyMode).toBe('keyword');
    expect(kwSim.json().replyText).toContain('199k');

    // Tin nhóm KHÔNG nhắc tên/lệnh -> SKIPPED (GROUP_NO_TRIGGER)
    const grpSkip = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: { authorization: authHeader },
      payload: {
        accountId: acc1Id,
        message: 'Cho xin báo giá',
        threadType: 'group',
        overrideNowIso: '2026-12-18T03:00:00.000Z',
      },
    });
    expect(grpSkip.statusCode).toBe(200);
    expect(grpSkip.json().status).toBe('SKIPPED');
    expect(grpSkip.json().errorCode).toBe('GROUP_NO_TRIGGER');

    // Tin nhóm CÓ lệnh /bot -> SUCCESS
    const grpHit = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: { authorization: authHeader },
      payload: {
        accountId: acc1Id,
        message: '/bot cho em xin báo giá',
        threadType: 'group',
        overrideNowIso: '2026-12-18T03:00:00.000Z',
      },
    });
    expect(grpHit.statusCode).toBe(200);
    expect(grpHit.json().status).toBe('SUCCESS');
    expect(grpHit.json().replyMode).toBe('keyword');

    // Ngoài giờ làm việc mà chưa set offHoursMessage -> tiếp tục xuống strict knowledge handoff khi không khớp KB
    const handoffSim = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: { authorization: authHeader },
      payload: {
        accountId: acc1Id,
        message: 'Đỉnh núi Everest cao bao nhiêu mét?',
        overrideNowIso: '2026-12-18T03:00:00.000Z',
      },
    });
    expect(handoffSim.statusCode).toBe(200);
    expect(handoffSim.json().status).toBe('HANDOFF');
    expect(handoffSim.json().needsHuman).toBe(true);

    // Tài khoản 2 dùng chế độ mặc định -> trả lời lời chào
    const defSim = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/simulate',
      headers: { authorization: authHeader },
      payload: {
        accountId: acc2Id,
        message: 'Alo shop ơi',
        isFirstInbound: true,
        overrideNowIso: '2026-12-18T03:00:00.000Z',
      },
    });
    expect(defSim.statusCode).toBe(200);
    expect(defSim.json().replyMode).toBe('default');
    expect(defSim.json().replyText).toContain('Xin chào');
  });

  it('7. Inbox tập trung: lọc, lấy 100 tin mới nhất theo thứ tự tăng dần, cập nhật trạng thái Bot & validation gửi tay', async () => {
    const inboxRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/inbox?unreplied=true&unread=true',
      headers: { authorization: authHeader },
    });
    expect(inboxRes.statusCode).toBe(200);
    expect(inboxRes.json().items.some((c: any) => c.conversationId === convId)).toBe(true);

    const msgRes = await app.inject({
      method: 'GET',
      url: `/api/v1/auto-reply/inbox/${convId}/messages`,
      headers: { authorization: authHeader },
    });
    expect(msgRes.statusCode).toBe(200);
    const msgs = msgRes.json().messages;
    expect(msgs).toHaveLength(100);
    // 105 tin -> lấy 100 tin mới nhất từ tin 006 đến tin 105
    expect(msgs[0].content).toBe('Tin nhắn số 006');
    expect(msgs[99].content).toBe('Tin nhắn số 105');

    const disableConvBot = await app.inject({
      method: 'PATCH',
      url: `/api/v1/auto-reply/inbox/${convId}/bot-state`,
      headers: { authorization: authHeader },
      payload: { botEnabled: false, needsHuman: true },
    });
    expect(disableConvBot.statusCode).toBe(200);
    expect(disableConvBot.json().botEnabled).toBe(false);
    expect(disableConvBot.json().needsHuman).toBe(true);

    const resumeConvBot = await app.inject({
      method: 'PATCH',
      url: `/api/v1/auto-reply/inbox/${convId}/bot-state`,
      headers: { authorization: authHeader },
      payload: { resumeBot: true },
    });
    expect(resumeConvBot.statusCode).toBe(200);
    expect(resumeConvBot.json().botEnabled).toBe(true);
    expect(resumeConvBot.json().needsHuman).toBe(false);

    // Gửi nội dung rỗng phải trả về 400
    const emptyReply = await app.inject({
      method: 'POST',
      url: `/api/v1/auto-reply/inbox/${convId}/reply`,
      headers: { authorization: authHeader },
      payload: { content: '   ' },
    });
    expect(emptyReply.statusCode).toBe(400);
  });

  it('8. Nhật ký, Xuất Excel khớp bộ lọc, Dọn log quá hạn & Thống kê Dashboard', async () => {
    // Log simulation vừa tạo từ test #6 phải query được khi includeSimulation=true
    const simLogs = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/logs?includeSimulation=true&status=HANDOFF',
      headers: { authorization: authHeader },
    });
    expect(simLogs.statusCode).toBe(200);
    expect(simLogs.json().total).toBeGreaterThanOrEqual(1);
    expect(simLogs.json().items[0].accountName).toContain('Nick E2E Alpha');

    // Xuất Excel với đúng bộ lọc status=HANDOFF&includeSimulation=true -> chỉ chứa dòng HANDOFF
    const expRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/logs/export?includeSimulation=true&status=HANDOFF',
      headers: { authorization: authHeader },
    });
    expect(expRes.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(expRes.rawPayload as any);
    const sheet = wb.getWorksheet('Bot Activity Logs');
    expect(sheet).toBeDefined();
    expect(sheet!.rowCount).toBeGreaterThanOrEqual(2);
    for (let r = 2; r <= sheet!.rowCount; r++) {
      expect(sheet!.getRow(r).getCell(9).value).toBe('HANDOFF');
    }

    const cleanupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auto-reply/logs/cleanup',
      headers: { authorization: authHeader },
    });
    expect(cleanupRes.statusCode).toBe(200);
    expect(typeof cleanupRes.json().deleted).toBe('number');

    const statsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auto-reply/stats',
      headers: { authorization: authHeader },
    });
    expect(statsRes.statusCode).toBe(200);
    const st = statsRes.json();
    expect(st.summary.totalAccounts).toBe(2);
    expect(st.summary.activeBots).toBe(2);
    expect(st.byAccount).toHaveLength(2);
  });
});
