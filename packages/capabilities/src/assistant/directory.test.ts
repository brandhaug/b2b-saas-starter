import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { describe, expect, it } from 'vite-plus/test'

import {
  isDeletedConversation,
  isLiveConversation,
  type ConversationDirectoryEntry
} from './directory.ts'

const fenced = '2026-09-15T10:00:00Z'
const cleaned = '2026-09-15T11:00:00Z'

function entry(
  fields: {
    readonly deletedAt?: string | null
    readonly cleanedAt?: string | null
  } = {}
): ConversationDirectoryEntry {
  return {
    id: 'c1',
    workspaceId: WorkspaceId.make('workspace'),
    creatorUserId: UserId.make('owner'),
    requiredPermissions: [],
    policyRevision: 0,
    runAccessRevision: 0,
    createdAt: fenced,
    deletedAt: null,
    cleanedAt: null,
    ...fields
  }
}

describe('conversation tombstones', () => {
  it('stay deleted once their storage is cleaned', () => {
    const rows = [
      entry(),
      entry({ deletedAt: fenced }),
      entry({ deletedAt: fenced, cleanedAt: cleaned })
    ]
    expect(rows.map(isLiveConversation)).toEqual([true, false, false])
    expect(rows.map(isDeletedConversation)).toEqual([false, true, true])
  })
})
