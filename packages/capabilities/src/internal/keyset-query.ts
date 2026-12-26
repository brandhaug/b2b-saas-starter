import { eq, gt, lt, sql, type Column, type SQL } from 'drizzle-orm'

import { decodeKeysetCursor, type KeysetOrder } from './keyset-cursor.ts'

/**
 * The SQL half of the paging recipe (ADR 0057) — how one paged D1 read
 * resumes from the request's cursor. Every Live adapter asks this module the
 * same question and gets one of three answers, so the "strictly past the
 * position" predicate (and its `(key, id)` tie-break) is written once, not
 * once per capability.
 */

/** The column pair a paged read orders and resumes on. */
type KeysetColumns = {
  /** The sort key — `createdAt` for timestamped lists, `id` otherwise. */
  readonly key: Column | SQL
  /** The tie-break — always the row id. */
  readonly id: Column
}

/**
 * How a read resumes:
 *
 * - `first` — no cursor on the request; serve the list's head.
 * - `resume` — a decodable cursor; the condition selects rows strictly past
 *   its position in the list's order. ISO timestamps compare
 *   lexicographically, so plain column comparison is correct.
 * - `empty` — an undecodable cursor addresses no position; the caller serves
 *   an empty page rather than failing.
 */
type KeysetResume =
  | { readonly kind: 'first' }
  | { readonly kind: 'resume'; readonly condition: SQL }
  | { readonly kind: 'empty' }

export function keysetResume(
  order: KeysetOrder,
  columns: KeysetColumns,
  cursor: string | undefined
): KeysetResume {
  if (cursor === undefined) {
    return { kind: 'first' }
  }
  const position = decodeKeysetCursor(cursor)
  if (position === null) {
    return { kind: 'empty' }
  }
  const key = sql`${columns.key}`
  const { id } = columns
  const compare = { desc: lt, asc: gt }[order]
  const condition = sql`(${compare(key, position.key)} or (${eq(key, position.key)} and ${compare(id, position.id)}))`
  return { kind: 'resume', condition }
}
