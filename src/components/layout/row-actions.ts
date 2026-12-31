import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { save } from '@tauri-apps/plugin-dialog'
import {
  Archive,
  ArrowInDownDashedPanel,
  Bin,
  Bookmark,
  Download,
  FolderArrowRight,
  LayoutColumns,
  LayoutDashboard,
  Link,
  Pen,
  Terminal,
} from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import { can } from '@/lib/capabilities'
import type { ConversationInfoResponse, ProjectInfoResponse } from '@/types'

/**
 * What can be done to a row, as data rather than as menu items.
 *
 * These seven were reachable only by right-click, which on a touch screen means
 * not reachable at all — the long press there belongs to the platform's own
 * text selection, and fighting it produced two menus on top of each other. The
 * list is expressed once here so the phone can render it as a sheet without
 * either side of the app drifting from the other.
 *
 * No JSX in this module: it exports hooks, and mixing the two costs fast
 * refresh.
 */
export interface RowAction {
  key:
    | 'open-in-split'
    | 'pin'
    | 'archive'
    | 'rename'
    | 'move'
    | 'attach-board'
    | 'attach-session'
    | 'new-acp-session'
    | 'import-acp-sessions'
    | 'export-sft'
    | 'export-dpo'
    | 'delete'
  icon: React.ComponentType<{ className?: string }>
  label: string
  variant?: 'default' | 'destructive'
  /**
   * Set makes the item unusable, and says why in the item itself.
   *
   * Both menus render this beside the label rather than as a tooltip: a
   * disabled item takes neither focus nor pointer events, so a tooltip on one
   * is text nobody can reach. Short on purpose — it sits at the end of a menu
   * row, and the long form belongs on the settings page that caused it.
   */
  disabledReason?: string
  run: () => void | Promise<void>
}

async function exportConversation(
  conv: ConversationInfoResponse,
  format: 'sft' | 'dpo',
  onError: (error: unknown) => void,
) {
  // Cancelling rejects on Android rather than resolving to null, and the export
  // itself can fail after the picker has already closed — with the user looking
  // straight at the screen.
  const path = await save({
    defaultPath: `${conv.title ?? 'chat'}_${format}.jsonl`,
    filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
  }).catch(() => null)
  if (!path) return
  try {
    await api.conversations.export({ conversation_id: conv.id, format, output_path: path })
  } catch (error) {
    onError(error)
  }
}

/**
 * Returns a builder rather than a list.
 *
 * There are two menus per row — a right-click one anchored at the cursor and a
 * button-anchored one for touch — and they open on different events. Handing
 * back a list for "whichever row is open" made them share that state: pressing
 * the button set it, which is also what the right-click menu reads to decide
 * whether *it* should be open, so one press produced two menus and the first
 * render of the popover had nothing in it. A builder has no state to share.
 */
