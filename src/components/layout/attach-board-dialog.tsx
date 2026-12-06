import { useTranslation } from 'react-i18next'
import './move-dialog.css'
import { ListBox, ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Dialog, DialogFooter } from '@/components/yuerchu-ui/components/dialog/dialog'
import { Button } from '@/components/yuerchu-ui/components/button/button'

import type { ProjectInfoResponse } from '@/types'
import { useHistoryLevel } from '@/hooks/use-history-level'
import { ProjectIcon } from './project-icon'

/**
 * Project picker shown when attaching a conversation that does not yet belong
 * to any project. Attaching files the conversation under the chosen local
 * project and creates a no-worktree tracking card on the agent board.
 */
export function AttachBoardDialog({
  isOpen,
  onOpenChange,
  projects,
  error,
  isPending,
  onSelectProject,
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  projects: ProjectInfoResponse[]
  error: string | null
  isPending: boolean
  /** `true` closes the dialog; `false` leaves the error visible here. */
  onSelectProject: (projectId: string) => Promise<boolean>
}) {
  const { t } = useTranslation()
  useHistoryLevel(isOpen, () => onOpenChange(false))

  const localProjects = projects.filter((p) => p.source_type === 'local')
  const allKeys = localProjects.map((p) => p.id)

  const choose = async (projectId: string) => {
    if (await onSelectProject(projectId)) onOpenChange(false)
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      heading={t('board.attach.pickProjectTitle')}
      description={t('board.attach.pickProjectHint')}
      size="sm"
      className="m-move-dialog"
    >
      <div className="m-move-dialog__body">
        {error && (
          <Alert data-slot="attach-board-dialog-error" tone="danger" shouldAnnounce>
            {error}
          </Alert>
        )}
        {localProjects.length === 0 ? (
          <Alert tone="warning">{t('board.attach.noLocalProject')}</Alert>
        ) : (
          <ListBox
            data-slot="attach-board-dialog-projects"
            aria-label={t('board.attach.pickProjectTitle')}
            disabledKeys={isPending ? allKeys : []}
            onAction={(key) => void choose(String(key))}
          >
            {localProjects.map((project) => (
              <ListBoxItem
                key={project.id}
                id={project.id}
                icon={<ProjectIcon sourceType={project.source_type} />}
                description={project.path}
              >
                {project.name}
              </ListBoxItem>
            ))}
          </ListBox>
        )}
      </div>
      <DialogFooter>
        <Button slot="close" variant="secondary" isDisabled={isPending}>
          {t('common.cancel')}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
