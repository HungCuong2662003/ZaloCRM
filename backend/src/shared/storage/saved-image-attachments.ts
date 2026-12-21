// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from '../../config/index.js';
import { prisma } from '../database/prisma-client.js';
import { getObjectBuffer } from './minio-client.js';

export interface SavedImageAttachment {
  assetId?: string;
  name: string;
  mimeType: string;
  path?: string;
  url?: string;
  size?: number;
  data?: string;
}

export const MAX_SAVED_IMAGES = 5;
export const MAX_SAVED_IMAGE_BYTES = 15 * 1024 * 1024;

export const SAVED_IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const EXT_IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function inferImageMimeType(rawMime?: unknown, pathOrUrl?: string): string {
  const mime = String(rawMime ?? '').trim().toLowerCase();
  if (SAVED_IMAGE_MIME_EXT[mime]) return mime;
  if (pathOrUrl) {
    const clean = pathOrUrl.split('?')[0].toLowerCase();
    const ext = path.extname(clean);
    if (EXT_IMAGE_MIME[ext]) return EXT_IMAGE_MIME[ext];
  }
  return '';
}

export function safeStoredImagePath(fileKey: string): string | null {
  const normalized = String(fileKey ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    (!normalized.startsWith('media/') && !normalized.startsWith('group-send/')) ||
    normalized.includes('..') ||
    normalized.includes('\0') ||
    path.isAbsolute(normalized)
  ) {
    return null;
  }
  const root = path.resolve(config.uploadDir);
  const fullPath = path.resolve(root, normalized);
  const rel = path.relative(root, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return fullPath;
}

export function publicSavedImageUrl(fileKey: string): string {
  const clean = fileKey.replace(/\\/g, '/').replace(/^\/+/, '');
  return `${config.localPublicUrl}/${clean.split('/').map(encodeURIComponent).join('/')}`;
}

export function normalizeSavedImages(input: unknown): SavedImageAttachment[] {
  if (!Array.isArray(input)) return [];
  const out: SavedImageAttachment[] = [];
  for (const item of input as any[]) {
    const storedPath = typeof item?.path === 'string' ? item.path.replace(/\\/g, '/').replace(/^\/+/, '') : '';
    const url = typeof item?.url === 'string' ? item.url.trim() : '';
    const assetId = typeof item?.assetId === 'string' ? item.assetId.trim() : '';
    const data = typeof item?.data === 'string' ? item.data.trim() : '';
    const mimeType = inferImageMimeType(item?.mimeType, storedPath || url || String(item?.name ?? ''));
    if (!mimeType && !assetId) continue;
    if (!storedPath && !assetId && !data) continue;
    out.push({
      ...(assetId ? { assetId } : {}),
      name: String(item?.name ?? 'image').slice(0, 180),
      mimeType: mimeType || 'image/webp',
      ...(storedPath ? { path: storedPath } : {}),
      ...(url ? { url } : {}),
      ...(Number.isFinite(Number(item?.size)) ? { size: Number(item.size) } : {}),
      ...(data ? { data } : {}),
    });
  }
  return out;
}

export function validateSavedImages(input: unknown): SavedImageAttachment[] {
  const images = normalizeSavedImages(input);
  if (images.length > MAX_SAVED_IMAGES) {
    throw new Error(`Tối đa ${MAX_SAVED_IMAGES} ảnh đính kèm`);
  }
  for (const img of images) {
    if (img.path && !safeStoredImagePath(img.path)) {
      throw new Error('Đường dẫn ảnh không hợp lệ');
    }
    const bytes = img.data ? Buffer.from(img.data, 'base64').length : Number(img.size ?? 0);
    if (bytes > MAX_SAVED_IMAGE_BYTES) {
      throw new Error(`Ảnh vượt quá giới hạn ${Math.round(MAX_SAVED_IMAGE_BYTES / 1024 / 1024)}MB`);
    }
  }
  return images;
}

export function serializeSavedImages(input: unknown): SavedImageAttachment[] {
  return normalizeSavedImages(input).map((img) => ({
    ...(img.assetId ? { assetId: img.assetId } : {}),
    name: img.name,
    mimeType: img.mimeType,
    ...(img.path ? { path: img.path } : {}),
    url: img.url ?? (img.path ? publicSavedImageUrl(img.path) : undefined),
    ...(img.size !== undefined ? { size: img.size } : {}),
  }));
}

/**
 * Resolve danh sách ảnh đính kèm (từ ổ đĩa local `media/` / `group-send/`, MediaAsset DB/storage,
 * hoặc inline base64 cũ) thành đường dẫn tệp cục bộ có đuôi ảnh hợp lệ để truyền xuống `zaloOps.sendImage`.
 */
export async function withSavedImagePaths<T>(
  orgId: string,
  images: SavedImageAttachment[],
  fn: (paths: string[]) => Promise<T>,
): Promise<T> {
  if (!images.length) return fn([]);

  const resolvedPaths: string[] = [];
  let tempDir: string | null = null;
  const ensureTempDir = async () => {
    if (!tempDir) {
      tempDir = path.join(tmpdir(), 'zalocrm-saved-images', randomUUID());
      await mkdir(tempDir, { recursive: true });
    }
    return tempDir;
  };

  try {
    for (let i = 0; i < images.length; i += 1) {
      const image = images[i];
      if (image.path) {
        const storedPath = safeStoredImagePath(image.path);
        if (!storedPath) throw new Error('Đường dẫn ảnh không hợp lệ');
        const exists = await stat(storedPath).then((s) => s.isFile()).catch(() => false);
        if (exists) {
          resolvedPaths.push(storedPath);
          continue;
        }
      }

      if (image.assetId) {
        const asset = await prisma.mediaAsset.findFirst({
          where: { id: image.assetId, orgId, archivedAt: null },
          include: { blobs: { where: { variantType: 'original' }, take: 1 } },
        });
        const blob = asset?.blobs[0];
        if (blob?.minioKey) {
          const diskPath = safeStoredImagePath(blob.minioKey);
          if (diskPath) {
            const exists = await stat(diskPath).then((s) => s.isFile()).catch(() => false);
            if (exists) {
              resolvedPaths.push(diskPath);
              continue;
            }
          }
          const buf = await getObjectBuffer(blob.minioKey);
          if (buf && buf.length > 0) {
            const dir = await ensureTempDir();
            const ext = SAVED_IMAGE_MIME_EXT[blob.mimeType] || SAVED_IMAGE_MIME_EXT[image.mimeType] || '.webp';
            const tmpPath = path.join(dir, `${i}${ext}`);
            await writeFile(tmpPath, buf);
            resolvedPaths.push(tmpPath);
            continue;
          }
        }
      }

      if (image.data) {
        const dir = await ensureTempDir();
        const ext = SAVED_IMAGE_MIME_EXT[image.mimeType] || '.jpg';
        const tmpPath = path.join(dir, `${i}${ext}`);
        await writeFile(tmpPath, Buffer.from(image.data, 'base64'));
        resolvedPaths.push(tmpPath);
      }
    }

    return await fn(resolvedPaths);
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export interface SavedFileAttachment {
  assetId?: string;
  name: string;
  mimeType: string;
  path?: string;
  url?: string;
  size?: number;
}

export const MAX_SAVED_FILES = 5;
export const MAX_SAVED_FILE_BYTES = 100 * 1024 * 1024;

const ALLOWED_FILE_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/zip',
  'application/x-zip-compressed',
  'application/octet-stream',
]);

const EXT_FILE_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.zip': 'application/zip',
};

