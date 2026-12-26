import { deferred } from '@/test/deferred'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vite-plus/test'
import { useKeyedFailure } from './use-keyed-failure'
import { type ServerActionOutcome } from './use-server-action'

function deferredOutcome<A>() {
  const { promise, resolve: settle } = deferred<ServerActionOutcome<A>>()
  return { settle, run: () => promise }
}

async function settleAct(pending: Promise<void>): Promise<void> {
  await act(async () => {
    await pending
  })
}

describe('useKeyedFailure', () => {
  it('ignores an earlier success after a newer request fails', async () => {
    const first = deferredOutcome<null>()
    const second = deferredOutcome<null>()
    const { result } = renderHook(() => useKeyedFailure<string>())
    let oldRun!: Promise<void>
    let newRun!: Promise<void>
    act(() => {
      oldRun = result.current.runWith('old', first.run)
      newRun = result.current.runWith('new', second.run)
    })
    second.settle({ ok: false, message: 'new failure' })
    await settleAct(newRun)
    first.settle({ ok: true, value: null })
    await settleAct(oldRun)
    expect(result.current.failure).toEqual({ key: 'new', message: 'new failure' })
  })

  it('keeps the previous failure visible while the next run is in flight', async () => {
    const first = deferredOutcome<null>()
    const second = deferredOutcome<number>()
    const { result } = renderHook(() => useKeyedFailure<string>())

    let settled = Promise.resolve()
    act(() => {
      settled = result.current.runWith('row-1', first.run)
    })
    first.settle({ ok: false, message: 'rename failed' })
    await settleAct(settled)
    expect(result.current.failure).toEqual({ key: 'row-1', message: 'rename failed' })

    let retry = Promise.resolve()
    act(() => {
      retry = result.current.runWith('row-1', second.run)
    })
    expect(result.current.failure).toEqual({ key: 'row-1', message: 'rename failed' })

    second.settle({ ok: true, value: 1 })
    await settleAct(retry)
    expect(result.current.failure).toBeNull()
  })

  it('replaces the failure with the settling run’s own key and message', async () => {
    const run = deferredOutcome<null>()
    const { result } = renderHook(() => useKeyedFailure<string>())

    await act(() =>
      result.current.runWith('row-1', async () => ({
        ok: false,
        message: 'rename failed'
      }))
    )
    expect(result.current.failure).toEqual({ key: 'row-1', message: 'rename failed' })

    let settled = Promise.resolve()
    act(() => {
      settled = result.current.runWith('row-2', run.run)
    })
    run.settle({ ok: false, message: 'remove failed' })
    await settleAct(settled)
    expect(result.current.failure).toEqual({ key: 'row-2', message: 'remove failed' })
  })

  it('pins the refresh warning to the committed row without repeating the write', async () => {
    const { result } = renderHook(() => useKeyedFailure<string>())
    let writes = 0
    await act(() =>
      result.current.runWith('row-1', async () => ({
        ok: true,
        value: ++writes,
        refreshError: 'Completed. Reload to see changes.'
      }))
    )
    expect(writes).toBe(1)
    expect(result.current.failure).toEqual({
      key: 'row-1',
      message: 'Completed. Reload to see changes.'
    })
  })
})
