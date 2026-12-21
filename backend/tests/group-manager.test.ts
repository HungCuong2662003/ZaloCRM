import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config/index.js';
import { prisma } from '../src/shared/database/prisma-client.js';
import { syncAccountsGroups } from '../src/modules/group-manager/group-sync-service.js';
import { executeGroupBatchJob } from '../src/modules/group-manager/group-batch-service.js';
import {
  executeGroupBroadcast,
  previewGroupBroadcast,
} from '../src/modules/group-manager/group-broadcast-service.js';
import {
  computeAnnouncementHash,
  type GroupManagerAdapter,
} from '../src/modules/group-manager/group-manager-types.js';

const hasRealDb = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost:5432/test'),
);

describe.skipIf(!hasRealDb)('Module Quản lý nhóm Zalo & Gửi thông báo nhóm (PostgreSQL)', () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const nickAUid = `ga-${orgId.slice(0, 6)}`;
  const nickBUid = `gb-${orgId.slice(0, 6)}`;
  const accountAId = randomUUID();
  const accountBId = randomUUID();
  const sharedLockedGroupId = 'grp-shared-locked-1';
  const openGroupId = 'grp-open-2';
  const unselectedGroupId = 'grp-untouched-3';

  beforeAll(async () => {
    await prisma.organization.create({ data: { id: orgId, name: 'Test Group Manager Org' } });
    await prisma.user.create({
      data: {
        id: userId,
        orgId,
        email: `gm-${orgId.slice(0, 8)}@test.local`,
        passwordHash: 'hash',
        fullName: 'Group Manager Tester',
        role: 'owner',
      },
    });
    await prisma.zaloAccount.createMany({
      data: [
        { id: accountAId, orgId, ownerUserId: userId, zaloUid: nickAUid, displayName: 'Nick Phó Nhóm A', status: 'connected' },
        { id: accountBId, orgId, ownerUserId: userId, zaloUid: nickBUid, displayName: 'Nick Thành Viên B', status: 'connected' },
      ],
    });
    // Có sẵn dữ liệu crawl cũ ở grp-shared-locked-1 -> kiểm tra đồng bộ không làm mất lastCrawledAt
    await prisma.zaloSourceGroup.create({
      data: {
        orgId,
        groupId: sharedLockedGroupId,
        name: 'Nhóm Chung Đã Crawl',
        totalMembers: 120,
        lastCrawledAt: new Date('2026-12-17T10:00:00Z'),
      },
    });
  });

  afterAll(async () => {
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
  });

  it('đồng bộ đa tài khoản không trùng nhóm, lưu quyền & thông báo riêng từng tài khoản và bảo toàn lịch sử crawl', async () => {
    let sentAnyMessage = false;
    const mockAdapter: GroupManagerAdapter = {
      async getAllGroups(accountId) {
        if (accountId === accountAId) {
          return { gridVerMap: { [sharedLockedGroupId]: 'v1', [openGroupId]: 'v1' } };
        }
        return { gridVerMap: { [sharedLockedGroupId]: 'v1', [unselectedGroupId]: 'v1' } };
      },
      async getGroupInfo(_accountId, groupIds) {
        const ids = Array.isArray(groupIds) ? groupIds : [groupIds];
        const map: Record<string, any> = {};
        for (const id of ids) {
          if (id === sharedLockedGroupId) {
            map[id] = {
              groupId: id,
              name: 'Nhóm Chung Khóa Chat',
              avt: 'https://cdn.example/g1.jpg',
              totalMember: 250,
              creatorId: 'external-owner',
              adminIds: [nickAUid], // Nick A là Phó nhóm -> được nhắn, Nick B là Thành viên -> bị khóa
              setting: { lockSendMsg: 1 },
            };
          } else if (id === openGroupId) {
            map[id] = {
              groupId: id,
              name: 'Nhóm Mở Thảo Luận',
              totalMember: 85,
              creatorId: nickAUid, // Nick A là Trưởng nhóm
              adminIds: [],
              setting: { lockSendMsg: 0 },
            };
          } else if (id === unselectedGroupId) {
            map[id] = {
              groupId: id,
              name: 'Nhóm Không Chọn',
              totalMember: 40,
              creatorId: 'external-owner',
              adminIds: [],
              setting: { lockSendMsg: 0 },
            };
          }
        }
        return { gridInfoMap: map };
      },
      async getMute(accountId) {
        // Nick A bật thông báo cả 2 nhóm; Nick B tắt thông báo nhóm sharedLockedGroupId
        return {
          groupChatEntries: accountId === accountBId ? [{ id: sharedLockedGroupId, duration: -1, muteMode: 1 }] : [],
        };
      },
      async setMute() { return ''; },
      async leaveGroup() { return { memberError: [] }; },
      async sendMessage() { sentAnyMessage = true; return { ok: true }; },
      async sendImage() { sentAnyMessage = true; return { ok: true }; },
      async sendFile() { sentAnyMessage = true; return { ok: true }; },
    };

    const sync1 = await syncAccountsGroups(orgId, [accountAId, accountBId], mockAdapter);
    expect(sync1.totalSynced).toBe(4);
    // Đồng bộ lần 2 không được sinh trùng dòng
    const sync2 = await syncAccountsGroups(orgId, [accountAId, accountBId], mockAdapter);
    expect(sync2.totalSynced).toBe(4);
    expect(sentAnyMessage).toBe(false); // Kiểm tra quyền nhắn tin TUYỆT ĐỐI không gửi tin nhắn thử

    const sourceGroups = await prisma.zaloSourceGroup.findMany({ where: { orgId, groupId: sharedLockedGroupId } });
    expect(sourceGroups).toHaveLength(1);
    expect(sourceGroups[0].lastCrawledAt).not.toBeNull(); // Bảo toàn lịch sử crawl cũ!

    const linkA = await prisma.zaloAccountGroup.findUniqueOrThrow({
      where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountAId, groupId: sharedLockedGroupId } },
    });
    const linkB = await prisma.zaloAccountGroup.findUniqueOrThrow({
      where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountBId, groupId: sharedLockedGroupId } },
    });

    expect(linkA.role).toBe('deputy');
    expect(linkA.messagePermission).toBe('allowed');
    expect(linkA.notificationStatus).toBe('enabled');

    expect(linkB.role).toBe('member');
    expect(linkB.messagePermission).toBe('restricted');
    expect(linkB.notificationStatus).toBe('muted');
  });

  it('thao tác hàng loạt rời nhóm / tắt-bật thông báo / kiểm tra quyền chỉ tác động nhóm & nick được chọn, bảo toàn hồ sơ nhóm', async () => {
    const linkBShared = await prisma.zaloAccountGroup.findUniqueOrThrow({
      where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountBId, groupId: sharedLockedGroupId } },
    });
    const linkAShared = await prisma.zaloAccountGroup.findUniqueOrThrow({
      where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountAId, groupId: sharedLockedGroupId } },
    });
    const linkBUntouched = await prisma.zaloAccountGroup.findUniqueOrThrow({
      where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountBId, groupId: unselectedGroupId } },
    });

    const leaveCalls: Array<{ accountId: string; groupId: string }> = [];
    const muteCalls: Array<{ accountId: string; groupId: string; muted: boolean }> = [];
    const spyAdapter: GroupManagerAdapter = {
      async getAllGroups() { return { gridVerMap: {} }; },
      async getGroupInfo() { return { gridInfoMap: {} }; },
      async getMute() { return { groupChatEntries: [] }; },
      async setMute(accountId, groupId, muted) {
        muteCalls.push({ accountId, groupId, muted });
        return '';
      },
      async leaveGroup(accountId, groupId) {
        leaveCalls.push({ accountId, groupId });
        return { memberError: [] };
      },
      async sendMessage() { return { ok: true }; },
      async sendImage() { return { ok: true }; },
      async sendFile() { return { ok: true }; },
    };

    // 1. Nick B rời nhóm chung -> Nick A vẫn còn nguyên, hồ sơ ZaloSourceGroup KHÔNG bị xóa, nhóm chưa chọn giữ nguyên
    const leaveJob = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType: 'leave',
        targetAccountGroupIds: [linkBShared.id],
        accountIds: [accountBId],
        totalCount: 1,
      },
    });
    const leaveDone = await executeGroupBatchJob(leaveJob.id, spyAdapter, { skipDelays: true });
    expect(leaveDone?.state).toBe('completed');
    expect(leaveDone?.successCount).toBe(1);
    expect(leaveCalls).toEqual([{ accountId: accountBId, groupId: sharedLockedGroupId }]);

    const afterLinkB = await prisma.zaloAccountGroup.findUniqueOrThrow({ where: { id: linkBShared.id } });
    const afterLinkA = await prisma.zaloAccountGroup.findUniqueOrThrow({ where: { id: linkAShared.id } });
    const afterUntouched = await prisma.zaloAccountGroup.findUniqueOrThrow({ where: { id: linkBUntouched.id } });
    const preservedGroup = await prisma.zaloSourceGroup.findUnique({ where: { orgId_groupId: { orgId, groupId: sharedLockedGroupId } } });

    expect(afterLinkB.membershipStatus).toBe('left');
    expect(afterLinkA.membershipStatus).toBe('active');
    expect(afterUntouched.membershipStatus).toBe('active');
    expect(preservedGroup).not.toBeNull();

    // 2. Nick A tắt thông báo trên grp-shared-locked-1
    const muteJob = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType: 'mute',
        targetAccountGroupIds: [linkAShared.id],
        accountIds: [accountAId],
        totalCount: 1,
      },
    });
    const muteDone = await executeGroupBatchJob(muteJob.id, spyAdapter, { skipDelays: true });
    expect(muteDone?.successCount).toBe(1);
    expect(muteCalls).toEqual([{ accountId: accountAId, groupId: sharedLockedGroupId, muted: true }]);

    const afterMuteA = await prisma.zaloAccountGroup.findUniqueOrThrow({ where: { id: linkAShared.id } });
    expect(afterMuteA.notificationStatus).toBe('muted');

    // 3. Tự động tạm dừng nếu Zalo trả lỗi giới hạn request (code 221)
    const rateLimitAdapter: GroupManagerAdapter = {
      ...spyAdapter,
      async setMute() {
        const e: any = new Error('Vượt quá số request cho phép');
        e.code = 221;
        throw e;
      },
    };
    const rlJob = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType: 'unmute',
        targetAccountGroupIds: [linkAShared.id],
        accountIds: [accountAId],
        totalCount: 1,
      },
    });
    const rlPaused = await executeGroupBatchJob(rlJob.id, rateLimitAdapter, { skipDelays: true });
    expect(rlPaused?.state).toBe('paused');
    expect(rlPaused?.failedCount).toBe(1);
    expect(rlPaused?.lastError).toContain('tạm dừng');

    // 4. Tự động chờ & retry khi chạm burst limit nội bộ SDK ("Quá nhanh (>5 group_admin/60s)")
    await prisma.zaloAccountGroup.update({
      where: { id: linkBShared.id },
      data: { membershipStatus: 'active', leftAt: null },
    });
    let burstAttempts = 0;
    const burstRetryAdapter: GroupManagerAdapter = {
      ...spyAdapter,
      async leaveGroup() {
        burstAttempts += 1;
        if (burstAttempts <= 2) {
          throw new Error('Quá nhanh (>5 group_admin/60s)');
        }
        return { ok: true };
      },
    };
    const burstJob = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType: 'leave',
        targetAccountGroupIds: [linkBShared.id],
        accountIds: [accountBId],
        totalCount: 1,
      },
    });
    const burstDone = await executeGroupBatchJob(burstJob.id, burstRetryAdapter, {
      skipDelays: true,
      retryBurstOnSkipDelays: true,
    });
    expect(burstAttempts).toBe(3);
    expect(burstDone?.state).toBe('completed');
    expect(burstDone?.successCount).toBe(1);
    expect(burstDone?.failedCount).toBe(0);
    const afterBurstB = await prisma.zaloAccountGroup.findUniqueOrThrow({ where: { id: linkBShared.id } });
    expect(afterBurstB.membershipStatus).toBe('left');

    // 5. Tự động tạm dừng ngay khi chạm giới hạn ngày ("Đã đạt giới hạn 50 group_admin/ngày")
    await prisma.zaloAccountGroup.update({
      where: { id: linkBShared.id },
      data: { membershipStatus: 'active', leftAt: null },
    });
    const dailyLimitAdapter: GroupManagerAdapter = {
      ...spyAdapter,
      async leaveGroup() {
        throw new Error('Đã đạt giới hạn 50 group_admin/ngày');
      },
    };
    const dailyJob = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType: 'leave',
        targetAccountGroupIds: [linkBShared.id, linkBUntouched.id],
        accountIds: [accountBId],
        totalCount: 2,
      },
    });
    const dailyPaused = await executeGroupBatchJob(dailyJob.id, dailyLimitAdapter, { skipDelays: true });
    expect(dailyPaused?.state).toBe('paused');
    expect(dailyPaused?.processedCount).toBe(1);
    expect(dailyPaused?.failedCount).toBe(1);
    expect(dailyPaused?.lastError).toContain('tạm dừng');
    expect(dailyPaused?.lastError).toContain('Giới hạn SDK');
  });

  it('Section X: gửi tin nhóm (chỉ gửi nhóm đồng ý + được phép nhắn, lọc trùng đa nick & chống trùng thông báo, đính kèm ảnh/tệp, API + Excel)', async () => {
    const mediaDir = path.resolve(config.uploadDir, 'media');
    const imgRel = `media/gm-test-${orgId.slice(0, 6)}.webp`;
    const fileRel = `media/gm-doc-${orgId.slice(0, 6)}.pdf`;
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.resolve(config.uploadDir, imgRel), Buffer.from('imgbytes'));
    await writeFile(path.resolve(config.uploadDir, fileRel), Buffer.from('%PDF-1.4 test'));

    try {
      // Tạo link Nick B vào openGroupId để test lọc trùng cross-account khi cùng chọn cả Nick A & Nick B trên 1 nhóm
      const openGroupSource = await prisma.zaloSourceGroup.findUniqueOrThrow({
        where: { orgId_groupId: { orgId, groupId: openGroupId } },
      });
      const linkBOpen = await prisma.zaloAccountGroup.create({
        data: {
          orgId,
          zaloAccountId: accountBId,
          sourceGroupId: openGroupSource.id,
          groupId: openGroupId,
          role: 'member',
          messagePermission: 'allowed',
          notificationStatus: 'enabled',
          membershipStatus: 'active',
          notifyConsent: 'consented',
        },
      });
      const linkAOpen = await prisma.zaloAccountGroup.findUniqueOrThrow({
        where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountAId, groupId: openGroupId } },
      });
      const linkAShared = await prisma.zaloAccountGroup.findUniqueOrThrow({
        where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: accountAId, groupId: sharedLockedGroupId } },
      });
      // Đánh dấu linkAOpen = consented, còn linkAShared giữ not_consented -> phải bị loại khi preview/gửi!
      await prisma.zaloAccountGroup.update({
        where: { id: linkAOpen.id },
        data: { notifyConsent: 'consented' },
      });

      const images = [{ name: 'banner.webp', mimeType: 'image/webp', path: imgRel, size: 8 }];
      const files = [{ name: 'brochure.pdf', mimeType: 'application/pdf', path: fileRel, size: 13 }];
      const msg = 'Chào {{group_name}}, gửi thông báo mới!';

      const preview = await previewGroupBroadcast(orgId, {
        accountIds: [accountAId, accountBId],
        targetAccountGroupIds: [linkAOpen.id, linkBOpen.id, linkAShared.id],
        messageTemplate: msg,
        imageAttachments: images,
        fileAttachments: files,
      });

      expect(preview.totalSelected).toBe(3);
      expect(preview.eligibleCount).toBe(1); // openGroupId chỉ gửi 1 lần qua Nick A (owner), bỏ trùng Nick B & bỏ linkAShared chưa đồng ý!
      expect(preview.counts.duplicateGroup).toBe(1);
      expect(preview.counts.notConsented).toBe(1);
      expect(preview.eligibleItems[0].zaloAccountId).toBe(accountAId);

      const imageDispatches: Array<{ groupId: string; paths: string[]; caption: string }> = [];
      const fileDispatches: Array<{ groupId: string; paths: string[] }> = [];
      const sendAdapter: GroupManagerAdapter = {
        async getAllGroups() { return { gridVerMap: {} }; },
        async getGroupInfo() { return { gridInfoMap: {} }; },
        async getMute() { return { groupChatEntries: [] }; },
        async setMute() { return ''; },
        async leaveGroup() { return {}; },
        async sendMessage() { return { ok: true }; },
        async sendImage(_acctId, groupId, imagePaths, caption) {
          imageDispatches.push({ groupId, paths: imagePaths, caption });
          return { ok: true, detail: 'img ok' };
        },
        async sendFile(_acctId, groupId, filePaths) {
          fileDispatches.push({ groupId, paths: filePaths });
          return { ok: true, detail: 'file ok' };
        },
      };

      const hash = computeAnnouncementHash(msg, images, files);
      const camp1 = await prisma.zaloGroupBroadcastCampaign.create({
        data: {
          orgId,
          name: 'Thông báo ra mắt sản phẩm',
          accountIds: [accountAId, accountBId],
          targetAccountGroupIds: [linkAOpen.id, linkBOpen.id, linkAShared.id],
          messageTemplate: msg,
          imageAttachments: images,
          fileAttachments: files,
          announcementHash: hash,
          scheduleMode: 'immediate',
        },
      });

      const done = await executeGroupBroadcast(camp1.id, sendAdapter, { skipDelays: true });
      expect(done?.state).toBe('completed');
      expect(done?.successCount).toBe(1);
      expect(imageDispatches).toHaveLength(1);
      expect(imageDispatches[0].caption).toContain('Nhóm Mở Thảo Luận');
      expect(fileDispatches).toHaveLength(1);

      // Kiểm tra chống gửi trùng cùng một thông báo ở chiến dịch thứ 2
      const previewDup = await previewGroupBroadcast(orgId, {
        accountIds: [accountAId],
        targetAccountGroupIds: [linkAOpen.id],
        messageTemplate: msg,
        imageAttachments: images,
        fileAttachments: files,
      });
      expect(previewDup.eligibleCount).toBe(0);
      expect(previewDup.counts.duplicateAnnouncement).toBe(1);

      // Kiểm tra toàn bộ REST endpoints + xuất Excel + KPI
      vi.doMock('../src/modules/auth/auth-middleware.js', () => ({
        authMiddleware: async (req: any) => {
          req.user = { id: userId, orgId, role: 'owner', email: 'gm@test.local' };
        },
      }));
      const { groupManagerRoutes } = await import('../src/modules/group-manager/group-manager-routes.js');
      const app = Fastify({ logger: false });
      await app.register(groupManagerRoutes);

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/v1/group-manager/groups?messagePermission=allowed',
      });
      expect(listRes.statusCode).toBe(200);
      expect(JSON.parse(listRes.body).items.length).toBeGreaterThanOrEqual(2);

      const statsRes = await app.inject({ method: 'GET', url: '/api/v1/group-manager/stats' });
      expect(statsRes.statusCode).toBe(200);
      const stats = JSON.parse(statsRes.body);
      expect(stats.kpis.uniqueGroups).toBe(3);

      const xlsxGroups = await app.inject({ method: 'GET', url: '/api/v1/group-manager/groups/export.xlsx' });
      expect(xlsxGroups.statusCode).toBe(200);
      expect(xlsxGroups.headers['content-type']).toContain('spreadsheetml.sheet');

      const xlsxBroadcast = await app.inject({ method: 'GET', url: '/api/v1/group-manager/broadcast-logs/export.xlsx' });
      expect(xlsxBroadcast.statusCode).toBe(200);

      // Rời nhóm qua API thiếu confirmed=true phải bị chặn 400
      const rejectLeave = await app.inject({
        method: 'POST',
        url: '/api/v1/group-manager/batch-jobs',
        payload: { actionType: 'leave', accountGroupIds: [linkAOpen.id], confirmed: false },
      });
      expect(rejectLeave.statusCode).toBe(400);

      await app.close();
    } finally {
      await rm(path.resolve(config.uploadDir, imgRel), { force: true }).catch(() => {});
      await rm(path.resolve(config.uploadDir, fileRel), { force: true }).catch(() => {});
    }
  });
});
