import './session-flow-surface.css'
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogFooter } from '@/components/yuerchu-ui/components/dialog/dialog'
import { useHistoryLevel } from '@/hooks/use-history-level'
import { useRegisterHeaderTrail, type HeaderTrail } from './header-trail'

export type SessionFlowPresentation = 'dialog' | 'page'

/**
 * Adaptive container for multi-step session creation / import flows.
 *
 * On wide viewports it presents as a modal `Dialog` over the chat; on mobile
 * viewports it renders as a full-screen `AppShell` layer wired into the top
 * header trail and Android back gesture so multi-control lists never fight a
 * cramped modal frame or the soft keyboard.
 */
export function SessionFlowSurface({
  presentation = 'dialog',
  isOpen,
  onOpenChange,
  title,
  heading,
  description,
  dialogFooter,
  pageFooter,
  children,
}: {
  presentation?: SessionFlowPresentation
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  /** Plain-text title used for the AppShell header trail and region name. */
  title: string
  /** Optional rich heading for the desktop Dialog (defaults to `title`). */
  heading?: ReactNode
  description?: ReactNode
  /** Footer rendered inside `DialogFooter` when `presentation === 'dialog'`. */
  dialogFooter?: ReactNode
  /** Optional sticky footer rendered at the bottom when `presentation === 'page'`. */
  pageFooter?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()

  useHistoryLevel(isOpen, () => onOpenChange(false))

  const trail = useMemo<HeaderTrail | null>(
    () =>
      presentation === 'page' && isOpen
        ? {
            segments: [
              { id: 'conversations', label: t('sidebar.conversations') },
              { id: 'session-flow', label: title },
            ],
            pop: () => onOpenChange(false),
            popTo: (index) => {
              if (index === 0) onOpenChange(false)
            },
          }
        : null,
    [presentation, isOpen, onOpenChange, t, title],
  )
  useRegisterHeaderTrail(trail)

  if (presentation === 'dialog') {
    return (
      <Dialog
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        size="lg"
        heading={heading ?? title}
        description={description}
      >
        {children}
        {dialogFooter ? <DialogFooter>{dialogFooter}</DialogFooter> : null}
      </Dialog>
    )
  }

  if (!isOpen) return null

  return (
    <section data-slot="session-flow-page" aria-label={title} className="m-session-flow-page">
      {description ? <p className="m-session-flow-page__hint">{description}</p> : null}
      <div className="m-session-flow-page__body">{children}</div>
      {pageFooter ? <div className="m-session-flow-page__footer">{pageFooter}</div> : null}
    </section>
  )
}
