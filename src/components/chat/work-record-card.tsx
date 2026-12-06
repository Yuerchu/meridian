import './work-record-card.css'
import React, { useMemo } from 'react'
import { Button as AriaButton } from 'react-aria-components'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ChevronRight } from '@keyline-icons/react/two-tone'
import { Drawer } from '@/components/yuerchu-ui/components/drawer/drawer'
import { Bubble, BUBBLE_BLOCK, MessageGroupBubbles } from '@/components/yuerchu-ui/components/chat-bubble/chat-bubble'
import { useHistoryLevel } from '@/hooks/use-history-level'
import { mergeFolded, type BubbleModel, type FoldedCalls } from '@/lib/message-groups'
import { shapeOfThinking } from './thinking-block'
import { identifyingArg, toolLabel } from './tool-call-block'
import type { ToolCallDisplay } from '@/types'

const MAX_PREVIEW_LINES = 4

function joinClasses(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

interface PreviewLine {
  text: string
  tone?: 'danger'
}

function parseArgsRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function singleSkillName(fold: FoldedCalls): string | null {
  if (fold.kind !== 'skills' || fold.count !== 1) return null
  const args = parseArgsRecord(fold.tools[0].arguments)
  const name = typeof args.skill_name === 'string' ? args.skill_name : typeof args.skill === 'string' ? args.skill : ''
  return name.trim() || null
}

function formatToolPreview(t: TFunction, tool: ToolCallDisplay): PreviewLine {
  const name = toolLabel(t, tool.tool_name)
  const ident = identifyingArg(tool.tool_name, parseArgsRecord(tool.arguments))
  const arg = ident ? (ident.kind === 'path' ? (ident.value.split(/[\\/]/).pop() ?? ident.value) : ident.value) : null
  const base = arg ? `${name} ${arg}` : name
  if (tool.status === 'error') {
    return { text: t('chat.workRecord.toolFailed', { label: base }), tone: 'danger' }
  }
  if (tool.status === 'denied') {
    return { text: t('chat.workRecord.toolDenied', { label: base }), tone: 'danger' }
  }
  if (tool.status === 'orphaned') {
    return { text: t('chat.workRecord.toolInterrupted', { label: base }), tone: 'danger' }
  }
  return { text: base }
}

/**
 * Compact QQ-style preview lines summarising a collapsed run of intermediate
 * work steps: failures first so they stay noticeable, then key actions, then
 * aggregated folded counts (commands / files / searches / ...), and finally
 * reasoning when room remains.
 */
function summarizeWorkSteps(t: TFunction, steps: readonly BubbleModel[]): PreviewLine[] {
  const failureLines: PreviewLine[] = []
  const keyLines: PreviewLine[] = []
  let aggregatedFolds: FoldedCalls[] = []
  let thoughtCount = 0
  let latestThoughtTitle: string | null = null

  for (const step of steps) {
    if (step.kind === 'summary') {
      aggregatedFolds = mergeFolded(aggregatedFolds, step.folded)
      continue
    }
    if (step.kind !== 'tools-only') continue
    if (step.folded.length > 0) {
      aggregatedFolds = mergeFolded(aggregatedFolds, step.folded)
    }
    for (const thought of step.thinking) {
      thoughtCount += 1
      const shape = shapeOfThinking(thought)
      if (shape.titles.length > 0) {
        latestThoughtTitle = shape.titles[shape.titles.length - 1]
      }
    }
    for (const tool of step.tools) {
      const line = formatToolPreview(t, tool)
      if (line.tone === 'danger') failureLines.push(line)
      else keyLines.push(line)
    }
  }

  const lines: PreviewLine[] = []
  for (const line of failureLines.slice(0, 2)) {
    lines.push(line)
  }
  for (const line of keyLines) {
    if (lines.length >= MAX_PREVIEW_LINES) break
    lines.push(line)
  }
  for (const fold of aggregatedFolds) {
    if (lines.length >= MAX_PREVIEW_LINES) break
    const skillName = singleSkillName(fold)
    const text = skillName
      ? t('chat.tool.fold.skillSingle', { name: skillName })
      : t(`chat.tool.fold.${fold.kind}`, { count: fold.count })
    lines.push({ text })
  }
  if (thoughtCount > 0 && lines.length < MAX_PREVIEW_LINES) {
    lines.push({
      text: latestThoughtTitle ?? t('chat.workRecord.thoughts', { count: thoughtCount }),
    })
  }
  return lines
}

export function WorkRecordCard({
  bubble,
  time,
  onOpen,
}: {
  bubble: Extract<BubbleModel, { kind: 'record' }>
  time: React.ReactNode
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const previewLines = useMemo(() => summarizeWorkSteps(t, bubble.steps), [t, bubble.steps])

  return (
    <Bubble variant="assistant" position={bubble.position} data-bubble-key={bubble.key}>
      <AriaButton
        data-slot="work-record"
        data-bubble-block=""
        aria-haspopup="dialog"
        onPress={onOpen}
        className={joinClasses(BUBBLE_BLOCK, 'm-work-record__card')}
      >
        <div data-slot="work-record-title" className="m-work-record__title">
          {t('chat.workRecord.title')}
        </div>
        {previewLines.length > 0 && (
          <div data-slot="work-record-preview" className="m-work-record__preview">
            {previewLines.map((line, i) => (
              <div
                key={`${i}:${line.text}`}
                data-slot="work-record-line"
                data-tone={line.tone}
                className="m-work-record__line"
              >
                {line.text}
              </div>
            ))}
          </div>
        )}
        <div data-slot="work-record-footer" className="m-work-record__footer">
          <span data-slot="work-record-count" className="m-work-record__meta">
            <span>{t('chat.workRecord.viewSteps', { count: bubble.steps.length })}</span>
            <ChevronRight aria-hidden className="m-work-record__chevron" />
          </span>
          {time}
        </div>
      </AriaButton>
    </Bubble>
  )
}

export function WorkRecordDrawer({
  steps,
  modelId,
  onClose,
  renderStep,
}: {
  steps: readonly BubbleModel[]
  modelId?: string | null
  onClose: () => void
  renderStep: (step: BubbleModel) => React.ReactNode
}) {
  const { t } = useTranslation()
  useHistoryLevel(true, onClose)

  const countText = t('chat.workRecord.stepsCount', { count: steps.length })
  const meta = modelId ? `${modelId} · ${countText}` : countText

  return (
    <Drawer
      isOpen
      side="right"
      size="lg"
      isDismissable
      onOpenChange={(open) => !open && onClose()}
      heading={t('chat.workRecord.title')}
      description={
        <span data-slot="work-record-drawer-meta" className="m-work-record__drawer-meta">
          {meta}
        </span>
      }
    >
      <div data-slot="work-record-drawer-body" className="m-work-record__drawer-body">
        <MessageGroupBubbles className="m-work-record__drawer-list">
          {steps.map((step) => renderStep(step))}
        </MessageGroupBubbles>
      </div>
    </Drawer>
  )
}