const FILE_MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-excel': '.xls',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
};

export function normalizeSavedFiles(input: unknown): SavedFileAttachment[] {
  if (!Array.isArray(input)) return [];
  const out: SavedFileAttachment[] = [];
  for (const item of input as any[]) {
    const storedPath = typeof item?.path === 'string' ? item.path.replace(/\\/g, '/').replace(/^\/+/, '') : '';
    const url = typeof item?.url === 'string' ? item.url.trim() : '';
    const assetId = typeof item?.assetId === 'string' ? item.assetId.trim() : '';
    const name = String(item?.name ?? 'file').slice(0, 180);
    const rawMime = String(item?.mimeType ?? '').trim().toLowerCase();
    const ext = path.extname((storedPath || url || name).split('?')[0]).toLowerCase();
    const mimeType = ALLOWED_FILE_MIMES.has(rawMime) ? rawMime : (EXT_FILE_MIME[ext] || '');
    if (!storedPath && !assetId) continue;
    if (!mimeType && !assetId) continue;
    out.push({
      ...(assetId ? { assetId } : {}),
      name,
      mimeType: mimeType || 'application/octet-stream',
      ...(storedPath ? { path: storedPath } : {}),
      ...(url ? { url } : {}),
      ...(Number.isFinite(Number(item?.size)) ? { size: Number(item.size) } : {}),
    });
  }
  return out;
}

