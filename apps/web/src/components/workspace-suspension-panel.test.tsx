import { Button } from './ui/button'
import { useState } from 'react'
import { deferred } from '@/test/deferred'
import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  WorkspaceSuspensionPanel,
  type ReactivateWorkspace,
  type SuspendWorkspace
} from './workspace-suspension-panel'
import { renderWithRouter } from '@/test/router-harness'

describe('WorkspaceSuspensionPanel', () => {
  it('validates form submission and submits trimmed reasons once while pending', async () => {
    const pending = deferred<undefined>()
    const suspend = vi.fn<SuspendWorkspace>().mockReturnValue(pending.promise)
    await renderWithRouter(
      <WorkspaceSuspensionPanel
        workspaceId={WorkspaceId.make('wrk_1')}
        workspaceName="Starter Lab"
        suspension={{ status: 'active' }}
        suspend={suspend}
        reactivate={vi.fn<ReactivateWorkspace>()}
      />
    )
    const form = screen.getByRole('form', { name: 'Starter Lab' })
    fireEvent.submit(form)
    expect(suspend).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Internal reason'), {
      target: { value: '  Review  ' }
    })
    fireEvent.change(screen.getByLabelText('Customer explanation'), {
      target: { value: ' Contact support. ' }
    })
    fireEvent.submit(form)
    fireEvent.submit(form)
    await waitFor(() => expect(suspend).toHaveBeenCalledTimes(1))
    expect(suspend).toHaveBeenCalledWith({
      data: {
        workspaceId: WorkspaceId.make('wrk_1'),
        internalReason: 'Review',
        customerExplanation: 'Contact support.'
      }
    })
    pending.resolve(undefined)
  })

  it('keeps drafts after a refused suspension but clears them on each status change', async () => {
    const suspend = vi.fn<SuspendWorkspace>().mockRejectedValue(new Error('offline'))
    function Panel() {
      const [active, setActive] = useState(true)
      return (
        <>
          <WorkspaceSuspensionPanel
            workspaceId={WorkspaceId.make('wrk_1')}
            workspaceName="Starter Lab"
            suspension={{ status: active ? 'active' : 'suspended' }}
            suspend={suspend}
            reactivate={vi.fn()}
          />
          <Button type="button" onClick={() => setActive(!active)}>
            Refresh status
          </Button>
        </>
      )
    }
    await renderWithRouter(<Panel />)
    fireEvent.change(screen.getByLabelText('Internal reason'), {
      target: { value: 'Review' }
    })
    fireEvent.change(screen.getByLabelText('Customer explanation'), {
      target: { value: 'Contact us' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Suspend workspace' }))
    await screen.findByText('Could not suspend the workspace. Try again.')
    expect(screen.getByLabelText('Internal reason')).toHaveProperty('value', 'Review')
    expect(screen.getByLabelText('Customer explanation')).toHaveProperty(
      'value',
      'Contact us'
    )
    fireEvent.click(screen.getByText('Refresh status'))
    expect(screen.getByLabelText('Internal reason')).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: 'Reactivate workspace' })).toHaveProperty(
      'disabled',
      true
    )
    fireEvent.change(screen.getByLabelText('Internal reason'), {
      target: { value: 'Restored' }
    })
    fireEvent.click(screen.getByText('Refresh status'))
    expect(screen.getByLabelText('Internal reason')).toHaveProperty('value', '')
    expect(screen.getByLabelText('Customer explanation')).toHaveProperty('value', '')
  })

  it('requires both reasons and keeps the internal note separate', async () => {
    const suspend = vi.fn<SuspendWorkspace>().mockResolvedValue(undefined)
    const reactivate = vi.fn<ReactivateWorkspace>().mockResolvedValue(undefined)
    await renderWithRouter(
      <WorkspaceSuspensionPanel
        workspaceId={WorkspaceId.make('wrk_1')}
        workspaceName="Starter Lab"
        suspension={{ status: 'active' }}
        suspend={suspend}
        reactivate={reactivate}
      />
    )

    const submit = screen.getByRole('button', { name: 'Suspend workspace' })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('Internal reason'), {
      target: { value: 'Abuse review' }
    })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('Customer explanation'), {
      target: { value: 'Please contact support.' }
    })
    expect(submit.hasAttribute('disabled')).toBe(false)
    fireEvent.click(submit)
    await waitFor(() => {
      expect(suspend).toHaveBeenCalledWith({
        data: {
          workspaceId: WorkspaceId.make('wrk_1'),
          internalReason: 'Abuse review',
          customerExplanation: 'Please contact support.'
        }
      })
    })
  })

  it('offers an idempotent reactivation action for suspended state', async () => {
    const suspend = vi.fn<SuspendWorkspace>().mockResolvedValue(undefined)
    const reactivate = vi.fn<ReactivateWorkspace>().mockResolvedValue(undefined)
    await renderWithRouter(
      <WorkspaceSuspensionPanel
        workspaceId={WorkspaceId.make('wrk_1')}
        workspaceName="Starter Lab"
        suspension={{ status: 'suspended', suspendedAt: '2026-09-07T10:00:00Z' }}
        suspend={suspend}
        reactivate={reactivate}
      />
    )

    fireEvent.change(screen.getByLabelText('Internal reason'), {
      target: { value: 'Reactivate workspace' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate workspace' }))
    await waitFor(() => {
      expect(reactivate).toHaveBeenCalledWith({
        data: {
          workspaceId: WorkspaceId.make('wrk_1'),
          internalReason: 'Reactivate workspace'
        }
      })
    })
    expect(suspend).not.toHaveBeenCalled()
  })
})
