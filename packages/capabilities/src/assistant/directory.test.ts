import { describe, expect, it } from 'vite-plus/test'

import { isDeletedConversation, isLiveConversation } from './directory.ts'

const fenced = '2026-09-15T10:00:00Z'
const cleaned = '2026-09-15T11:00:00Z'

describe('conversation tombstones', () => {
  it('stay deleted once their storage is cleaned', () => {
    const rows = [
      { deletedAt: null, cleanedAt: null },
      { deletedAt: fenced, cleanedAt: null },
      { deletedAt: fenced, cleanedAt: cleaned }
    ]
    expect(rows.map(isLiveConversation)).toEqual([true, false, false])
    expect(rows.map(isDeletedConversation)).toEqual([false, true, true])
  })
})
