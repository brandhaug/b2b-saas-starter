// Promise-native vendor boundary: test the SDK protocol and preserve rejected operations.
// oxlint-disable effect/noAsyncFunction, effect/noTestLifecycleHooks, effect/noGlobals
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { Schema } from 'effect'
import {
  captureMonitoringSignal,
  captureOperationalSnapshot,
  withCronMonitor
} from './providers.ts'

const decodeJsonLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

// Failure modes: thrown failures must propagate,
// successful cron completion and zero snapshots must remain visible without credentials.
const output = vi.spyOn(console, 'log').mockImplementation(() => {})
const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
beforeEach(() => {
  vi.clearAllMocks()
})

describe('operator telemetry boundary', () => {
  it('adds sanitized deployment identity without changing operational payloads', async () => {
    const identity = {
      service: 'background',
      environment: 'production',
      commitHash: 'abc123',
      serviceVersion: 'build-1',
      traceId: 'trace-1'
    }
    await withCronMonitor('drill', () => Promise.resolve(), identity)
    await captureOperationalSnapshot({ failures: 0 }, identity)
    await captureMonitoringSignal('queue_exhausted', { attempts: 3 }, identity)
    expect(output.mock.calls.map(([line]) => decodeJsonLine(String(line)))).toEqual([
      {
        ...identity,
        event: 'cron.check_in',
        monitorSlug: 'drill',
        status: 'in_progress'
      },
      { ...identity, event: 'cron.check_in', monitorSlug: 'drill', status: 'ok' },
      { ...identity, event: 'operations.snapshot', values: { failures: 0 } }
    ])
    expect(errors.mock.calls.map(([line]) => decodeJsonLine(String(line)))).toEqual([
      {
        ...identity,
        event: 'operations.failure',
        signal: 'queue_exhausted',
        evidence: { attempts: 3 }
      }
    ])
  })

  it('sends failed and recovered completion check-ins while preserving the job failure', async () => {
    await expect(
      withCronMonitor('drill', () => Promise.reject(new Error('fault')))
    ).rejects.toThrow('fault')
    await withCronMonitor('drill', () => Promise.resolve())
    expect(output.mock.calls.map(([line]) => decodeJsonLine(String(line)))).toEqual([
      { event: 'cron.check_in', monitorSlug: 'drill', status: 'in_progress' },
      { event: 'cron.check_in', monitorSlug: 'drill', status: 'in_progress' },
      { event: 'cron.check_in', monitorSlug: 'drill', status: 'ok' }
    ])
    expect(errors.mock.calls.map(([line]) => decodeJsonLine(String(line)))).toEqual([
      { event: 'cron.check_in', monitorSlug: 'drill', status: 'error' }
    ])
  })

  it('leaves provider-free operations and results intact', async () => {
    const result = await withCronMonitor('drill', () => Promise.resolve('done'))
    await captureOperationalSnapshot({ failures: 0 })
    expect(result).toBe('done')
    expect(output).toHaveBeenLastCalledWith(
      JSON.stringify({
        event: 'operations.snapshot',
        service: 'background',
        values: { failures: 0 }
      })
    )
  })
})
