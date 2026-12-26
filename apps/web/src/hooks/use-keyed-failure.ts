import { useEffect, useRef, useState } from 'react'
import { type ServerActionOutcome } from './use-server-action'

/**
 * Only the latest request owns feedback. Keep it visible during a retry,
 * then replace it with the failure or refresh warning, or clear on success.
 */
export function useKeyedFailure<K>() {
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current += 1
    },
    []
  )
  const [failure, setFailure] = useState<{
    readonly key: K
    readonly message: string
  } | null>(null)

  async function runWith<A>(
    key: K,
    run: () => Promise<ServerActionOutcome<A>>
  ): Promise<void> {
    const current = ++request.current
    const outcome = await run()
    if (current !== request.current) {
      return
    }
    const message = outcome.ok ? outcome.refreshError : outcome.message
    setFailure(message === undefined ? null : { key, message })
  }

  return { failure, runWith }
}
