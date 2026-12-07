import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Extracts the declaration block for an exact selector in a CSS file.
 * Keeps assertions tied to the actual rule block rather than substring matching anywhere in the file.
 */
function ruleBlock(file: string, selector: string): string {
  const css = readFileSync(file, 'utf8')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...css.matchAll(new RegExp(`(?:^|[,\\s])${escaped}\\s*\\{([^}]*)\\}`, 'gm'))]
  expect(matches.length, `${selector} should exist in ${file}`).toBeGreaterThan(0)
  return matches.map((m) => m[1]).join('\n')
}

describe('scrollbar-gutter reservation', () => {
  const stableContainers: Array<[file: string, selector: string]> = [
    ['src/components/settings/settings-shell.css', '.m-settings-shell'],
    ['src/components/layout/app-sidebar.css', '.m-sidebar__body'],
    ['src/components/ui/message-scroller.css', '.m-message-scroller__viewport'],
    ['src/components/chat/empty-state.css', '.m-welcome'],
    ['src/components/chat/changes-panel.css', '.m-changes__body'],
    ['src/components/board/board-page.css', '.m-board-page'],
    ['src/components/board/board-page.css', '.m-board-column__body'],
    ['src/components/studio/studio-page.css', '.m-studio'],
    ['src/components/plan-review/plan-review-page.css', '.m-plan-review__scroll'],
    ['src/components/plan-review/plan-tiptap.css', '.m-plan-review-editor__content'],
    ['src/components/plan-review/plan-comments-pane.css', '.m-plan-comments-pane__list'],
    ['src/components/settings/logs/log-viewer.css', '.m-log-viewer__list'],
    ['src/components/settings/assistant-settings.css', '.m-assistant__scroll'],
    ['src/components/settings/font-picker.css', '.m-font-picker__list'],
    ['src/components/settings/provider/icon-picker.css', '.m-icon-picker__grid'],
    ['src/components/layout/notification-inbox.css', '.m-inbox__list'],
    ['src/components/layout/claude-session-picker.css', '.m-session-picker__list'],
    ['src/components/layout/remote-session-picker.css', '.m-remote-picker__list'],
    ['src/components/chat/composer-suggestions.css', '.m-composer-suggestions__list'],
    ['src/components/chat/model-panel.css', '.m-model-panel__list'],
    ['src/components/chat/composer-menu.css', '.m-composer-menu__submenu'],
    ['src/components/chat/turn-outline.css', '.m-turn-outline__popover'],
    ['src/components/chat/file-preview.css', '.m-file-preview__source'],
    ['src/components/chat/file-preview.css', '.m-file-preview__markdown'],
    ['src/components/chat/work-record-card.css', '.m-work-record__drawer-body'],
    ['src/dev/gallery/shell.css', '.m-dev-gallery'],
    ['src/dev/webview-lab.css', '.m-dev-webview-lab'],
    ['src/dev/responsive-lab.css', '.m-dev-responsive-frame'],
    ['src/dev/responsive-lab.css', '.m-dev-responsive-lab__controls'],
    ['src/dev/schema-lab.css', '.m-dev-schema-detail__body'],
    ['src/dev/sticker-lab.css', '.m-dev-sticker-lab__scroller'],
  ]

  it.each(stableContainers)('%s (%s) reserves scrollbar-gutter: stable', (file, selector) => {
    expect(ruleBlock(file, selector)).toMatch(/scrollbar-gutter:\s*stable\b/)
  })

  it('prevents double scrollbar gutter between Sidebar wrapper and AppSidebar body', () => {
    expect(ruleBlock('src/components/layout/app-shell.css', '.m-app-frame')).toMatch(
      /--ui-sidebar-scrollbar-gutter:\s*auto\b/,
    )
  })

  it('uses symmetric gutters on desktop chat transcript and welcome view to align with centered InputBar', () => {
    expect(readFileSync('src/components/ui/message-scroller.css', 'utf8')).toMatch(
      /scrollbar-gutter:\s*stable both-edges;/,
    )
    expect(readFileSync('src/components/chat/empty-state.css', 'utf8')).toMatch(
      /scrollbar-gutter:\s*stable both-edges;/,
    )
  })

  it('keeps outer composer suggestions frame non-scrolling so only the listbox scrolls', () => {
    expect(ruleBlock('src/components/chat/composer-suggestions.css', '.m-composer-suggestions')).toMatch(
      /overflow:\s*hidden\b/,
    )
  })
})
