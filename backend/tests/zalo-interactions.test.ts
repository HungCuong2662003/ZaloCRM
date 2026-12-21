import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config/index.js';
import { prisma } from '../src/shared/database/prisma-client.js';
import { upsertCrawledMembersBatch } from '../src/modules/interactions/member-dedupe-service.js';
import {
  buildMemberWhere,
  executeCampaignRun,
  runCampaignPreflight,
  type ZaloActionAdapter,
} from '../src/modules/interactions/interaction-campaign-service.js';
import { sanitizeErrorText } from '../src/modules/interactions/interaction-sanitize.js';

const hasRealDb = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost:5432/test'),
);

describe.skipIf(!hasRealDb)('Zalo Interaction Management Module (PostgreSQL + API)', () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const accountAId = randomUUID();
  const accountBId = randomUUID();
  const backupFilesToCleanup: string[] = [];

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: orgId, name: 'Test Org Interactions' },
    });
    await prisma.user.create({
      data: {
        id: userId,
        orgId,
        email: `inter-${orgId.slice(0, 8)}@test.local`,
        passwordHash: 'hash',
        fullName: 'Interaction Tester',
        role: 'owner',
      },
    });
    await prisma.zaloAccount.createMany({
      data: [
        { id: accountAId, orgId, ownerUserId: userId, zaloUid: `ia-${orgId.slice(0, 6)}`, displayName: 'Nick Test A', status: 'connected' },
        { id: accountBId, orgId, ownerUserId: userId, zaloUid: `ib-${orgId.slice(0, 6)}`, displayName: 'Nick Test B', status: 'connected' },
      ],
    });

    await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountAId,
      group: { groupId: 'g-int-1', name: 'Nhóm Khách Hàng VIP', totalMembers: 5 },
      members: [
        { zaloUid: 'u-consented-1', displayName: 'Khách Đồng Ý 1', phone: '0911000001', isFriend: false },
        { zaloUid: 'u-consented-2', displayName: 'Khách Đồng Ý 2', phone: '0911000002', isFriend: true },
        { zaloUid: 'u-not-consented', displayName: 'Khách Chưa Đồng Ý', isFriend: false },
        { zaloUid: 'u-opt-out', displayName: 'Khách Từ Chối', isFriend: false },
        { zaloUid: 'u-fail-target', displayName: 'Khách Gây Lỗi', isFriend: false },
      ],
    });

    await prisma.zaloMemberProfile.updateMany({
      where: { orgId, zaloUid: { in: ['u-consented-1', 'u-consented-2', 'u-fail-target'] } },
      data: { consentStatus: 'consented', consentUpdatedAt: new Date() },
    });
    await prisma.zaloMemberProfile.update({
      where: { orgId_zaloUid: { orgId, zaloUid: 'u-opt-out' } },
      data: { consentStatus: 'opt_out', consentUpdatedAt: new Date() },
    });
    await prisma.zaloExclusionEntry.create({
      data: { orgId, zaloUid: 'u-opt-out', reason: 'Từ chối nhận tin', source: 'opt_out' },
    });
  });

  afterAll(async () => {
    const backupDir = path.resolve(process.cwd(), '../data/backups');
    for (const file of backupFilesToCleanup) {
      await rm(path.join(backupDir, file), { force: true }).catch(() => {});
    }
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
  });

  it('không ghi mật khẩu/cookie/token vào log và kiểm tra sanitizeErrorText', () => {
    const sanitized = sanitizeErrorText(
      'Auth failed cookie=secret_session_cookie_123 token=eyJhbGci password=mysecret Bearer abcdef123',
    );
    expect(sanitized).not.toContain('secret_session_cookie_123');
    expect(sanitized).not.toContain('eyJhbGci');
    expect(sanitized).not.toContain('mysecret');
    expect(sanitized).not.toContain('abcdef123');
    expect(sanitized).toContain('[REDACTED]');
  });

  it('chống trùng lịch sử giữa Nick A và Nick B, quản lý kết bạn & nhắn tin độc lập, chặn opt-out / not_consented / manual friend', async () => {
    const sentCalls: Array<{ accountId: string; uid: string }> = [];
    const mockAdapter: ZaloActionAdapter = {
      async sendMessage(accountId, recipientUid) {
        if (recipientUid === 'u-fail-target') {
          return {
            ok: false,
            errorCode: 'ERR_BLOCKED',
            errorMessage: 'Blocked by recipient cookie=raw_cookie_leak_999',
          };
        }
        sentCalls.push({ accountId, uid: recipientUid });
        return { ok: true, detail: 'Delivered via mock API' };
      },
      async sendFriendRequest() {
        return { ok: true };
      },
    };

    // Chiến dịch 1 dùng Nick A chạy nhắn tin
    const camp1 = await prisma.zaloInteractionCampaign.create({
      data: {
        orgId,
        name: 'Campaign Nick A',
        actionType: 'message',
        sourceGroupIds: ['g-int-1'],
        accountIds: [accountAId],
        targetFilters: {},
        messageTemplate: 'Xin chào {{name}}',
        maxContacts: 10,
        delayMinSec: 5,
        delayMaxSec: 5,
        requireManualFriendConfirm: true,
        allowAutoFriendApi: false,
      },
    });

    const pre1 = await runCampaignPreflight(orgId, camp1.id);
    expect(pre1?.ready).toBe(true);
    expect(pre1?.preview.eligibleCount).toBe(3);
    expect(pre1?.preview.notConsentedCount).toBe(1);
    expect(pre1?.preview.optOutCount).toBe(1);

    const done1 = await executeCampaignRun(camp1.id, mockAdapter, { skipDelays: true });
    expect(done1?.state).toBe('completed');
    expect(done1?.successCount).toBe(2); // u-consented-1, u-consented-2
    expect(done1?.failedCount).toBe(1); // u-fail-target
    expect(done1?.notConsentedCount).toBe(1);
    expect(done1?.optOutCount).toBe(1);

    // Đảm bảo u-fail-target không chứa cookie rò rỉ trong log
    const failLog = await prisma.zaloInteractionLog.findFirstOrThrow({
      where: { orgId, campaignId: camp1.id, recipientUid: 'u-fail-target' },
    });
    expect(failLog.status).toBe('FAILED');
    expect(failLog.errorMessage).not.toContain('raw_cookie_leak_999');

    // Trạng thái nhắn tin & kết bạn độc lập: u-consented-1 đã nhắn nhưng friendStatus vẫn là not_friend
    const u1AfterMsg = await prisma.zaloMemberProfile.findUniqueOrThrow({
      where: { orgId_zaloUid: { orgId, zaloUid: 'u-consented-1' } },
    });
    expect(u1AfterMsg.messageStatus).toBe('sent');
    expect(u1AfterMsg.friendStatus).toBe('not_friend');

    // Chiến dịch 2 dùng Nick B chạy lại trên cùng tập đối tượng -> u-consented-1 & u-consented-2 PHẢI bị SKIPPED (chống trùng liên tài khoản!)
    const camp2 = await prisma.zaloInteractionCampaign.create({
      data: {
        orgId,
        name: 'Campaign Nick B Anti-Dup',
        actionType: 'message',
        sourceGroupIds: ['g-int-1'],
        accountIds: [accountBId],
        targetFilters: {},
        messageTemplate: 'Tin từ Nick B cho {{name}}',
        maxContacts: 10,
        delayMinSec: 5,
        delayMaxSec: 5,
      },
    });
    const done2 = await executeCampaignRun(camp2.id, mockAdapter, { skipDelays: true });
    expect(done2?.state).toBe('completed');
    expect(done2?.successCount).toBe(0);
    expect(sentCalls.filter((c) => c.accountId === accountBId)).toHaveLength(0);

    // Chiến dịch 3 chạy kết bạn với chế độ requireManualFriendConfirm = true -> phải đánh dấu MANUAL_REQUIRED chứ không tự gọi API kết bạn
    const camp3 = await prisma.zaloInteractionCampaign.create({
      data: {
        orgId,
        name: 'Campaign Friend Manual Confirm',
        actionType: 'friend_request',
        sourceGroupIds: ['g-int-1'],
        accountIds: [accountBId],
        targetFilters: { preset: 'not_friend' },
        requireManualFriendConfirm: true,
        allowAutoFriendApi: false,
        maxContacts: 10,
      },
    });
    const done3 = await executeCampaignRun(camp3.id, mockAdapter, { skipDelays: true });
    expect(done3?.manualRequiredCount).toBe(2); // u-consented-1 và u-fail-target chưa là bạn

    const u1AfterFriend = await prisma.zaloMemberProfile.findUniqueOrThrow({
      where: { orgId_zaloUid: { orgId, zaloUid: 'u-consented-1' } },
    });
    expect(u1AfterFriend.friendStatus).toBe('manual_required');
    expect(u1AfterFriend.messageStatus).toBe('sent'); // Không ảnh hưởng trạng thái nhắn tin!
  });

  it('kiểm tra tạm dừng / lưu DB / tiếp tục không lặp lại và kiểm tra API routes + filters + KPI + Backup/Restore', async () => {
    const adapterCalls: string[] = [];
    let shouldPauseMidRun = true;
    let campIdRef = '';
    const mockAdapter: ZaloActionAdapter = {
      async sendMessage(_accountId, recipientUid) {
        adapterCalls.push(recipientUid);
        if (shouldPauseMidRun && campIdRef) {
          shouldPauseMidRun = false;
          await prisma.zaloInteractionCampaign.update({
            where: { id: campIdRef },
            data: { state: 'paused', pausedAt: new Date() },
          });
        }
        return { ok: true };
      },
      async sendFriendRequest() {
        return { ok: true };
      },
    };

    // Tạo thêm 2 thành viên đồng ý để test pause -> resume giữa chừng
    await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountAId,
      group: { groupId: 'g-int-2', name: 'Nhóm Tạm Dừng' },
      members: [
        { zaloUid: 'u-pause-1', displayName: 'Pause Target 1' },
        { zaloUid: 'u-pause-2', displayName: 'Pause Target 2' },
      ],
    });
    await prisma.zaloMemberProfile.updateMany({
      where: { orgId, zaloUid: { in: ['u-pause-1', 'u-pause-2'] } },
      data: { consentStatus: 'consented' },
    });

    const camp = await prisma.zaloInteractionCampaign.create({
      data: {
        orgId,
        name: 'Pause Resume Test',
        actionType: 'message',
        sourceGroupIds: ['g-int-2'],
        accountIds: [accountAId],
        targetFilters: {},
        messageTemplate: 'Hello {{name}}',
        maxContacts: 10,
      },
    });
    campIdRef = camp.id;

    // Bắt đầu chạy -> sau mục tiêu đầu tiên bị bấm Tạm dừng -> dừng ngay tại cursorIndex = 1
    const pausedRun = await executeCampaignRun(camp.id, mockAdapter, { skipDelays: true });
    expect(pausedRun?.state).toBe('paused');
    expect(pausedRun?.cursorIndex).toBe(1);
    expect(adapterCalls).toEqual(['u-pause-1']);

    // Mở lại từ DB (resume) -> chỉ xử lý tiếp mục tiêu thứ 2 (không gửi trùng u-pause-1)
    await prisma.zaloInteractionCampaign.update({
      where: { id: camp.id },
      data: { state: 'running' },
    });
    const resumedRun = await executeCampaignRun(camp.id, mockAdapter, { skipDelays: true });
    expect(resumedRun?.state).toBe('completed');
    expect(adapterCalls).toEqual(['u-pause-1', 'u-pause-2']);
    expect(resumedRun?.cursorIndex).toBe(2);

    // Kiểm tra bộ lọc kết hợp trực tiếp
    const messagedCount = await prisma.zaloMemberProfile.count({
      where: buildMemberWhere(orgId, { preset: 'messaged', sourceGroupId: 'g-int-1' }),
    });
    expect(messagedCount).toBe(2);

    // Test toàn bộ REST routes qua Fastify inject + Excel export + Stats + Backup/Restore
    vi.doMock('../src/modules/auth/auth-middleware.js', () => ({
      authMiddleware: async (req: any) => {
        req.user = { id: userId, orgId, role: 'owner', email: 'test@local' };
      },
    }));
    const { interactionRoutes } = await import('../src/modules/interactions/interaction-routes.js');
    const app = Fastify({ logger: false });
    await app.register(interactionRoutes);

    const membersRes = await app.inject({
      method: 'GET',
      url: '/api/v1/interactions/members?preset=messaged&sourceGroupId=g-int-1',
    });
    expect(membersRes.statusCode).toBe(200);
    const membersBody = JSON.parse(membersRes.body);
    expect(membersBody.total).toBe(2);

    const statsRes = await app.inject({ method: 'GET', url: '/api/v1/interactions/stats' });
    expect(statsRes.statusCode).toBe(200);
    const statsBody = JSON.parse(statsRes.body);
    expect(statsBody.kpis.uniqueMembers).toBe(7);
    expect(statsBody.kpis.messaged).toBe(4);

    const accountsRes = await app.inject({ method: 'GET', url: '/api/v1/interactions/accounts' });
    expect(accountsRes.statusCode).toBe(200);
    expect(JSON.parse(accountsRes.body).accounts).toHaveLength(2);

    const xlsxMembers = await app.inject({ method: 'GET', url: '/api/v1/interactions/members/export.xlsx' });
    expect(xlsxMembers.statusCode).toBe(200);
    expect(xlsxMembers.headers['content-type']).toContain('spreadsheetml.sheet');

    const xlsxLogs = await app.inject({ method: 'GET', url: '/api/v1/interactions/logs/export.xlsx' });
    expect(xlsxLogs.statusCode).toBe(200);

    const backupRes = await app.inject({ method: 'POST', url: '/api/v1/interactions/backup' });
    expect(backupRes.statusCode).toBe(200);
    const backupFile = JSON.parse(backupRes.body).backup.filename as string;
    backupFilesToCleanup.push(backupFile);

    const restoreRes = await app.inject({
      method: 'POST',
      url: '/api/v1/interactions/restore',
      payload: { filename: backupFile },
    });
    expect(restoreRes.statusCode).toBe(200);

    // Thành viên đã bị crawl trước đó (u-pause-1), sau này mới đăng nhập thành Nick C -> lập tức bị ẩn & chặn khỏi chiến dịch/thống kê
    await prisma.zaloAccount.create({
      data: {
        orgId,
        ownerUserId: userId,
        zaloUid: 'u-pause-1',
        displayName: 'Nick C Mới Đăng Nhập',
        status: 'connected',
      },
    });

    const membersAfterLogin = await app.inject({
      method: 'GET',
      url: '/api/v1/interactions/members?q=u-pause-1',
    });
    expect(membersAfterLogin.statusCode).toBe(200);
    expect(JSON.parse(membersAfterLogin.body).total).toBe(0);

    const statsAfterLogin = await app.inject({ method: 'GET', url: '/api/v1/interactions/stats' });
    expect(JSON.parse(statsAfterLogin.body).kpis.uniqueMembers).toBe(6);

    await app.close();
  });

  it('hỗ trợ gửi ảnh đính kèm đã lưu trong kho ảnh cho chiến dịch (kèm chữ và chỉ ảnh)', async () => {
    const mediaRelPath = `media/test-${orgId.slice(0, 8)}.webp`;
    const mediaAbsPath = path.resolve(config.uploadDir, mediaRelPath);
    await mkdir(path.dirname(mediaAbsPath), { recursive: true });
    await writeFile(mediaAbsPath, Buffer.from('RIFFfakewebp', 'utf8'));

    try {
      await upsertCrawledMembersBatch({
        orgId,
        zaloAccountId: accountAId,
        group: { groupId: 'g-img-test', name: 'Nhóm Test Ảnh' },
        members: [{ zaloUid: 'u-img-only-1', displayName: 'Khách Ảnh 1' }],
      });
      await prisma.zaloMemberProfile.update({
        where: { orgId_zaloUid: { orgId, zaloUid: 'u-img-only-1' } },
        data: { consentStatus: 'consented' },
      });

      const recorded: Array<{ uid: string; message: string; imagePaths: string[] }> = [];
      const imageAdapter: ZaloActionAdapter = {
        async sendMessage(_accountId, recipientUid, message, imagePaths = []) {
          recorded.push({ uid: recipientUid, message, imagePaths });
          return { ok: true, detail: `sent ${imagePaths.length} images` };
        },
        async sendFriendRequest() {
          return { ok: true };
        },
      };

      const camp = await prisma.zaloInteractionCampaign.create({
        data: {
          orgId,
          name: 'Image Only Campaign',
          actionType: 'message',
          sourceGroupIds: ['g-img-test'],
          accountIds: [accountAId],
          targetFilters: {},
          messageTemplate: '',
          imageAttachments: [
            { name: 'promo.webp', mimeType: 'image/webp', path: mediaRelPath, size: 12 },
          ],
          maxContacts: 5,
        },
      });

      const preflight = await runCampaignPreflight(orgId, camp.id);
      expect(preflight?.ready).toBe(true);

      const done = await executeCampaignRun(camp.id, imageAdapter, { skipDelays: true });
      expect(done?.state).toBe('completed');
      expect(done?.successCount).toBe(1);
      expect(recorded).toHaveLength(1);
      expect(recorded[0].uid).toBe('u-img-only-1');
      expect(recorded[0].imagePaths).toHaveLength(1);
      expect(path.resolve(recorded[0].imagePaths[0])).toBe(mediaAbsPath);
    } finally {
      await rm(mediaAbsPath, { force: true }).catch(() => {});
    }
  });
});
