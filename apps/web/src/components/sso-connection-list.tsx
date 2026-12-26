import { type SsoConnection } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'

import { ConfirmButton } from '@/components/confirm-button'
import { ActionFeedback } from '@/components/page/action-feedback'
import { Identifier } from '@/components/page/identifier'
import { ListSection } from '@/components/page/panel'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { type ServerAction } from '@/hooks/use-server-action'
import {
  type SsoTestResult,
  type UpdateSsoConnectionInput
} from '@/lib/server/workspace-sso'
import { enabledVariant } from '@/lib/badge-variants'
import { roleLabel } from '@/lib/value-labels'
import { m } from '@b2b-saas-starter/i18n/messages'

type ConnectionActions = {
  readonly workspaceSlug: string
  readonly canUpdate: boolean
  readonly canRemove: boolean
  readonly update: ServerAction<UpdateSsoConnectionInput, SsoConnection | null>
  readonly remove: ServerAction<string, boolean>
  readonly test: ServerAction<string, SsoTestResult>
}

/**
 * The list half of the SSO panel: the connections and their per-row verdicts.
 * Gated per statement — `canUpdate` shows the test/enable/require-SSO
 * controls, `canRemove` the removal — and every control's action is
 * re-checked on the server. Presentation only.
 */
export function ConnectionList({
  connections,
  testResult,
  ...actions
}: ConnectionActions & {
  readonly connections: ReadonlyArray<SsoConnection>
  readonly testResult: ({ readonly providerId: string } & SsoTestResult) | null
}) {
  const { update, remove, test } = actions
  return (
    <ListSection
      title={m.sso_connections()}
      footer={
        <>
          {/* Stacked, not merged: each mutation's failure renders in its own
              alert, the same idiom the sessions panel uses. */}
          <ActionFeedback error={update.error} />
          <ActionFeedback error={remove.error} />
          <ActionFeedback error={test.error} />
        </>
      }
    >
      {connections.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{m.empty_no_sso()}</EmptyTitle>
            <EmptyDescription>{m.sso_empty_description()}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup>
          {connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              {...actions}
              connection={connection}
              testResult={testResult?.providerId === connection.id ? testResult : null}
            />
          ))}
        </ItemGroup>
      )}
    </ListSection>
  )
}

const testTitles = {
  passed: m.sso_connection_test_passed,
  failed: m.sso_connection_test_failed,
  endpoints_changed: m.sso_connection_endpoints_changed
}

function ConnectionRow({
  workspaceSlug,
  connection,
  canUpdate,
  canRemove,
  testResult,
  update,
  remove,
  test
}: ConnectionActions & {
  readonly connection: SsoConnection
  readonly testResult: SsoTestResult | null
}) {
  const busy = update.pending || test.pending || remove.pending
  return (
    <Item variant="outline" size="sm">
      <ItemContent>
        <ItemTitle>
          <Identifier>{connection.domain}</Identifier>
        </ItemTitle>
        {/* The issuer is the value an owner checks against their IdP, so it
            wraps in full on its own line instead of clamping mid-URL. */}
        <ItemDescription>{connection.issuer}</ItemDescription>
        <ItemDescription>
          {/* The provider id is what owners paste into their IdP config, so it
              renders as a copyable identifier, not prose. */}
          <Identifier>{connection.id}</Identifier>
          {' · '}
          {connection.protocol.toUpperCase()}
          {connection.clientIdLastFour === null ? null : (
            <>
              {' · '}
              <span className="whitespace-nowrap">
                {m.sso_connection_client({ id: connection.clientIdLastFour })}
              </span>
            </>
          )}
          {' · '}
          {m.sso_connection_joins()} {roleLabel(connection.defaultWorkspaceRole)}
        </ItemDescription>
        {testResult === null ? null : (
          <Alert variant={testResult.outcome === 'failed' ? 'destructive' : 'default'}>
            <AlertTitle>{testTitles[testResult.outcome]()}</AlertTitle>
            {testResult.outcome === 'failed' && (
              <AlertDescription>{testResult.message}</AlertDescription>
            )}
            {testResult.outcome === 'endpoints_changed' && (
              <AlertDescription>{m.sso_connection_endpoints_check()}</AlertDescription>
            )}
          </Alert>
        )}
      </ItemContent>
      <ItemActions>
        <Badge variant={enabledVariant(connection.enabled)}>
          {connection.enabled
            ? m.sso_connection_routing()
            : m.sso_connection_disabled()}
        </Badge>
        {canUpdate ? (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => test.run(connection.id)}
            >
              {test.pendingInput === connection.id ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {m.sso_connection_test()}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                update.run({
                  workspaceSlug,
                  providerId: connection.id,
                  enabled: !connection.enabled
                })
              }
            >
              {connection.enabled
                ? m.sso_connection_disable()
                : m.sso_connection_enable()}
            </Button>
          </>
        ) : null}
        {canRemove ? (
          <ConfirmButton
            label={m.action_remove()}
            confirmLabel={m.sso_connection_remove()}
            busy={busy}
            onConfirm={() => remove.run(connection.id)}
            target={connection.domain}
          />
        ) : null}
      </ItemActions>
      {canUpdate ? (
        <ItemActions className="flex items-center gap-2">
          <Switch
            id={`require-sso-${connection.id}`}
            checked={connection.requireSso}
            disabled={busy}
            onCheckedChange={(checked) =>
              update.run({
                workspaceSlug,
                providerId: connection.id,
                requireSso: checked
              })
            }
          />
          <Label htmlFor={`require-sso-${connection.id}`} variant="hint">
            {m.sso_connection_require()}
          </Label>
        </ItemActions>
      ) : null}
    </Item>
  )
}
