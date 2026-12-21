// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
import {
  toastBus,
  type ToastType,
  type ToastAction,
  type ToastItem,
} from '@/utils/toast-bus';

export type { ToastType, ToastAction, ToastItem };

/**
 * Singleton toast service. Mọi component đều push message qua `useToast().push()`.
 * `<ToastContainer/>` mount ở DefaultLayout sẽ render queue.
 *
 * Undo pattern: toast.undo(msg, handler) → button "Hoàn tác" hiện 5s, click
 * → gọi handler + dismiss toast. Gmail-style.
 */
export function useToast() {
  return toastBus;
}
