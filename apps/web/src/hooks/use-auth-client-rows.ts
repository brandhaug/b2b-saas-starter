import { useQuery, type QueryObserverResult } from '@tanstack/react-query'
import { useClientValue } from '@/lib/client-only-value'
import { causeMessage } from '@/lib/cause-message'
import { authFailure, type AuthResult } from '@/lib/auth-result'
import { copyForAuthCode } from '@/lib/auth-error-copy'
import { useServerAction, type ServerAction } from '@/hooks/use-server-action'

type AuthClientRows<Row> = {
  readonly hydrated: boolean
  readonly rows: ReadonlyArray<Row> | undefined
  readonly loadError: string | null
  readonly isPending: boolean
  readonly refetch: () => Promise<QueryObserverResult>
}

/** Better Auth makes relative requests, so wait for browser hydration before reading. */
export function useAuthClientRows<Record, Row>({
  queryKey,
  list,
  toRows,
  loadFailedMessage
}: {
  readonly queryKey: ReadonlyArray<unknown>
  readonly list: () => Promise<AuthResult<ReadonlyArray<Record>>>
  readonly toRows: (records: ReadonlyArray<Record>) => Array<Row>
  readonly loadFailedMessage: string
}): AuthClientRows<Row> {
  const hydrated = useClientValue(() => true, false)
  const {
    data: rows,
    error: queryError,
    isPending,
    refetch
  } = useQuery({
    queryKey,
    queryFn: async (): Promise<Array<Row>> => {
      const result = await list()
      if (result.error) {
        // The table's sentence for a known code, the panel's own
        // load-failed message otherwise — never the raw `error.message`,
        // which is whatever the far end put on the wire.
        return authFailure(copyForAuthCode(result.error) ?? loadFailedMessage)
      }
      return toRows(result.data ?? [])
    },
    enabled: hydrated,
    retry: false,
    // Share reads for a minute and skip focus refetches. Local mutations refresh explicitly.
    staleTime: 60_000,
    refetchOnWindowFocus: false
  })

  return {
    hydrated,
    rows,
    loadError: queryError ? causeMessage(queryError, loadFailedMessage) : null,
    isPending,
    refetch
  }
}

/** The query owns this list, so refresh it without invalidating the route. */
export function useAuthClientAction<Input, ActionValue>({
  refetch,
  call,
  failureMessage
}: {
  readonly refetch: () => Promise<QueryObserverResult>
  readonly call: (input: Input) => Promise<ActionValue>
  readonly failureMessage: string
}): ServerAction<Input, ActionValue> {
  return useServerAction(call, {
    failureMessage,
    invalidate: false,
    onSuccess: async () => {
      await refetch()
    }
  })
}
