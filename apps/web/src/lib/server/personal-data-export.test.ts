import { executeSql } from '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { fixtureSession } from '@/test/fixture-session'
import {
  downloadPersonalDataHandler,
  exportPersonalDataHandler
} from './account.effects'
import type * as AuthModule from './auth'

type ExportActor = { signedIn: boolean; impersonatedBy: string | null }

const actor = vi.hoisted((): ExportActor => ({
  signedIn: true,
  impersonatedBy: null
}))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>()
  return {
    ...original,
    requireRequestSession: async () => {
      if (!actor.signedIn) {
        throw new original.UnauthorizedError()
      }
      return fixtureSession({
        userId: 'usr_demo',
        impersonatedBy: actor.impersonatedBy
      })
    }
  }
})

beforeEach(() => {
  actor.signedIn = true
  actor.impersonatedBy = null
})

describe('personal export authentication', () => {
  it('requires a signed-in session for preparation and download', async () => {
    actor.signedIn = false
    await expect(exportPersonalDataHandler()).rejects.toMatchObject({
      code: 'unauthorized'
    })
    await expect(
      downloadPersonalDataHandler({ exportId: 'private-export' })
    ).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('requires recent authentication again for a direct download', async () => {
    await expect(exportPersonalDataHandler()).rejects.toMatchObject({
      code: 'strong_authentication_required'
    })
    await expect(
      downloadPersonalDataHandler({ exportId: 'private-export' })
    ).rejects.toMatchObject({ code: 'strong_authentication_required' })
  })

  it('does not let an impersonating operator prepare or download personal data', async () => {
    await executeSql(
      "INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt, passwordVerifiedAt) VALUES ('ses_usr_demo', 'tok_usr_demo', 'usr_demo', unixepoch()+3600, unixepoch(), unixepoch(), unixepoch())"
    )
    const { id: exportId } = await exportPersonalDataHandler()
    const archive = await downloadPersonalDataHandler({ exportId })
    expect(archive.json).toContain('usr_demo')
    await executeSql(
      "UPDATE session SET impersonatedBy = 'usr_martin' WHERE id = 'ses_usr_demo'"
    )
    actor.impersonatedBy = 'usr_martin'
    await expect(exportPersonalDataHandler()).rejects.toMatchObject({
      code: 'strong_authentication_required'
    })
    await expect(downloadPersonalDataHandler({ exportId })).rejects.toMatchObject({
      code: 'strong_authentication_required'
    })
  })
})
