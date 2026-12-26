import { type McpClientConnection } from '@b2b-saas-starter/capabilities/developer-platform/mcp-client-connections'
import { useServerAction } from '@/hooks/use-server-action'
import { AccountRowConfirmation } from '@/components/account-row-confirmation'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle
} from '@/components/ui/item'
import { ActionFeedback } from '@/components/page/action-feedback'
import { ListSection } from '@/components/page/panel'
import { formatCalendarDate } from '@/lib/format-date'
import { m } from '@b2b-saas-starter/i18n/messages'

/** The one server call this panel makes, as a port — a test drives it with a plain function. */
export type RevokeMcpClient = (input: {
  readonly data: { readonly connectionId: string }
}) => Promise<boolean>

/**
 * The account page's connected MCP clients (ADR 0068): every OAuth consent the
 * user holds, each bound to one workspace, with revoke. The list comes from
 * the route loader, so a successful revoke invalidates the route rather than
 * keeping its own copy.
 */
export function McpClientsPanel({
  connections,
  revoke
}: {
  readonly connections: ReadonlyArray<McpClientConnection>
  readonly revoke: RevokeMcpClient
}) {
  const act = useServerAction(
    (connectionId: string) => revoke({ data: { connectionId } }),
    { failureMessage: m.mcp_connection_revoke_failed() }
  )

  return (
    <ListSection
      title={m.connected_clients()}
      footer={<ActionFeedback error={act.error} />}
    >
      {connections.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{m.empty_no_clients()}</EmptyTitle>
            <EmptyDescription>{m.mcp_empty_description()}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup>
          {connections.map((connection) => {
            const label = connection.client.name ?? connection.client.clientId
            return (
              <Item key={connection.id} variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle>
                    {label}
                    {connection.workspace ? (
                      <span className="text-muted-foreground">
                        {' '}
                        · {connection.workspace.name}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {' '}
                        · {m.workspace_removed()}
                      </span>
                    )}
                  </ItemTitle>
                  <ItemDescription>
                    {connection.resources?.length ? (
                      <span className="block wrap-anywhere">
                        {connection.resources.join(', ')}
                      </span>
                    ) : null}
                    {connection.scopes.join(' ')} ·{' '}
                    {m.mcp_granted_since({
                      date: formatCalendarDate(connection.grantedAt)
                    })}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <AccountRowConfirmation
                    name={m.revoke_named({ name: label })}
                    trigger={m.action_revoke()}
                    description={m.mcp_revoke_description({
                      workspace: connection.workspace?.name ?? m.the_workspace()
                    })}
                    confirm={m.revoke_access()}
                    pending={act.pending}
                    onConfirm={() => act.run(connection.id)}
                  />
                </ItemActions>
              </Item>
            )
          })}
        </ItemGroup>
      )}
    </ListSection>
  )
}