export function useConversationActions(args: {
  onTogglePin: (id: string, pinned: boolean) => void
  onToggleArchive: (id: string, archived: boolean) => void
  onRequestRename: (id: string) => void
  /** Open the move-to-project picker for this conversation. */
  onRequestMove: (id: string) => void
  onRequestDelete: (id: string) => void
  onExportError: (error: unknown) => void
  /** Open this conversation in a split pane (or focus it if already visible). Desktop only. */
  onRequestOpenInSplit?: (id: string) => void
  /** Conversation ids currently open in split panes. */
  openSplitIds?: ReadonlySet<string>
  /** Attach an existing conversation to the agent board (or jump to it if already on the board). */
  onRequestAttachBoard?: (id: string) => void
  /** Conversation ids currently tracked on the agent board. */
  boardConversationIds?: ReadonlySet<string>
  /** Whether a conversation can be attached to the agent board. */
  canAttachToBoard?: (conversation: ConversationInfoResponse) => boolean
  /**
   * Point a hosted conversation at a Claude Code session on disk.
   *
   * Absent means the platform cannot host one at all, and the item is left out
   * rather than disabled — a row that can only ever be greyed is clutter. Even
   * when present it is only offered on a `claude_code` conversation: an
   * ordinary one has no directory and no agent to resume.
   */
  onRequestAttachSession?: (id: string) => void
}): (conversation: ConversationInfoResponse) => RowAction[] {
  const { t } = useTranslation()
  const {
    onTogglePin,
    onToggleArchive,
    onRequestRename,
    onRequestMove,
    onRequestDelete,
    onExportError,
    onRequestOpenInSplit,
    openSplitIds,
    onRequestAttachBoard,
    boardConversationIds,
    canAttachToBoard,
    onRequestAttachSession,
  } = args

  // The picker returns a path on the machine the *user* is at, and the export
  // is written by the machine the app is on. Connected to another one those are
  // different disks, and the file would land where nobody goes looking.
  const exportBlocked = can.exportToDisk ? undefined : t('capability.localOnly')

  return useCallback(
    (conversation: ConversationInfoResponse) => [
      ...(onRequestOpenInSplit
        ? [
            {
              key: 'open-in-split' as const,
              icon: LayoutColumns,
              label: openSplitIds?.has(conversation.id) ? t('split.focusPane') : t('split.openInSplit'),
              run: () => onRequestOpenInSplit(conversation.id),
            },
          ]
        : []),
      {
        key: 'pin',
        icon: Bookmark,
        label: conversation.is_pinned ? t('contextMenu.unpin') : t('contextMenu.pin'),
        run: () => onTogglePin(conversation.id, !conversation.is_pinned),
      },
      {
        key: 'archive',
        icon: Archive,
        label: conversation.is_archived ? t('contextMenu.unarchive') : t('contextMenu.archive'),
        run: () => onToggleArchive(conversation.id, !conversation.is_archived),
      },
      {
        key: 'rename',
        icon: Pen,
        label: t('contextMenu.rename'),
        run: () => onRequestRename(conversation.id),
      },
      {
        key: 'move',
        icon: FolderArrowRight,
        label: t('moveDialog.action'),
        run: () => onRequestMove(conversation.id),
      },
      ...(onRequestAttachBoard && (!canAttachToBoard || canAttachToBoard(conversation))
        ? [
            {
              key: 'attach-board' as const,
              icon: LayoutDashboard,
              label: boardConversationIds?.has(conversation.id)
                ? t('board.attach.openOnBoard')
                : t('board.attach.action'),
              run: () => onRequestAttachBoard(conversation.id),
            },
          ]
        : []),
      ...(onRequestAttachSession && conversation.agent_kind === 'acp'
        ? [
            {
              key: 'attach-session' as const,
              icon: Link,
              label: t('sessionPicker.attachAction'),
              run: () => onRequestAttachSession(conversation.id),
            },
          ]
        : []),
      {
        key: 'export-sft',
        icon: Download,
        label: t('sidebar.exportSft'),
        disabledReason: exportBlocked,
        run: () => exportConversation(conversation, 'sft', onExportError),
      },
      {
        key: 'export-dpo',
        icon: Download,
        label: t('sidebar.exportDpo'),
        disabledReason: exportBlocked,
        run: () => exportConversation(conversation, 'dpo', onExportError),
      },
      {
        key: 'delete',
        icon: Bin,
        label: t('chat.delete'),
        variant: 'destructive',
        run: () => onRequestDelete(conversation.id),
      },
    ],
    [
      t,
      exportBlocked,
      onTogglePin,
      onToggleArchive,
      onRequestRename,
      onRequestMove,
      onRequestDelete,
      onExportError,
      onRequestOpenInSplit,
      openSplitIds,
      onRequestAttachBoard,
      boardConversationIds,
      canAttachToBoard,
      onRequestAttachSession,
    ],
  )
}

/** Same shape as {@link useConversationActions}, and for the same reason. */
export function useProjectActions(args: {
  onRequestRename: (id: string) => void
  onRequestDelete: (id: string) => void
  onRequestNewAcpSession?: (project: ProjectInfoResponse) => void
  onRequestImportAcpSessions?: (project: ProjectInfoResponse) => void
}): (project: ProjectInfoResponse) => RowAction[] {
  const { t } = useTranslation()
  const { onRequestRename, onRequestDelete, onRequestNewAcpSession, onRequestImportAcpSessions } = args

  return useCallback(
    (project: ProjectInfoResponse) => [
      ...(project.source_type === 'local' && project.path
        ? [
            ...(onRequestNewAcpSession
              ? [
                  {
                    key: 'new-acp-session' as const,
                    icon: Terminal,
                    label: t('sidebar.projectNewAcp'),
                    run: () => onRequestNewAcpSession(project),
                  },
                ]
              : []),
            ...(onRequestImportAcpSessions
              ? [
                  {
                    key: 'import-acp-sessions' as const,
                    icon: ArrowInDownDashedPanel,
                    label: t('sidebar.projectImportAcp'),
                    run: () => onRequestImportAcpSessions(project),
                  },
                ]
              : []),
          ]
        : []),
      {
        key: 'rename',
        icon: Pen,
        label: t('contextMenu.rename'),
        run: () => onRequestRename(project.id),
      },
      {
        key: 'delete',
        icon: Bin,
        label: t('chat.delete'),
        variant: 'destructive',
        run: () => onRequestDelete(project.id),
      },
    ],
    [t, onRequestRename, onRequestDelete, onRequestNewAcpSession, onRequestImportAcpSessions],
  )
}
