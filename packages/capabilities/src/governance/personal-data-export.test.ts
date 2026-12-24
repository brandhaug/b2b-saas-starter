import { describe, expect, it } from 'vite-plus/test'

import {
  personalDataExportExpiresAt,
  PERSONAL_DATA_EXPORT_TTL_MS
} from './personal-data-export.ts'

describe('personal data export lifecycle', () => {
  it('births every archive with the same TTL horizon', () => {
    const now = 1_800_000_000_000
    expect(personalDataExportExpiresAt(now)).toBe(now + PERSONAL_DATA_EXPORT_TTL_MS)
    expect(PERSONAL_DATA_EXPORT_TTL_MS).toBe(24 * 60 * 60 * 1000)
  })
})
