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
  const noRightGutterContainers: Array<[file: string, selector: string]> = [
    ['src/components/yuerchu-ui/components/dialog/dialog.css', '.ui-dialog__content'],
    ['src/components/yuerchu-ui/components/drawer/drawer.css', '.ui-drawer__body'],
    ['src/components/yuerchu-ui/components/command-palette/command-palette.css', '.ui-command-palette__list'],
    ['src/components/yuerchu-ui/components/tool-views/tool-views.css', '.ui-tool-diff__content'],
    ['src/components/layout/notification-inbox.css', '.m-inbox__list'],
    ['src/components/chat/model-panel.css', '.m-model-panel__list'],
  ]

  it.each(noRightGutterContainers)(
    '%s (%s) does not force a one-sided scrollbar-gutter: stable strip on non-scrolling Windows viewports',
    (file, selector) => {
      expect(ruleBlock(file, selector)).not.toMatch(/scrollbar-gutter:\s*stable\b/)
    },
  )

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
