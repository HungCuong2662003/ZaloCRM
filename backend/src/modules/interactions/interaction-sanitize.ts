// SPDX-License-Identifier: AGPL-3.0-or-later

const SENSITIVE_KEY_RE = /(password|passwd|cookie|token|secret|authorization|sessiondata|session_data|imei|api[_-]?key)/i;
const SENSITIVE_INLINE_RE =
  /\b(password|passwd|cookie|token|secret|authorization|bearer|session_?data|api_?key)\b\s*[:=]\s*([^\s,;]+)/gi;

/**
 * Loại bỏ mật khẩu, cookie, token khỏi chuỗi lỗi trước khi lưu DB hoặc in log.
 */
export function sanitizeErrorText(input: unknown, maxLen = 600): string {
  const raw = input instanceof Error ? input.message : String(input ?? '');
  const cleaned = raw
    .replace(SENSITIVE_INLINE_RE, '$1=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

export function sanitizeLogPayload<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogPayload(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = typeof v === 'string' ? sanitizeErrorText(v, 1000) : sanitizeLogPayload(v);
      }
    }
    return out as T;
  }
  return value;
}

export interface BreakWindow {
  start: string;
  end: string;
}

function parseMinutes(hhmm?: string | null): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function inMinuteRange(cur: number, start: number, end: number): boolean {
  if (start <= end) return cur >= start && cur <= end;
  // Khoảng qua nửa đêm (vd 22:00 -> 06:00)
  return cur >= start || cur <= end;
}

export function isWithinScheduleWindow(
  now: Date,
  startTime?: string | null,
  endTime?: string | null,
  breakWindows?: BreakWindow[] | unknown,
  tzOffsetMinutes = 7 * 60,
): { allowed: boolean; reason?: string } {
  const localMs = now.getTime() + tzOffsetMinutes * 60_000;
  const d = new Date(localMs);
  const curMin = d.getUTCHours() * 60 + d.getUTCMinutes();

  const startMin = parseMinutes(startTime);
  const endMin = parseMinutes(endTime);

  if (startMin !== null && endMin !== null) {
    if (!inMinuteRange(curMin, startMin, endMin)) {
      return {
        allowed: false,
        reason: `Ngoài khung giờ chạy (${startTime} - ${endTime})`,
      };
    }
  } else if (startMin !== null && curMin < startMin) {
    return {
      allowed: false,
      reason: `Chưa đến giờ bắt đầu (${startTime})`,
    };
  } else if (endMin !== null && curMin > endMin) {
    return {
      allowed: false,
      reason: `Đã qua giờ kết thúc (${endTime})`,
    };
  }

  if (Array.isArray(breakWindows)) {
    for (const bw of breakWindows) {
      const bStart = parseMinutes((bw as BreakWindow)?.start);
      const bEnd = parseMinutes((bw as BreakWindow)?.end);
      if (bStart !== null && bEnd !== null && inMinuteRange(curMin, bStart, bEnd)) {
        return {
          allowed: false,
          reason: `Đang trong khung giờ nghỉ (${(bw as BreakWindow).start} - ${(bw as BreakWindow).end})`,
        };
      }
    }
  }

  return { allowed: true };
}
