import { describe, expect, it, vi } from 'vite-plus/test'

import {
  applyTableView,
  defaultTableView,
  parseTableView,
  type TableView,
  type TableViewField
} from './table-view'

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control request locale and time zone without a browser session.
vi.mock('./i18n', () => ({ presentationSettings: () => ({ timeZone: zone.value }) }))
const zone = vi.hoisted(() => ({ value: 'UTC' }))

const fields: ReadonlyArray<TableViewField> = [
  { id: 'name', label: 'Name', kind: 'text' },
  {
    id: 'status',
    label: 'Status',
    kind: 'select',
    options: [{ value: 'open', label: 'Open' }]
  }
]

describe('table view model', () => {
  it('treats negative contains as the complement and uses case-insensitive text predicates', () => {
    const rows = [{ name: null }, { name: 'Alpha' }, { name: 'BETA' }]
    // The server adapters share these semantics (capabilities
    // `internal/table-filter.ts`): an empty value does not contain the text.
    expect(
      applyTableView(
        rows,
        {
          ...defaultTableView,
          filters: [{ field: 'name', operator: 'notContains', value: 'ALP' }]
        },
        (row) => row.name
      )
    ).toEqual([rows[0], rows[2]])
    expect(
      applyTableView(
        rows,
        {
          ...defaultTableView,
          filters: [{ field: 'name', operator: 'is', value: 'beta' }]
        },
        (row) => row.name
      )
    ).toEqual([rows[2]])
  })

  it('folds text case the way the quick search does, beyond ASCII', () => {
    const rows = [{ name: 'Øyvind Hansen' }, { name: 'Oyvind' }]
    const view: TableView = {
      ...defaultTableView,
      filters: [{ field: 'name', operator: 'contains', value: 'øyvind' }]
    }
    expect(applyTableView(rows, view, (row) => row.name, fields)).toEqual([rows[0]])
    expect(
      applyTableView(
        rows,
        { ...defaultTableView, query: 'øyvind' },
        () => '',
        fields,
        (row) => row.name
      )
    ).toEqual([rows[0]])
  })

  it('filters a text field by its declared kind when the cell holds a number', () => {
    const rows = [{ name: 101 }, { name: 22 }]
    const view: TableView = {
      ...defaultTableView,
      filters: [{ field: 'name', operator: 'contains', value: '1' }]
    }
    expect(applyTableView(rows, view, (row) => row.name, fields)).toEqual([rows[0]])
  })

  it('preserves any/all, null inequality, and stable sort priority', () => {
    const rows = [
      { name: 'Beta', rank: 2 },
      { name: 'Alpha', rank: 1 },
      { name: null, rank: 1 },
      { name: 'Alpha', rank: 1 }
    ]
    function getValue(row: (typeof rows)[number], field: string) {
      return field === 'name' ? row.name : row.rank
    }
    const view: TableView = {
      match: 'any',
      filters: [
        { field: 'name', operator: 'is', value: 'Beta' },
        { field: 'rank', operator: 'is', value: '1' }
      ],
      sorts: [
        { field: 'rank', direction: 'asc' },
        { field: 'name', direction: 'asc' }
      ]
    }
    expect(applyTableView(rows, view, getValue)).toEqual([
      rows[1],
      rows[3],
      rows[2],
      rows[0]
    ])
    expect(applyTableView(rows, { ...view, match: 'all' }, getValue)).toEqual([])
    expect(
      applyTableView(
        rows,
        {
          ...defaultTableView,
          filters: [{ field: 'name', operator: 'isNot', value: 'Alpha' }]
        },
        getValue
      )
    ).toEqual([rows[0], rows[2]])
  })

  it('ignores malformed and unknown entries', () => {
    const serialized = JSON.stringify({
      match: 'wat',
      filters: [
        { field: 'missing', operator: 'contains', value: 'x' },
        { field: 'name', operator: 'contains', value: 'x' },
        { field: 'name', operator: 'wat', value: 'x' }
      ],
      sorts: [
        { field: 'status', direction: 'desc' },
        { field: 'missing', direction: 'asc' }
      ]
    })
    expect(parseTableView(serialized, fields)).toEqual({
      match: 'all',
      filters: [{ field: 'name', operator: 'contains', value: 'x' }],
      sorts: [{ field: 'status', direction: 'desc' }]
    })
  })

  it('keeps one visible condition for each field from URL state', () => {
    const serialized = JSON.stringify({
      filters: [
        { field: 'name', operator: 'contains', value: 'first' },
        { field: 'name', operator: 'is', value: 'hidden' },
        { field: 'status', operator: 'is', value: 'open' }
      ]
    })
    expect(parseTableView(serialized, fields).filters).toEqual([
      { field: 'name', operator: 'contains', value: 'first' },
      { field: 'status', operator: 'is', value: 'open' }
    ])
  })

  it('does not filter on incomplete value filters', () => {
    const rows = [{ name: 'Beta' }, { name: 'Alpha' }]
    const view = {
      ...defaultTableView,
      filters: [{ field: 'name', operator: 'contains' as const, value: '' }]
    }
    expect(applyTableView(rows, view, (row) => row.name)).toEqual(rows)
  })

  it('compares date filters by calendar day', () => {
    const rows = [
      { at: new Date('2025-03-10T12:00:00Z') },
      { at: new Date('2025-03-11T12:00:00Z') }
    ]
    const after = {
      ...defaultTableView,
      filters: [{ field: 'at', operator: 'after' as const, value: '2025-03-10' }]
    }
    const equal = {
      ...defaultTableView,
      filters: [{ field: 'at', operator: 'is' as const, value: '2025-03-10' }]
    }
    expect(applyTableView(rows, after, (row) => row.at)).toEqual([rows[1]])
    expect(applyTableView(rows, equal, (row) => row.at)).toEqual([rows[0]])
  })

  it('matches the displayed calendar day in the account time zone', () => {
    zone.value = 'America/Los_Angeles'
    const rows = [
      { at: new Date('2026-05-16T00:00:00Z') },
      { at: new Date('2026-05-16T12:00:00Z') }
    ]
    const view: TableView = {
      ...defaultTableView,
      filters: [{ field: 'at', operator: 'is', value: '2026-05-15' }]
    }
    expect(applyTableView(rows, view, (row) => row.at)).toEqual([rows[0]])
    zone.value = 'UTC'
  })
})
