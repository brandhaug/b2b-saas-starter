import {
  WorkspaceAssistantConversations,
  type PersistentAssistant
} from './workspace-assistant-conversations'
import { useState } from 'react'
import { skipToken, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ActionFeedback } from './page/action-feedback'
import { causeMessage } from '@/lib/cause-message'
import { PageHeader } from '@/components/page/page-header'
import { Panel } from '@/components/page/panel'
import { WorkspaceCrumb } from '@/components/page/workspace-crumb'
import { WorkspaceShell } from '@/components/workspace-shell'
import { viewerCan } from '@/lib/permissions'
import { type AssistantPagePayload } from '@/lib/server/assistant'
import {
  WorkspaceAssistantInvestigation,
  type AssistantInvestigationPorts
} from './workspace-assistant-investigation'
import { m } from '@b2b-saas-starter/i18n/messages'

type AssistantPageProps = {
  readonly persistent?: PersistentAssistant | undefined
  readonly workspaceSlug: string
  readonly data: AssistantPagePayload
  readonly systemRole?: string | null | undefined
  readonly investigation?: AssistantInvestigationPorts | undefined
  readonly selectedDeliveryId?: string | undefined
  readonly selectedTaskId?: string | undefined
  readonly onSelectTask?: ((taskId: string) => void) | undefined
}

export function WorkspaceAssistantPage(props: AssistantPageProps) {
  return (
    <AssistantPage
      key={`${props.persistent?.actorId ?? props.investigation?.actorId ?? ''}:${props.workspaceSlug}`}
      {...props}
    />
  )
}

function AssistantPage({
  workspaceSlug,
  data,
  systemRole,
  investigation,
  selectedDeliveryId,
  selectedTaskId,
  onSelectTask,
  persistent
}: AssistantPageProps) {
  const taskListKey = [
    'assistant-investigation-tasks',
    investigation?.actorId ?? persistent?.actorId,
    workspaceSlug
  ]
  const list = investigation?.list
  const taskList = useQuery({
    queryKey: taskListKey,
    queryFn: list ? () => list(workspaceSlug) : skipToken,
    initialData: investigation?.tasks,
    gcTime: 0,
    retry: false
  })
  const tasks = investigation ? (taskList.data ?? []) : []
  const [localTaskId, setLocalTaskId] = useState<string>()
  const activeTaskId =
    selectedTaskId ??
    localTaskId ??
    (selectedDeliveryId
      ? tasks.find((task) => task.sourceDeliveryId === selectedDeliveryId)?.id
      : tasks[0]?.id)
  function selectTask(taskId: string) {
    if (!onSelectTask) {
      setLocalTaskId(taskId)
    }
    onSelectTask?.(taskId)
  }
  return (
    <WorkspaceShell workspaceSlug={workspaceSlug} systemRole={systemRole} frame={data}>
      <PageHeader
        breadcrumb={<WorkspaceCrumb workspaceSlug={workspaceSlug} />}
        title={m.ai_assistant()}
        description={m.ask_workspace_description()}
      />
      {persistent ? (
        <WorkspaceAssistantConversations
          workspaceSlug={workspaceSlug}
          configured={
            data.configured && viewerCan(data.viewer, { assistant: ['read'] })
          }
          taskId={activeTaskId}
          taskIds={tasks.map((task) => task.id)}
          onSelectTask={selectTask}
          persistent={persistent}
        />
      ) : (
        <Panel
          title={m.nav_assistant()}
          actions={<Badge variant="outline">{m.workspace_not_enabled()}</Badge>}
        >
          <div className="grid gap-3 text-sm text-muted-foreground">
            <p>{m.assistant_chat_unavailable()}</p>
            <p>{m.assistant_unavailable_description()}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                to="/docs/$category/$slug"
                params={{ category: 'getting-started', slug: 'optional-providers' }}
                className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {m.assistant_setup_docs()}
              </Link>
              <span className="text-xs">{m.assistant_example_prompt()}</span>
            </div>
          </div>
        </Panel>
      )}
      {investigation ? (
        <>
          {taskList.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <ActionFeedback
                error={causeMessage(
                  taskList.error,
                  m.assistant_investigations_refresh_failed()
                )}
              />
              <Button
                variant="ghost"
                disabled={taskList.isFetching}
                onClick={() => void taskList.refetch()}
              >
                {m.try_again()}
              </Button>
            </div>
          ) : null}
          <WorkspaceAssistantInvestigation
            key={JSON.stringify([activeTaskId, selectedDeliveryId])}
            taskListKey={taskListKey}
            workspaceSlug={workspaceSlug}
            investigation={{ ...investigation, tasks }}
            modelConfigured={data.configured}
            canReplay={viewerCan(data.viewer, { webhook: ['replay'] })}
            selectedDeliveryId={selectedDeliveryId}
            selectedTaskId={activeTaskId}
            onSelectTask={selectTask}
          />
        </>
      ) : null}
    </WorkspaceShell>
  )
}
