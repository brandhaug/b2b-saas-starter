import { hashSha256 } from '../crypto.ts'
import { Effect, Option, Result, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { type GlobalWebhookDelivery } from './webhook-delivery-admin.ts'
import { type ListPageInput, type Page } from '../internal/keyset-cursor.ts'
import {
  isActiveTableFilter,
  tableFieldOperators,
  type TableFieldKind,
  type TableFilterOperandKind
} from '../internal/table-filter.ts'

const DeliveryViewField = Schema.Literals([
  'endpointUrl',
  'workspace',
  'eventType',
  'status',
  'attempts',
  'lastAttemptAt'
])
export type DeliveryViewField = typeof DeliveryViewField.Type

/**
 * Each column of the global deliveries view: its table-field kind, which
 * fixes the operators it offers and how it compares, and the value a page
 * cursor carries for it. `deliveryColumns`
 * (`webhook-delivery-view.live.ts`) is the SQL side of the same record.
 */
const deliveryFields = {
  endpointUrl: { kind: 'text', value: (row) => row.endpointUrl },
  workspace: { kind: 'text', value: (row) => row.workspace.name },
  eventType: { kind: 'text', value: (row) => row.eventType },
  status: { kind: 'select', value: (row) => row.status },
  attempts: { kind: 'number', value: (row) => row.attempts },
  lastAttemptAt: { kind: 'date', value: (row) => row.lastAttemptAt }
} as const satisfies Record<
  DeliveryViewField,
  {
    readonly kind: TableFieldKind
    readonly value: (row: GlobalWebhookDelivery) => string | number | null
  }
>

/** Schema caps; a full view binds at most 64 filter and 28 cursor parameters. */
export const deliveryViewLimits = { filters: 32, sorts: 6 } as const

const FilterValue = Schema.String.check(Schema.isMaxLength(512))

function fieldFilter<const F extends DeliveryViewField>(field: F) {
  return Schema.Struct({
    field: Schema.Literal(field),
    operator: Schema.Literals(tableFieldOperators[deliveryFields[field].kind]),
    value: FilterValue,
    endValue: Schema.optionalKey(FilterValue)
  })
}

export const DeliveryViewFilter = Schema.Union([
  fieldFilter('endpointUrl'),
  fieldFilter('workspace'),
  fieldFilter('eventType'),
  fieldFilter('status'),
  fieldFilter('attempts'),
  fieldFilter('lastAttemptAt')
])
export type DeliveryViewFilter = typeof DeliveryViewFilter.Type
export const DeliveryView = Schema.Struct({
  match: Schema.Literals(['all', 'any']),
  filters: Schema.Array(DeliveryViewFilter).check(
    Schema.isMaxLength(deliveryViewLimits.filters)
  ),
  sorts: Schema.Array(
    Schema.Struct({
      field: DeliveryViewField,
      direction: Schema.Literals(['asc', 'desc'])
    })
  ).check(Schema.isMaxLength(deliveryViewLimits.sorts))
})
export type DeliveryView = typeof DeliveryView.Type

/** How a field's kind reads its stored value: only `number` compares numerically. */
export function deliveryOperandKind(field: DeliveryViewField): TableFilterOperandKind {
  if (deliveryFields[field].kind === 'number') {
    return 'number'
  }
  return 'text'
}

export type ListGlobalDeliveriesInput = ListPageInput & {
  readonly view?: DeliveryView | undefined
}

export type BoundDeliveryView = DeliveryView & { readonly identity: string }

export const deliveryView = Effect.fn('WebhookDeliveryAdmin.bindView')(function* (
  input: ListGlobalDeliveriesInput | undefined
): Effect.fn.Return<BoundDeliveryView> {
  const view = input?.view ?? { match: 'all', filters: [], sorts: [] }
  // The first direction wins. Repeating a long URL can exhaust the cursor limit.
  let sorts = view.sorts.filter(
    (sort, index, all) => all.findIndex((item) => item.field === sort.field) === index
  )
  if (sorts.length === 0) {
    sorts = [{ field: 'lastAttemptAt', direction: 'desc' }]
  }
  const normalized = {
    match: view.match,
    filters: view.filters.filter(isActiveTableFilter),
    sorts
  }
  // Bound the view component even when all 32 filter values use multibyte text.
  return { ...normalized, identity: yield* hashSha256(encodeView(normalized)) }
})

/**
 * The sortable projection of a field, which cursors carry: numbers padded so
 * they order as text, absent values as `''`.
 */
function deliveryViewValue(
  row: GlobalWebhookDelivery,
  field: DeliveryViewField
): string {
  const value = deliveryFields[field].value(row)
  if (deliveryOperandKind(field) === 'number') {
    return String(value).padStart(20, '0')
  }
  return String(value ?? '')
}

const Cursor = Schema.Struct({
  view: Schema.String,
  values: Schema.Array(Schema.String).check(
    Schema.isMaxLength(deliveryViewLimits.sorts)
  ),
  id: Schema.NonEmptyString
})
type Cursor = typeof Cursor.Type
const decodeCursor = Schema.decodeUnknownOption(Schema.fromJsonString(Cursor))
const encodeCursor = Schema.encodeSync(Schema.fromJsonString(Cursor))
const encodeView = Schema.encodeSync(Schema.fromJsonString(DeliveryView))

export function deliveryViewCursor(
  cursor: string | undefined,
  view: BoundDeliveryView
): Cursor | null | undefined {
  if (cursor === undefined) {
    return undefined
  }
  if (cursor.length > 32_768) {
    return null
  }
  const decoded = Base64.decodeString(cursor)
  if (Result.isFailure(decoded)) {
    return null
  }
  const result = decodeCursor(decoded.success)
  if (Option.isNone(result)) {
    return null
  }
  const position = result.value
  if (position.view === view.identity && position.values.length === view.sorts.length) {
    return position
  }
  return null
}

function positionOf(row: GlobalWebhookDelivery, view: BoundDeliveryView): Cursor {
  return {
    view: view.identity,
    values: view.sorts.map((sort) => deliveryViewValue(row, sort.field)),
    id: row.id
  }
}

export function cutDeliveryViewPage(
  rows: ReadonlyArray<GlobalWebhookDelivery>,
  limit: number,
  view: BoundDeliveryView
): Page<GlobalWebhookDelivery> {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  let nextCursor: string | null = null
  if (rows.length > limit && last) {
    nextCursor = Base64.encode(encodeCursor(positionOf(last, view)))
  }
  return { items, nextCursor }
}
