// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { logger } from '../src/shared/utils/logger.js';
import { detectContentType } from '../src/modules/zalo/zalo-message-helpers.js';

describe('Lite Mode & Multi-Account Optimization', () => {
  it('detectContentType nhận diện "webchat" là text và không spam log Unknown string type', () => {
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});
    try {
      expect(detectContentType('webchat', 'Xin chào nhóm')).toBe('text');
      expect(detectContentType('chat.text', 'Hello')).toBe('text');
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('LITE_MODE=1 tự động bật cấu hình nhẹ mặc định (tắt mirror ảnh nhóm, tắt group poll, cache 12h)', async () => {
    vi.resetModules();
    const prev = { ...process.env };
    try {
      process.env.LITE_MODE = '1';
      delete process.env.MIRROR_GROUP_MEDIA;
      delete process.env.ENABLE_GROUP_MESSAGE_SYNC;
      delete process.env.SKIP_GROUP_SENDER_LOOKUP;
      delete process.env.AUTO_SYNC_ON_CONNECT;
      delete process.env.USER_INFO_CACHE_TTL_MS;
      delete process.env.DB_POOL_MAX;

      const { config } = await import('../src/config/index.js');
      expect(config.liteMode).toBe(true);
      expect(config.mirrorGroupMedia).toBe(false);
      expect(config.enableGroupMessageSync).toBe(false);
      expect(config.skipGroupSenderProfileLookup).toBe(true);
      expect(config.autoSyncOnConnect).toBe(false);
      expect(config.userInfoCacheTtlMs).toBe(12 * 60 * 60 * 1000);
      expect(config.dbPoolMax).toBe(12);
    } finally {
      process.env = prev;
    }
  });

  it('Cho phép ghi đè tường minh từng cờ (ví dụ LITE_MODE=1 nhưng MIRROR_GROUP_MEDIA=1)', async () => {
    vi.resetModules();
    const prev = { ...process.env };
    try {
      process.env.LITE_MODE = '1';
      process.env.MIRROR_GROUP_MEDIA = '1';
      process.env.DB_POOL_MAX = '16';

      const { config } = await import('../src/config/index.js');
      expect(config.liteMode).toBe(true);
      expect(config.mirrorGroupMedia).toBe(true);
      expect(config.enableGroupMessageSync).toBe(false);
      expect(config.dbPoolMax).toBe(16);
    } finally {
      process.env = prev;
    }
  });
});
