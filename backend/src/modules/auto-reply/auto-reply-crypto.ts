// SPDX-License-Identifier: AGPL-3.0-or-later
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const AUTH_TAG_LEN = 16;

function resolveEncryptionKey(): Buffer {
  const raw =
    process.env.TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.FB_TOKEN_ENC_KEY?.trim() ||
    process.env.ENCRYPTION_KEY?.trim() ||
    '';
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  const seed = raw || process.env.JWT_SECRET?.trim() || 'zalocrm-auto-reply-dev-secret-key';
  return createHash('sha256').update(seed, 'utf8').digest();
}

export function encryptBotSecret(plain: string): string {
  const text = String(plain ?? '');
  if (!text) return '';
  const key = resolveEncryptionKey();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptBotSecret(ciphertext: string | null | undefined): string {
  const raw = String(ciphertext ?? '').trim();
  if (!raw) return '';
  const parts = raw.split(':');
  if (parts.length !== 3) {
    throw new Error('[auto-reply-crypto] Invalid encrypted secret format');
  }
  const [ivB64, tagB64, ctB64] = parts;
  const key = resolveEncryptionKey();
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ct = Buffer.from(ctB64, 'base64');
  if (iv.length !== IV_LEN || tag.length !== AUTH_TAG_LEN) {
    throw new Error('[auto-reply-crypto] Corrupted secret metadata');
  }
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function maskSecret(plainOrExists: string | null | undefined, alreadyMasked = false): string {
  const s = String(plainOrExists ?? '').trim();
  if (!s) return '';
  if (alreadyMasked) return '•••• đã cấu hình';
  if (s.length <= 4) return '••••';
  return `••••${s.slice(-4)}`;
}

export function sanitizeSecretFromText(input: unknown): string {
  let msg = String(input ?? '');
  if (!msg) return '';
  // Che API keys OpenAI / Gemini / Anthropic / Bearer / token / cookie / password
  msg = msg.replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/g, 'sk-***');
  msg = msg.replace(/\bAIza[0-9A-Za-z_-]{8,}\b/g, 'AIza***');
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer ***');
  msg = msg.replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1***');
  msg = msg.replace(/((?:api[_-]?key|password|cookie|authorization|secret)\s*[:=]\s*)[^\s,;'"}\]]+/gi, '$1***');
  return msg;
}