export function validateSavedFiles(input: unknown): SavedFileAttachment[] {
  const files = normalizeSavedFiles(input);
  if (files.length > MAX_SAVED_FILES) {
    throw new Error(`Tối đa ${MAX_SAVED_FILES} tệp đính kèm`);
  }
  for (const f of files) {
    if (f.path && !safeStoredImagePath(f.path)) {
      throw new Error('Đường dẫn tệp không hợp lệ');
    }
    if (f.size !== undefined && f.size > MAX_SAVED_FILE_BYTES) {
      throw new Error(`Tệp vượt quá giới hạn ${Math.round(MAX_SAVED_FILE_BYTES / 1024 / 1024)}MB`);
    }
  }
  return files;
}

export function serializeSavedFiles(input: unknown): SavedFileAttachment[] {
  return normalizeSavedFiles(input).map((f) => ({
    ...(f.assetId ? { assetId: f.assetId } : {}),
    name: f.name,
    mimeType: f.mimeType,
    ...(f.path ? { path: f.path } : {}),
    url: f.url ?? (f.path ? publicSavedImageUrl(f.path) : undefined),
    ...(f.size !== undefined ? { size: f.size } : {}),
  }));
}

export async function withSavedFilePaths<T>(
  orgId: string,
  files: SavedFileAttachment[],
  fn: (paths: string[]) => Promise<T>,
): Promise<T> {
  if (!files.length) return fn([]);
  const resolvedPaths: string[] = [];
  let tempDir: string | null = null;
  const ensureTempDir = async () => {
    if (!tempDir) {
      tempDir = path.join(tmpdir(), 'zalocrm-saved-files', randomUUID());
      await mkdir(tempDir, { recursive: true });
    }
    return tempDir;
  };

  try {
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      if (f.path) {
        const storedPath = safeStoredImagePath(f.path);
        if (!storedPath) throw new Error('Đường dẫn tệp không hợp lệ');
        const exists = await stat(storedPath).then((s) => s.isFile()).catch(() => false);
        if (exists) {
          resolvedPaths.push(storedPath);
          continue;
        }
      }
      if (f.assetId) {
        const asset = await prisma.mediaAsset.findFirst({
          where: { id: f.assetId, orgId, archivedAt: null },
          include: { blobs: { where: { variantType: 'original' }, take: 1 } },
        });
        const blob = asset?.blobs[0];
        if (blob?.minioKey) {
          const diskPath = safeStoredImagePath(blob.minioKey);
          if (diskPath) {
            const exists = await stat(diskPath).then((s) => s.isFile()).catch(() => false);
            if (exists) {
              resolvedPaths.push(diskPath);
              continue;
            }
          }
          const buf = await getObjectBuffer(blob.minioKey);
          if (buf && buf.length > 0) {
            const dir = await ensureTempDir();
            const safeBase = (asset?.originalFilename || f.name || `file-${i}`).replace(/[\\/]+/g, '_');
            const ext = path.extname(safeBase) || FILE_MIME_EXT[blob.mimeType] || '.bin';
            const filename = path.extname(safeBase) ? safeBase : `${safeBase}${ext}`;
            const tmpPath = path.join(dir, filename);
            await writeFile(tmpPath, buf);
            resolvedPaths.push(tmpPath);
          }
        }
      }
    }
    return await fn(resolvedPaths);
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
