import { type EmailDeliveryRow } from '@/lib/server/email-delivery'
import { FilterableDataTable, type DataTableField } from './filterable-data-table'
import { m } from '@b2b-saas-starter/i18n/messages'
import {
  DataTableContent,
  DataTablePagination,
  type DataTableColumnDef
} from './data-table'
import { Panel } from './page/panel'
import { formatTimestamp } from '@/lib/format-date'

export function EmailDeliveryPanel({
  records
}: {
  readonly records: ReadonlyArray<EmailDeliveryRow>
}) {
  return (
    <Panel
      title={m.email_delivery_title()}
      description={m.email_delivery_description()}
    >
      <FilterableDataTable
        viewKey="email-deliveries"
        fields={deliveryFields()}
        columns={deliveryColumns()}
        data={records}
        pageSize={10}
        tableLabel={m.email_delivery_title()}
        emptyMessage={m.email_delivery_empty()}
      >
        <DataTableContent />
        <DataTablePagination />
      </FilterableDataTable>
      <p className="text-sm text-muted-foreground">{m.email_delivery_warning()}</p>
    </Panel>
  )
}

function deliveryStatus(row: EmailDeliveryRow) {
  if (row.unconfirmed) {
    return 'unconfirmed'
  }
  return row.status === 'temporary_failure' ? 'delayed' : row.status
}

const statusLabels = {
  accepted: m.email_delivery_accepted,
  delivered: m.email_delivery_delivered,
  delayed: m.email_delivery_delayed,
  failed: m.email_delivery_failed,
  suppressed: m.email_delivery_suppressed,
  ambiguous: m.email_delivery_ambiguous,
  unconfirmed: m.email_delivery_unconfirmed,
  logged: m.email_delivery_logged,
  queued: m.email_delivery_queued
} satisfies Record<ReturnType<typeof deliveryStatus>, () => string>

const purposeLabels = {
  verification: m.email_delivery_verification,
  recovery: m.email_delivery_recovery,
  security: m.email_delivery_security,
  invitation: m.email_delivery_invitation,
  notification: m.email_delivery_notification,
  digest: m.email_delivery_digest
} satisfies Record<EmailDeliveryRow['purpose'], () => string>

function options(labels: Record<string, () => string>) {
  return Object.entries(labels).map(([value, label]) => ({ value, label: label() }))
}

function failureReason(reason: string | null) {
  switch (reason) {
    case null: {
      return null
    }
    case 'hard_bounce': {
      return m.email_delivery_reason_hard_bounce()
    }
    case 'complaint': {
      return m.email_delivery_reason_complaint()
    }
    case 'provider_suppressed': {
      return m.email_delivery_reason_suppressed()
    }
    case 'provider_rejected': {
      return m.email_delivery_reason_rejected()
    }
    case 'temporary_failure': {
      return m.email_delivery_reason_temporary()
    }
    case 'transport_unavailable': {
      return m.email_delivery_reason_unavailable()
    }
    case 'render_failed': {
      return m.email_delivery_reason_render_failed()
    }
    case 'acceptance_unknown': {
      return m.email_delivery_reason_acceptance_unknown()
    }
    case 'timeout': {
      return m.email_delivery_reason_timeout()
    }
    case 'retry_window_expired': {
      return m.email_delivery_reason_expired()
    }
    case 'no_longer_relevant': {
      return m.email_delivery_reason_irrelevant()
    }
    default: {
      return null
    }
  }
}

function DeliveryStatus({ record }: { readonly record: EmailDeliveryRow }) {
  const reason = failureReason(record.reason)
  return (
    <div className="grid gap-1">
      <span>{statusLabels[deliveryStatus(record)]()}</span>
      {reason === null ? null : (
        <span className="text-sm text-muted-foreground">{reason}</span>
      )}
    </div>
  )
}

function deliveryColumns(): Array<DataTableColumnDef<EmailDeliveryRow>> {
  return [
    {
      accessorKey: 'providerMessageId',
      header: m.email_delivery_message_id(),
      cell: ({ row }) => (
        <span className="font-mono wrap-anywhere">
          {row.original.providerMessageId ?? row.original.id}
        </span>
      )
    },
    { accessorKey: 'recipient', header: m.email_delivery_recipient() },
    {
      accessorKey: 'purpose',
      header: m.email_delivery_purpose(),
      cell: ({ row }) => purposeLabels[row.original.purpose]()
    },
    {
      accessorKey: 'status',
      header: m.status(),
      cell: ({ row }) => <DeliveryStatus record={row.original} />
    },
    {
      accessorKey: 'updatedAt',
      header: m.email_delivery_updated(),
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">
          {formatTimestamp(row.original.updatedAt)}
        </span>
      )
    }
  ]
}

function deliveryFields(): ReadonlyArray<DataTableField<EmailDeliveryRow>> {
  return [
    {
      id: 'providerMessageId',
      label: m.email_delivery_message_id(),
      kind: 'text',
      value: (row) => row.providerMessageId ?? row.id
    },
    {
      id: 'recipient',
      label: m.email_delivery_recipient(),
      kind: 'text',
      value: (row) => row.recipient
    },
    {
      id: 'purpose',
      label: m.email_delivery_purpose(),
      kind: 'select',
      options: options(purposeLabels),
      value: (row) => row.purpose
    },
    {
      id: 'status',
      label: m.status(),
      kind: 'select',
      options: options(statusLabels),
      value: deliveryStatus
    },
    {
      id: 'updatedAt',
      label: m.email_delivery_updated(),
      kind: 'date',
      value: (row) => row.updatedAt
    }
  ]
}
