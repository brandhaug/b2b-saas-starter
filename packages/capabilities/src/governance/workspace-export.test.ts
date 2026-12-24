import { DateTime, Effect, Option } from 'effect'
import { describe, expect, it } from '@effect/vitest'

import {
  issueWorkspaceExportDownloadLink,
  isPendingWorkspaceExport,
  isReadyWorkspaceExport,
  nextWorkspaceExportStatus,
  settledWorkspaceExportStatuses,
  signWorkspaceExportDownload,
  verifyWorkspaceExportDownload,
  WORKSPACE_EXPORT_LINK_TTL_SECONDS,
  workspaceExportExpiresAt
} from './workspace-export.ts'

describe('workspace export transitions', () => {
  it('settles a pending export either way', () => {
    expect(nextWorkspaceExportStatus('pending', 'completed')).toBe('ready')
    expect(nextWorkspaceExportStatus('pending', 'failed')).toBe('failed')
  })

  it('refuses every settlement against a settled export', () => {
    // Pinned, not read from the set under test: an emptied set would let the
    // loop run zero times, and retention's SQL reads the same set.
    const settled = ['ready', 'failed'] as const
    expect(settledWorkspaceExportStatuses).toEqual(settled)
    for (const status of settled) {
      expect(nextWorkspaceExportStatus(status, 'completed')).toBeNull()
      expect(nextWorkspaceExportStatus(status, 'failed')).toBeNull()
    }
  })

  it('gates downloads on the completed status alone', () => {
    expect(isReadyWorkspaceExport('ready')).toBe(true)
    expect(isReadyWorkspaceExport('pending')).toBe(false)
    expect(isReadyWorkspaceExport('failed')).toBe(false)
    expect(isPendingWorkspaceExport('pending')).toBe(true)
    expect(isPendingWorkspaceExport('ready')).toBe(false)
    expect(isPendingWorkspaceExport('failed')).toBe(false)
  })
})

describe('signed download links', () => {
  const now = DateTime.makeUnsafe('2026-08-25T10:00:00.000Z')

  it.effect('verify accepts the issuer signature and rejects everything else', () =>
    Effect.gen(function* () {
      const expires = 1_800_000_000
      const signature = yield* signWorkspaceExportDownload('secret', 'exp_1', expires)
      expect(signature).toMatch(/^[0-9a-f]{64}$/)
      function verify(input: {
        readonly exportId?: string
        readonly expires?: number
        readonly signature?: string
        readonly downloadSecret?: string
      }) {
        return verifyWorkspaceExportDownload({
          downloadSecret: input.downloadSecret ?? 'secret',
          exportId: input.exportId ?? 'exp_1',
          expires: input.expires ?? expires,
          signature: input.signature ?? signature,
          now
        })
      }
      expect(yield* verify({})).toBe(true)
      expect(yield* verify({ exportId: 'exp_2' })).toBe(false)
      expect(yield* verify({ downloadSecret: 'other' })).toBe(false)
      expect(yield* verify({ signature: 'abc' })).toBe(false)
      // Already past: the link's own expiry is before `now`.
      expect(yield* verify({ expires: 1000 })).toBe(false)
      expect(yield* verify({ expires: Number.NaN })).toBe(false)
    })
  )

  it.effect(
    'a link expires after the TTL, or with the artifact if that is sooner',
    () =>
      Effect.gen(function* () {
        const completedAt = DateTime.makeUnsafe('2026-08-25T09:00:00.000Z')
        const record = {
          id: 'exp_1',
          status: 'ready',
          expiresAt: workspaceExportExpiresAt(completedAt)
        } satisfies Parameters<typeof issueWorkspaceExportDownloadLink>[0]['record']
        const link = yield* issueWorkspaceExportDownloadLink({
          downloadSecret: 'secret',
          record,
          now
        })
        if (Option.isNone(link)) {
          expect.fail('expected a link')
        }
        expect(link.value.expiresAt).toBe(
          DateTime.formatIso(
            DateTime.addDuration(now, `${WORKSPACE_EXPORT_LINK_TTL_SECONDS} seconds`)
          )
        )
        expect(link.value.path).toMatch(
          /^\/exports\/exp_1\/download\?expires=\d+&signature=[0-9a-f]{64}$/
        )

        const almostGone = yield* issueWorkspaceExportDownloadLink({
          downloadSecret: 'secret',
          record: { ...record, expiresAt: '2026-08-25T10:05:00.000Z' },
          now
        })
        if (Option.isNone(almostGone)) {
          expect.fail('expected a link')
        }
        expect(almostGone.value.expiresAt).toBe('2026-08-25T10:05:00.000Z')

        expect(
          Option.isNone(
            yield* issueWorkspaceExportDownloadLink({
              downloadSecret: 'secret',
              record: { ...record, status: 'pending' },
              now
            })
          )
        ).toBe(true)
        expect(
          Option.isNone(
            yield* issueWorkspaceExportDownloadLink({
              downloadSecret: 'secret',
              record: { ...record, expiresAt: '2026-08-25T09:59:59.000Z' },
              now
            })
          )
        ).toBe(true)
      })
  )
})
