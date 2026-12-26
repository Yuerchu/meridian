import './voice-assist-context-block.css'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Monitor, Smartphone } from '@keyline-icons/react/two-tone'
import { BUBBLE_BLOCK, BubbleFoldBadge } from '@/components/yuerchu-ui/components/chat-bubble/chat-bubble'
import type { VoiceAssistContext } from '@/lib/voice-assist-context'
import { titleIfTruncated } from '@/lib/truncation'

function modeLabel(mode: string | null, t: (key: string) => string): string | null {
  if (mode === 'background') return t('chat.voiceContext.mode.background')
  if (mode === 'foreground') return t('chat.voiceContext.mode.foreground')
  return mode
}

function shortPackageName(pkg: string): string {
  const parts = pkg.split('.')
  return parts[parts.length - 1] || pkg
}

export function VoiceAssistContextFoot({
  context,
  expanded,
  panelId,
  onToggle,
  time,
}: {
  context: VoiceAssistContext
  expanded: boolean
  panelId: string
  onToggle: () => void
  time: ReactNode
}) {
  const { t } = useTranslation()

  const summaryParts: string[] = []
  if (context.kind === 'desktop') {
    summaryParts.push(t('chat.voiceContext.desktopTitle'))
    const mode = modeLabel(context.executionMode, t)
    if (mode) summaryParts.push(mode)
    if (context.foregroundProcess) summaryParts.push(context.foregroundProcess)
    if (context.openWindows.length > 0) {
      summaryParts.push(t('chat.voiceContext.windowCount', { count: context.openWindows.length }))
    }
  } else {
    summaryParts.push(t('chat.voiceContext.screenTitle'))
    if (context.foregroundPackage) summaryParts.push(shortPackageName(context.foregroundPackage))
    if (context.uiNodes.length > 0) {
      summaryParts.push(t('chat.voiceContext.nodeCount', { count: context.uiNodes.length }))
    }
  }

  return (
    <div data-slot="voice-context-foot" className="m-voice-context__foot">
      <BubbleFoldBadge
        expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onPress={onToggle}
        className="m-voice-context__badge"
      >
        {context.kind === 'desktop' ? (
          <Monitor aria-hidden className="m-voice-context__badge-icon" />
        ) : (
          <Smartphone aria-hidden className="m-voice-context__badge-icon" />
        )}
        <span className="m-voice-context__badge-label" onPointerEnter={titleIfTruncated}>
          {summaryParts.join(' · ')}
        </span>
        <ChevronDown aria-hidden data-expanded={expanded || undefined} className="m-voice-context__chevron" />
      </BubbleFoldBadge>
      {time && (
        <span data-slot="user-message-time" className="m-voice-context__time">
          {time}
        </span>
      )}
    </div>
  )
}

/**
 * Direct child block of a user `Bubble` showing parsed desktop/screen context
 * captured when Voice Assist was triggered.
 */
export function VoiceAssistContextPanel({ id, context }: { id: string; context: VoiceAssistContext }) {
  const { t } = useTranslation()

  if (context.kind === 'desktop') {
    const mode = modeLabel(context.executionMode, t)
    const fg = context.foregroundWindow
    return (
      <div
        id={id}
        data-slot="voice-context-panel"
        data-bubble-block=""
        className={BUBBLE_BLOCK + ' m-voice-context__panel'}
      >
        {(mode || fg || context.foregroundProcess) && (
          <div className="m-voice-context__meta">
            {mode && <span className="m-voice-context__pill">{mode}</span>}
            {fg ? (
              <div className="m-voice-context__kv">
                <span className="m-voice-context__section-label">{t('chat.voiceContext.foregroundWindow')}</span>
                <span className="m-voice-context__process">{fg.process}</span>
                {fg.title && (
                  <span className="m-voice-context__title" onPointerEnter={titleIfTruncated}>
                    {fg.title}
                  </span>
                )}
                {fg.bounds && <span className="m-voice-context__bounds">{fg.bounds}</span>}
              </div>
            ) : (
              context.foregroundProcess && (
                <div className="m-voice-context__kv">
                  <span className="m-voice-context__section-label">{t('chat.voiceContext.foregroundWindow')}</span>
                  <span className="m-voice-context__process">{context.foregroundProcess}</span>
                </div>
              )
            )}
          </div>
        )}

        {context.matchedApps.length > 0 && (
          <div className="m-voice-context__section">
            <span className="m-voice-context__section-label">{t('chat.voiceContext.matchedApps')}</span>
            <div className="m-voice-context__chips">
              {context.matchedApps.map((app) => (
                <span key={app} className="m-voice-context__chip">
                  {app}
                </span>
              ))}
            </div>
          </div>
        )}

        {context.openWindows.length > 0 && (
          <div className="m-voice-context__section">
            <span className="m-voice-context__section-label">
              {t('chat.voiceContext.openWindows', { count: context.openWindows.length })}
            </span>
            <ul className="m-voice-context__list">
              {context.openWindows.map((win) => {
                const isForeground = context.foregroundHwnd !== null && win.hwnd === context.foregroundHwnd
                return (
                  <li
                    key={`${win.hwnd}-${win.process}`}
                    data-foreground={isForeground || undefined}
                    data-minimized={win.minimized || undefined}
                    className="m-voice-context__window-row"
                  >
                    <span className="m-voice-context__process">{win.process}</span>
                    {win.title && (
                      <span className="m-voice-context__title" onPointerEnter={titleIfTruncated}>
                        {win.title}
                      </span>
                    )}
                    {isForeground && (
                      <span className="m-voice-context__window-tag">{t('chat.voiceContext.activeTag')}</span>
                    )}
                    {win.minimized && (
                      <span className="m-voice-context__window-tag">{t('chat.voiceContext.minimizedTag')}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {context.extraLines.length > 0 && <pre className="m-voice-context__raw">{context.extraLines.join('\n')}</pre>}
      </div>
    )
  }

  return (
    <div
      id={id}
      data-slot="voice-context-panel"
      data-bubble-block=""
      className={BUBBLE_BLOCK + ' m-voice-context__panel'}
    >
      {context.foregroundPackage && (
        <div className="m-voice-context__kv">
          <span className="m-voice-context__section-label">{t('chat.voiceContext.foregroundApp')}</span>
          <span className="m-voice-context__process">{context.foregroundPackage}</span>
        </div>
      )}

      {context.matchedApps.length > 0 && (
        <div className="m-voice-context__section">
          <span className="m-voice-context__section-label">{t('chat.voiceContext.matchedApps')}</span>
          <div className="m-voice-context__chips">
            {context.matchedApps.map((app) => (
              <span key={app} className="m-voice-context__chip">
                {app}
              </span>
            ))}
          </div>
        </div>
      )}

      {context.uiNodes.length > 0 && (
        <div className="m-voice-context__section">
          <span className="m-voice-context__section-label">
            {context.uiTreeTruncated
              ? t('chat.voiceContext.uiNodesTruncated', { count: context.uiNodes.length })
              : t('chat.voiceContext.uiNodes', { count: context.uiNodes.length })}
          </span>
          <div className="m-voice-context__nodes">
            {context.uiNodes.slice(0, 40).map((node, index) => (
              <span key={`${node.id ?? index}-${node.label}`} className="m-voice-context__chip">
                {node.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {context.uiTreeRaw && <pre className="m-voice-context__raw">{context.uiTreeRaw}</pre>}

      {context.extraLines.length > 0 && <pre className="m-voice-context__raw">{context.extraLines.join('\n')}</pre>}
    </div>
  )
}
