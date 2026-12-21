import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/shared/database/prisma-client.js';
import {
  auditAndMergeDuplicates,
  syncLegacyGroupMembers,
  upsertCrawledMembersBatch,
} from '../src/modules/interactions/member-dedupe-service.js';

const hasRealDb = Boolean(
  process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost:5432/test'),
);

describe.skipIf(!hasRealDb)('Crawl Deduplication & Unique UID (PostgreSQL)', () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const accountAId = randomUUID();
  const accountBId = randomUUID();
  const createdBackupFiles: string[] = [];

  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: orgId, name: 'Test Org Dedupe' },
    });
    await prisma.user.create({
      data: {
        id: userId,
        orgId,
        email: `dedupe-${orgId.slice(0, 8)}@test.local`,
        passwordHash: 'hash',
        fullName: 'Test User',
        role: 'owner',
      },
    });
    await prisma.zaloAccount.createMany({
      data: [
        { id: accountAId, orgId, ownerUserId: userId, zaloUid: `acc-a-${orgId.slice(0, 6)}`, displayName: 'Nick A', status: 'connected' },
        { id: accountBId, orgId, ownerUserId: userId, zaloUid: `acc-b-${orgId.slice(0, 6)}`, displayName: 'Nick B', status: 'connected' },
      ],
    });
  });

  afterAll(async () => {
    const backupDir = path.resolve(process.cwd(), '../data/backups');
    for (const file of createdBackupFiles) {
      await rm(path.join(backupDir, file), { force: true }).catch(() => {});
    }
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => {});
  });

  it('crawl lặp cùng 1 nhóm nhiều lần không tạo bản ghi trùng và giữ nguyên lịch sử tương tác', async () => {
    const first = await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountAId,
      group: { groupId: 'grp-repeat-1', name: 'Nhóm BĐS 01', totalMembers: 3 },
      members: [
        { zaloUid: '10001', displayName: 'Nguyễn Văn A', phone: '0901000001', isFriend: false },
        { zaloUid: '10002', displayName: 'Trần Thị B', isFriend: true },
        { zaloUid: '10001', displayName: 'Nguyễn Văn A (trùng batch)', isFriend: false },
        { zaloUid: '', displayName: 'Bản ghi thiếu UID' },
      ],
    });

    expect(first.totalRead).toBe(4);
    expect(first.newMembers).toBe(2);
    expect(first.duplicateSkipped).toBe(1);
    expect(first.errorRecords).toBe(1);
    expect(first.newMemberships).toBe(2);
    expect(first.uniqueMembersTotal).toBe(2);

    // Gắn lịch sử tương tác & đồng ý liên hệ cho 10001
    await prisma.zaloMemberProfile.update({
      where: { orgId_zaloUid: { orgId, zaloUid: '10001' } },
      data: {
        consentStatus: 'consented',
        messageStatus: 'sent',
        interactionCount: 3,
        note: 'Khách tiềm năng',
      },
    });

    // Re-crawl với dữ liệu rỗng ở một số trường + đổi tên thành viên để kiểm tra KHÔNG ghi đè bằng rỗng và KHÔNG mất lịch sử
    const second = await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountAId,
      group: { groupId: 'grp-repeat-1', name: '', totalMembers: 3 },
      members: [
        { zaloUid: '10001', displayName: '', phone: null, isFriend: false },
        { zaloUid: '10002', displayName: 'Trần Thị B Updated', isFriend: true },
      ],
    });

    expect(second.newMembers).toBe(0);
    expect(second.existingMembers).toBe(2);
    expect(second.updatedMembers).toBe(1);
    expect(second.newMemberships).toBe(0);
    expect(second.uniqueMembersTotal).toBe(2);

    const p1 = await prisma.zaloMemberProfile.findUniqueOrThrow({
      where: { orgId_zaloUid: { orgId, zaloUid: '10001' } },
    });
    expect(p1.displayName).toBe('Nguyễn Văn A');
    expect(p1.phone).toBe('0901000001');
    expect(p1.consentStatus).toBe('consented');
    expect(p1.messageStatus).toBe('sent');
    expect(p1.interactionCount).toBe(3);
    expect(p1.note).toBe('Khách tiềm năng');
  });

  it('crawl nhiều nhóm có chung thành viên chỉ lưu 1 hồ sơ nhưng giữ đủ quan hệ nhóm', async () => {
    const res = await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountBId,
      group: { groupId: 'grp-second-2', name: 'Nhóm Marketing 02', totalMembers: 2 },
      members: [
        { zaloUid: '10001', displayName: 'Nguyễn Văn A' },
        { zaloUid: '10003', displayName: 'Lê Văn C' },
      ],
    });

    expect(res.newMembers).toBe(1);
    expect(res.existingMembers).toBe(1);
    expect(res.newMemberships).toBe(2);
    expect(res.uniqueMembersTotal).toBe(3);

    const profile = await prisma.zaloMemberProfile.findUniqueOrThrow({
      where: { orgId_zaloUid: { orgId, zaloUid: '10001' } },
      include: { memberships: { include: { sourceGroup: true } } },
    });
    expect(profile.memberships.map((m) => m.groupId).sort()).toEqual(['grp-repeat-1', 'grp-second-2']);
  });

  it('ghi đồng thời nhiều batch trùng UID không sinh bản ghi trùng', async () => {
    const concurrentBatches = Array.from({ length: 5 }, (_, idx) =>
      upsertCrawledMembersBatch({
        orgId,
        zaloAccountId: idx % 2 === 0 ? accountAId : accountBId,
        group: { groupId: `grp-conc-${idx}`, name: `Nhóm Song Song ${idx}` },
        members: [
          { zaloUid: '20001', displayName: `User Concurrent ${idx}` },
          { zaloUid: '20002', displayName: `User B ${idx}` },
        ],
      }),
    );

    await Promise.all(concurrentBatches);

    const count20001 = await prisma.zaloMemberProfile.count({
      where: { orgId, zaloUid: '20001' },
    });
    expect(count20001).toBe(1);
  });

  it('audit & hợp nhất dữ liệu trùng từ group_members cũ và giữ bản ghi chưa xác định UID', async () => {
    await prisma.groupMember.createMany({
      data: [
        {
          orgId,
          zaloAccountId: accountAId,
          groupId: 'legacy-g1',
          memberUid: '30001',
          displayName: 'Legacy User',
          isFriend: false,
          privateMessageStatus: 'sent',
          note: 'Ghi chú cũ',
        },
        {
          orgId,
          zaloAccountId: accountBId,
          groupId: 'legacy-g2',
          memberUid: '30001',
          displayName: 'Legacy User trùng nick',
          isFriend: true,
        },
        {
          orgId,
          zaloAccountId: accountAId,
          groupId: 'legacy-g1',
          memberUid: '',
          displayName: 'Thiếu UID cần giữ nguyên',
        },
      ],
    });

    const dryReport = await auditAndMergeDuplicates(orgId, { dryRun: true });
    expect(dryReport.legacyTotalRows).toBe(3);
    expect(dryReport.legacyDistinctValidUids).toBe(1);
    expect(dryReport.legacyDuplicateUidsCount).toBe(1);
    expect(dryReport.legacyExtraDuplicateRows).toBe(1);
    expect(dryReport.legacyUnidentifiedRows).toBe(1);

    const mergeReport = await auditAndMergeDuplicates(orgId, { dryRun: false });
    if (mergeReport.backupCreated) createdBackupFiles.push(mergeReport.backupCreated);

    const merged = await prisma.zaloMemberProfile.findUniqueOrThrow({
      where: { orgId_zaloUid: { orgId, zaloUid: '30001' } },
      include: { memberships: true },
    });
    expect(merged.memberships.map((m) => m.groupId).sort()).toEqual(['legacy-g1', 'legacy-g2']);
    expect(merged.messageStatus).toBe('sent');
    expect(merged.friendStatus).toBe('friend');
    expect(merged.note).toBe('Ghi chú cũ');

    // Bản ghi thiếu UID trong group_members vẫn không bị xóa tự động
    const emptyUidLegacy = await prisma.groupMember.count({
      where: { orgId, memberUid: '' },
    });
    expect(emptyUidLegacy).toBe(1);

    // Chạy lại syncLegacyGroupMembers lần nữa vẫn idempotent
    const resync = await syncLegacyGroupMembers(orgId);
    expect(resync.newProfiles).toBe(0);
  });

  it('tự động loại trừ UID của các tài khoản Zalo đang đăng nhập khi crawl', async () => {
    const res = await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: accountAId,
      group: { groupId: 'grp-own-skip', name: 'Nhóm lọc nick nội bộ' },
      members: [
        { zaloUid: `acc-a-${orgId.slice(0, 6)}`, displayName: 'Chính Nick A' },
        { zaloUid: `acc-b-${orgId.slice(0, 6)}`, displayName: 'Chính Nick B' },
        { zaloUid: '40001', displayName: 'Khách Thật' },
      ],
    });

    expect(res.totalRead).toBe(3);
    expect(res.newMembers).toBe(1);
    expect(res.duplicateSkipped).toBe(2);

    const ownCount = await prisma.zaloMemberProfile.count({
      where: {
        orgId,
        zaloUid: { in: [`acc-a-${orgId.slice(0, 6)}`, `acc-b-${orgId.slice(0, 6)}`] },
      },
    });
    expect(ownCount).toBe(0);
  });
});
