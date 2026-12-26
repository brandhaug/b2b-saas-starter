import { describe, expect, it } from 'vite-plus/test'

import { nextSynchronizationStatus } from './synchronization-status.ts'

describe('nextSynchronizationStatus', () => {
  it('marks a commit with aligned seats current', () => {
    expect(nextSynchronizationStatus({ kind: 'commit', seatsAligned: true })).toBe(
      'current'
    )
  })

  it('keeps a commit with seat drift pending', () => {
    expect(nextSynchronizationStatus({ kind: 'commit', seatsAligned: false })).toBe(
      'pending'
    )
  })

  it('classifies a plain failure delayed and a conflict conflict', () => {
    expect(nextSynchronizationStatus({ kind: 'failure', conflict: false })).toBe(
      'delayed'
    )
    expect(nextSynchronizationStatus({ kind: 'failure', conflict: true })).toBe(
      'conflict'
    )
  })

  it('marks an opened checkout claim pending', () => {
    expect(nextSynchronizationStatus({ kind: 'checkout_claim_opened' })).toBe('pending')
  })

  it('marks verified customer absence current', () => {
    expect(nextSynchronizationStatus({ kind: 'customer_absence_verified' })).toBe(
      'current'
    )
  })
})
