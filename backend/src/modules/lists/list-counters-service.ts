// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
/**
 * list-counters-service.ts — Shared CustomerList counter recomputation helper.
 *
 * Extracted from list-entry-routes.ts so list-enrichment-service,
 * list-event-handlers, and list-counter-refresh do not import from routes.
 */
import { prisma } from '../../shared/database/prisma-client.js';

/**
 * Recompute counters on parent CustomerList from current entry states.
 *
 *   - dup_in_list_entries  = COUNT WHERE dup_in_list_with_entry_id IS NOT NULL
 *   - dup_cross_list_entries = COUNT WHERE dup_with_list_id IS NOT NULL
 *   - dup_with_contact_entries = COUNT WHERE dup_with_contact_id IS NOT NULL
 *   - has_zalo_entries / no_zalo_entries = COUNT BY has_zalo flag
 *   - pending_lookup = COUNT WHERE status='validated' (worker chưa xử lý)
 */
export async function recomputeListCounters(listId: string): Promise<void> {
  const [counts, grouped] = await Promise.all([
    prisma.customerListEntry.aggregate({
      where: { customerListId: listId },
      _count: { _all: true },
    }),
    prisma.customerListEntry.groupBy({
      by: ['status', 'hasZalo'],
      where: { customerListId: listId },
      _count: true,
    }),
  ]);

  const total = counts._count._all;

  const [dupInList, dupCross, dupCrm, valid] = await Promise.all([
    prisma.customerListEntry.count({
      where: { customerListId: listId, dupInListWithEntryId: { not: null } },
    }),
    prisma.customerListEntry.count({
      where: { customerListId: listId, dupWithListId: { not: null } },
    }),
    prisma.customerListEntry.count({
      where: { customerListId: listId, dupWithContactId: { not: null } },
    }),
    prisma.customerListEntry.count({
      where: { customerListId: listId, phoneValid: true },
    }),
  ]);

  let invalid = 0,
    hasZalo = 0,
    noZalo = 0,
    pendingLookup = 0;

  for (const g of grouped) {
    const count = g._count;
    if (g.status === 'invalid') invalid += count;
    if (g.hasZalo === true) hasZalo += count;
    else if (g.hasZalo === false) noZalo += count;
    if (g.status === 'validated') pendingLookup += count;
  }

  await prisma.customerList.update({
    where: { id: listId },
    data: {
      totalEntries: total,
      validEntries: valid,
      invalidEntries: invalid,
      dupInListEntries: dupInList,
      dupCrossListEntries: dupCross,
      dupWithContactEntries: dupCrm,
      hasZaloEntries: hasZalo,
      noZaloEntries: noZalo,
      pendingLookupEntries: pendingLookup,
      ...(pendingLookup === 0 && { status: 'done', endedAt: new Date() }),
    },
  });
}
