// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
/**
 * toast-bus.ts — Framework-agnostic singleton toast queue.
 *
 * Extracted from composables/use-toast.ts so api/index.ts can emit errors
 * without creating an api <-> composables <-> stores circular dependency.
 */
import { ref } from 'vue';

export type ToastType = 'default' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  handler: () => void | Promise<void>;
}

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  action?: ToastAction;
  expiresAt?: number;
}

const items = ref<ToastItem[]>([]);
let counter = 0;

function push(message: string, type: ToastType = 'default', durationMs = 2400) {
  const id = ++counter;
  items.value.push({ id, message, type, expiresAt: Date.now() + durationMs });
  setTimeout(() => {
    items.value = items.value.filter((t) => t.id !== id);
  }, durationMs);
  return id;
}

function pushWithAction(
  message: string,
  action: ToastAction,
  type: ToastType = 'default',
  durationMs = 5000,
): number {
  const id = ++counter;
  items.value.push({ id, message, type, action, expiresAt: Date.now() + durationMs });
  setTimeout(() => {
    items.value = items.value.filter((t) => t.id !== id);
  }, durationMs);
  return id;
}

function undo(message: string, handler: () => void | Promise<void>, durationMs = 5000): number {
  let id = -1;
  id = pushWithAction(
    message,
    {
      label: 'Hoàn tác',
      handler: async () => {
        await handler();
        items.value = items.value.filter((t) => t.id !== id);
      },
    },
    'default',
    durationMs,
  );
  return id;
}

function dismiss(id: number) {
  items.value = items.value.filter((t) => t.id !== id);
}

export const toastBus = {
  items,
  push,
  pushWithAction,
  undo,
  success: (msg: string, dur?: number) => push(msg, 'success', dur),
  warning: (msg: string, dur?: number) => push(msg, 'warning', dur),
  error: (msg: string, dur?: number) => push(msg, 'error', dur),
  dismiss,
};
