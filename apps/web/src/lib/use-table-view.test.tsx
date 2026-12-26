import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vite-plus/test'

import { Schema } from 'effect'
import { Button } from '@/components/ui/button'
import { renderWithRouter } from '@/test/router-harness'
import { useTableView } from './use-table-view'
import { parseTableView, type TableViewField } from './table-view'

const fields: ReadonlyArray<TableViewField> = [
  { id: 'name', label: 'Name', kind: 'text' }
]

function Harness({ resetPage = true }: { readonly resetPage?: boolean }) {
  const { view, setView } = useTableView('members', fields, resetPage)
  return (
    <Button
      type="button"
      onClick={() =>
        setView({
          ...view,
          filters: [{ field: 'name', operator: 'contains', value: 'a' }]
        })
      }
    >
      {view.filters.length}
    </Button>
  )
}

const decodeViews = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
)

describe('useTableView', () => {
  it('round-trips an edited table when 24 other tables are already saved', async () => {
    const saved = JSON.stringify({ match: 'any', filters: [], sorts: [] })
    const views = Object.fromEntries(
      Array.from({ length: 24 }, (_, index) => [`other-${index}`, saved])
    )
    const { router } = await renderWithRouter(<Harness />, {
      initialEntry: `/?tableViews=${encodeURIComponent(JSON.stringify(views))}`
    })
    fireEvent.click(screen.getByRole('button'))
    await screen.findByRole('button', { name: '1' })
    const updated = decodeViews(router.state.location.search.tableViews)
    expect(Object.keys(updated)).toHaveLength(24)
    expect(parseTableView(updated.members, fields).filters).toEqual([
      { field: 'name', operator: 'contains', value: 'a' }
    ])
    expect(updated['other-0']).toBe(saved)
  })

  it('composes two functional updates before a rerender', async () => {
    function RapidUpdates() {
      const { view, setView } = useTableView('members', fields, false)
      return (
        <Button
          onClick={() => {
            setView((current) => ({ ...current, match: 'any' }))
            setView((current) => ({
              ...current,
              sorts: [{ field: 'name', direction: 'desc' }]
            }))
          }}
        >
          {view.match}:{view.sorts.length}
        </Button>
      )
    }
    await renderWithRouter(<RapidUpdates />)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByRole('button').textContent).toBe('any:1'))
  })

  it('preserves another list pagination when this table does not use URL pagination', async () => {
    const { router } = await renderWithRouter(<Harness resetPage={false} />, {
      initialEntry: '/?page=3&invitationQuery=invite'
    })
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() =>
      expect(router.state.location.search.tableViews).toContain('members')
    )
    expect(String(router.state.location.search.page)).toBe('3')
    expect(router.state.location.search.invitationQuery).toBe('invite')
  })

  it('reads one table from the map and preserves unrelated search state', async () => {
    const serialized = encodeURIComponent(
      JSON.stringify({
        members: JSON.stringify({
          match: 'any',
          filters: [],
          sorts: [{ field: 'name', direction: 'desc' }]
        }),
        other: JSON.stringify({ match: 'any', filters: [], sorts: [] })
      })
    )
    const { router } = await renderWithRouter(<Harness />, {
      initialEntry: `/?query=keep&page=3&tableViews=${serialized}`
    })
    expect(screen.getByRole('button').textContent).toBe('0')
    fireEvent.click(screen.getByRole('button'))
    await screen.findByRole('button', { name: '1' })
    const updated = decodeViews(router.state.location.search.tableViews)
    expect(parseTableView(updated.members, fields)).toEqual({
      match: 'any',
      filters: [{ field: 'name', operator: 'contains', value: 'a' }],
      sorts: [{ field: 'name', direction: 'desc' }]
    })
    expect(updated.other).toBe(JSON.stringify({ match: 'any', filters: [], sorts: [] }))
    expect(router.state.location.search.query).toBe('keep')
    expect(router.state.location.search.page).toBeUndefined()
  })
})
