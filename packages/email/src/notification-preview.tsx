import { type NotificationKind } from '@b2b-saas-starter/db/enums'
import { NOTIFICATION_PREVIEW_PROPS, NotificationEmail } from './notification-emails.ts'

type Props = Parameters<typeof NotificationEmail>[0]

export function notificationPreview(kind: NotificationKind) {
  function Preview(props: Props) {
    return <NotificationEmail {...Preview.PreviewProps} {...props} />
  }

  Preview.PreviewProps = {
    kind,
    ...NOTIFICATION_PREVIEW_PROPS[kind],
    locale: 'en'
  } satisfies Props
  return Preview
}
