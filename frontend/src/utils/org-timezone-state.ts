// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
/**
 * org-timezone-state.ts — Singleton org timezone ref & setter.
 *
 * Extracted from composables/use-org-timezone.ts so stores/auth.ts can update
 * the active org timezone without importing from composables/.
 */
import { ref } from 'vue';

export const DEFAULT_TZ = '+07:00';

export const orgTimezoneRef = ref<string>(DEFAULT_TZ);

/** Cập nhật từ ngoài (sau khi PUT /organization hoặc fetchProfile). */
export function refreshOrgTimezone(tz: string | undefined | null): void {
  orgTimezoneRef.value = tz || DEFAULT_TZ;
}
