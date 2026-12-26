import { m } from '@b2b-saas-starter/i18n/messages'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/components/ui/alert-dialog'

export function AccountRowConfirmation({
  name,
  trigger,
  description,
  confirm,
  pending,
  onConfirm
}: {
  readonly name: string
  readonly trigger: string
  readonly description: string
  readonly confirm: string
  readonly pending: boolean
  readonly onConfirm: () => void
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger
        disabled={pending}
        render={<Button variant="ghost" aria-label={name} />}
      >
        {trigger}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>{name}?</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={onConfirm}>
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
