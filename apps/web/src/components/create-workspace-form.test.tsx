import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'
import { CreateWorkspaceForm, type CreateWorkspace } from './create-workspace-form'
import { renderWithRouter } from '@/test/router-harness'

const createdWorkspace = {
  id: WorkspaceId.make('wrk_new'),
  slug: 'acme-corp',
  name: 'Acme Corp',
  planId: 'starter'
}

async function renderForm(createWorkspace: CreateWorkspace) {
  return renderWithRouter(<CreateWorkspaceForm createWorkspace={createWorkspace} />)
}

describe('CreateWorkspaceForm', () => {
  it('submits the name and slug through its port', async () => {
    const createWorkspace = vi.fn<CreateWorkspace>().mockResolvedValue(createdWorkspace)
    await renderForm(createWorkspace)

    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Acme Corp' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }))

    // The slug mirrored the typed name without the visitor touching that field.
    await waitFor(() =>
      expect(screen.getByLabelText('Workspace URL')).toHaveProperty('value', '')
    )
    expect(createWorkspace).toHaveBeenCalledWith({
      data: { name: 'Acme Corp', slug: 'acme-corp' }
    })
  })

  it('keeps a slug the visitor edited by hand', async () => {
    const createWorkspace = vi.fn<CreateWorkspace>().mockResolvedValue({
      ...createdWorkspace,
      name: 'Something Else',
      slug: 'my-slug'
    })
    await renderForm(createWorkspace)

    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Something' }
    })
    fireEvent.change(screen.getByLabelText('Workspace URL'), {
      target: { value: 'my-slug' }
    })
    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Something Else' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }))

    await waitFor(() =>
      expect(screen.getByLabelText('Workspace URL')).toHaveProperty('value', '')
    )
    expect(createWorkspace).toHaveBeenCalledWith({
      data: { name: 'Something Else', slug: 'my-slug' }
    })
  })

  it('refuses an invalid slug locally instead of calling the server', async () => {
    const createWorkspace = vi.fn<CreateWorkspace>()
    await renderForm(createWorkspace)

    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Acme Corp' }
    })
    fireEvent.change(screen.getByLabelText('Workspace URL'), {
      target: { value: 'Bad Slug!' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }))

    expect(await screen.findByText(/Use lowercase letters/)).not.toBeNull()
    expect(createWorkspace).not.toHaveBeenCalled()
  })

  it('rejects a two-character suggestion and accepts a three-character URL', async () => {
    const createWorkspace = vi.fn<CreateWorkspace>().mockResolvedValue(createdWorkspace)
    await renderForm(createWorkspace)
    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'AB' }
    })
    const submit = screen.getByRole('button', { name: 'Create workspace' })
    fireEvent.click(submit)
    await screen.findByText(/3 to 40 characters/)
    expect(createWorkspace).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Workspace URL'), {
      target: { value: 'abc' }
    })
    fireEvent.click(submit)
    await waitFor(() =>
      expect(screen.getByLabelText('Workspace URL')).toHaveProperty('value', '')
    )
    expect(createWorkspace).toHaveBeenCalledWith({
      data: { name: 'AB', slug: 'abc' }
    })
  })

  it('shows the failure message when the port rejects', async () => {
    const createWorkspace = vi
      .fn<CreateWorkspace>()
      .mockRejectedValue(new Error('slug already in use'))
    await renderForm(createWorkspace)

    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Acme Corp' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }))

    await screen.findByText('Failed to create workspace')
  })
})
