import './tool-call-block.css'
import { Checkbox, CheckboxGroup } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Fragment, useState, useCallback, useContext, useEffect, useMemo, useRef, useId } from 'react'
import { Button as AriaButton, Disclosure, DisclosurePanel } from 'react-aria-components'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { diffLines } from 'diff'
import {
  firstHunkStart,
  numberDiffLines,
  parsePatchText,
  splitDiffText,
  type DiffLine,
  type DiffLineKind,
  type FileDiff,
} from '@/lib/patch-parse'
import {
  isOneLiner,
  NO_SEARCH_MATCHES,
  parseCommandOutput,
  parseDirectoryListing,
  parseGlobResult,
  parseReadFileOutput,
  parseSearchMatches,
  splitListingFootnote,
  splitTruncation,
  type CommandOutput,
} from '@/lib/tool-output'
import { ShikiCode } from './shiki-code'
import { NumberedCode } from './numbered-code'
import { SubAgentGroup } from './sub-agent-group'
import { PlanReviewEntryBlock } from './plan-review-entry'
import { FileDiffCard, FileIcon } from './file-diff-card'
import { pathExtension } from '@/lib/paths'
import {
  PathLabel,
  ToolCommandView,
  ToolDiffStats,
  ToolFileList,
  ToolSearchResult,
  ToolWebSources,
  type ToolWebSource,
} from '@/components/yuerchu-ui/components/tool-views/tool-views'
import { Hint } from '@/components/ui/hint'
import {
  ArrowUTurnLeft,
  Ban,
  Check,
  CircleCheck,
  CircleQuestion,
  Clock,
  Compass,
  Folder,
  Globe,
  Link,
  List,
  ListCheck,
  Send,
  ShieldCheck,
  SkipForward,
  TriangleAlert,
  X,
} from '@keyline-icons/react/two-tone'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Radio, RadioGroup } from '@/components/yuerchu-ui/components/radio-group/radio-group'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import {
  ChatTool,
  ChatToolApproval,
  ChatToolContent,
  ChatToolError,
  ChatToolPanelBody,
  ChatToolPanelFooter,
  ChatToolPanelHeader,
  ChatToolPresentationContext,
  ChatToolStatusIcon,
  ChatToolTrigger,
  type ChatToolState,
} from '@/components/yuerchu-ui/components/chat-tool/chat-tool'
import { ErrorAlert } from '@/components/ui/error-alert'
import { errorMessage } from '@/lib/error-message'
import { usePanelExpansion } from '@/hooks/use-panel-expansion'
import { useEditLocation } from '@/hooks/use-edit-location'
import { agentFileDiffs } from '@/lib/tool-diffs'
import { ariaHotkey, formatHotkey } from '@/hooks/use-hotkey'
import { APPROVE_HOTKEY, DENY_HOTKEY } from '@/hooks/use-transcript-hotkeys'
import { api } from '@/api'
import { parseTodoArgs, todoProgress, TodoItemList, type TodoDraft } from './todo-list'
import { ToolTextResult, ToolValue } from '@/components/ui/tool-value'
import { fieldLabel, isInlineValue, parseStructured } from '@/lib/tool-value'
import { rendererFor } from '@/lib/tool-renderers'
import { canonicalToolName, toolUi } from '@/lib/tool-catalog'
import { parsePartialObject } from '@/lib/partial-json'

import { openExternalUrl } from '@/lib/external-link'
import { MarkdownContent } from './markdown-content'
import { MediaResult } from './media-result'
import { CopyButton } from '@/components/ui/copy-button'
import { useConversationStore } from '@/stores/conversation-store'
import type {
  AcpApprovalEscalation,
  ApprovalEscalation,
  ApprovalRetryKind,
  AutoReviewVerdictInfoResponse,
  ToolCallDisplay,
} from '@/types'
import { titleIfTruncated } from '@/lib/truncation'

function joinClasses(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

interface AskOption {
  label: string
  description?: string
}

interface AskQuestion {
  id: string
  question: string
  options?: AskOption[]
  multi_select?: boolean
  /** The asker will not take an answer without this one.
   *
   *  Only a hosted agent's elicitation sets it — this app's own `ask_user` has
   *  no such notion, and every question there may be skipped. It is enforced
   *  here because here is the only place it can be: the backend's own check is
   *  a backstop that declines the *whole* form, by which point the card has
   *  said the answers were sent. */
  required?: boolean
  /** Whether anything typed for this question can actually be sent.
   *
   *  False for a question whose answer must be one of its options and which has
   *  no companion "Other" field behind it: there the schema takes a `const`,
   *  and free text is an accept the asker rejects outright — which discards the
   *  whole form rather than that one field. Absent means yes, which is what
   *  every `ask_user` question is. */
  accepts_text?: boolean
}

/** The questions, from whichever of the two sources has ids on it.
 *
 *  A hosted agent's question arrives twice: the ACP adapter announces the tool
 *  call carrying `AskUserQuestion`'s own input, and the form to draw comes with
 *  the approval, which is the one the backend has keyed to the fields it will
 *  read the answers back out of. Falling back to the call's own input would
 *  render the same questions under no ids at all — one `undefined` key shared
 *  by every question, and an answer the agent cannot match to anything.
 *
 *  Index-derived ids are the last resort rather than the plan: they happen to
 *  line up with what the adapter names its fields, and a silent reliance on
 *  that is exactly the kind of coupling that breaks without saying so. */
function askQuestionsFrom(json: string): AskQuestion[] {
  try {
    const parsed = JSON.parse(json)
    const questions = Array.isArray(parsed?.questions) ? parsed.questions : []
    return questions.map((raw: Record<string, unknown>, i: number) => {
      const id = typeof raw?.id === 'string' && raw.id ? raw.id : `question_${i}`
      const question = typeof raw?.question === 'string' ? raw.question : ''
      const multiSelect =
        typeof raw?.multi_select === 'boolean'
          ? raw.multi_select
          : typeof raw?.is_multi_select === 'boolean'
            ? raw.is_multi_select
            : undefined
      const options: AskOption[] | undefined = Array.isArray(raw?.options)
        ? raw.options
            .map((opt: unknown): AskOption | null => {
              if (typeof opt === 'string') return { label: opt }
              if (typeof opt === 'object' && opt !== null && typeof (opt as { label?: unknown }).label === 'string') {
                const o = opt as { label: string; description?: unknown }
                return { label: o.label, description: typeof o.description === 'string' ? o.description : undefined }
              }
              return null
            })
            .filter((opt): opt is AskOption => opt !== null)
        : undefined
      return {
        id,
        question,
        options,
        multi_select: multiSelect,
        required: typeof raw?.required === 'boolean' ? raw.required : undefined,
        accepts_text: typeof raw?.accepts_text === 'boolean' ? raw.accepts_text : undefined,
      }
    })
  } catch {
    return []
  }
}

/**
 * What the person answered, question by question.
 *
 * The result is the JSON object the form sent — `{"<id>": "<answer>"}` — and
 * drawing it as that object put a line of JSON under every answered question.
 * Each id is matched back to its question; one that matches nothing keeps its
 * id rather than disappearing. A result that is not such an object (an older
 * row, "User did not respond.") is shown as the text it is.
 */
function summarizeAskAnswers(result: string): string | null {
  try {
    const parsed: unknown = JSON.parse(result)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      const text = result.trim()
      return text === '' ? null : text
    }
    const values = Object.values(parsed as Record<string, unknown>)
      .map((v) => (typeof v === 'string' ? v.split('\n')[0].trim() : ''))
      .filter((v) => v !== '' && v !== '(skipped)' && v !== '(no answer)')
    return values.length > 0 ? values.join(' · ') : null
  } catch {
    const text = result.trim()
    return text === '' ? null : text
  }
}

function AskAnswers({
  result,
  questions,
  className,
}: {
  result: string
  questions: AskQuestion[]
  className?: string
}) {
  const answers = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(result)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
      return Object.entries(parsed as Record<string, unknown>)
    } catch {
      return null
    }
  }, [result])
  if (answers === null) {
    return (
      <p data-slot="ask-user-result-text" className={joinClasses('m-tool-call-block__ask-result-text', className)}>
        {result}
      </p>
    )
  }
  return (
    <dl data-slot="ask-user-answers" className={joinClasses('m-tool-call-block__ask-answers', className)}>
      {answers.map(([id, answer]) => (
        <div key={id} data-slot="ask-user-answer" className="m-tool-call-block__ask-answer">
          <dt data-slot="ask-user-answer-question" className="m-tool-call-block__ask-question">
            {questions.find((q) => q.id === id)?.question ?? id}
          </dt>
          <dd data-slot="ask-user-answer-value" className="m-tool-call-block__ask-value">
            {typeof answer === 'string' ? answer : <ToolValue value={answer} />}
          </dd>
        </div>
      ))}
    </dl>
  )
}

interface QuestionAnswer {
  selected: string | string[] | null
  notes: string
}

function emptyAnswer(q: AskQuestion): QuestionAnswer {
  return { selected: q.multi_select ? [] : null, notes: '' }
}

/** Whether a typed answer is offered for this question at all. */
function acceptsText(q: AskQuestion): boolean {
  return q.accepts_text !== false
}

function isSelected(a: QuestionAnswer | undefined): boolean {
  if (!a) return false
  if (Array.isArray(a.selected)) return a.selected.length > 0
  return a.selected !== null
}

/** Whether anything at all has been given for this question — which is what
 *  decides that the form is worth submitting, not that it may be. */
function hasContent(q: AskQuestion, a: QuestionAnswer | undefined): boolean {
  if (!a) return false
  return (acceptsText(q) && a.notes.trim() !== '') || isSelected(a)
}

/** Whether this question is answered in the way its asker will accept.
 *
 *  Only `required` questions are held to it, and for an enumerated one the bar
 *  is a *selection*: the free-text box beside it is a different property in the
 *  schema, so an accept that fills it in instead is still missing the required
 *  one — and a required field missing is the whole form discarded. Typing into
 *  it therefore reads as content (the form has been started) without reading as
 *  an answer (it cannot be sent). */
function hasRequiredAnswer(q: AskQuestion, a: QuestionAnswer | undefined): boolean {
  if (q.options && q.options.length > 0) return isSelected(a)
  return hasContent(q, a)
}

function formatAnswer(a: QuestionAnswer | undefined, skipped: boolean): string {
  if (skipped) return '(skipped)'
  if (!a) return '(skipped)'
  const sel = Array.isArray(a.selected) ? a.selected.join(', ') : a.selected
  const notes = a.notes.trim()
  if (sel && notes) return `${sel}\n\nNotes: ${notes}`
  if (sel) return sel
  if (notes) return notes
  return '(no answer)'
}

function QuestionBlock({
  q,
  value,
  skipped,
  invalid,
  registerField,
  onChange,
  onSkip,
  onUnskip,
}: {
  q: AskQuestion
  value: QuestionAnswer
  skipped: boolean
  invalid: boolean
  registerField: (id: string, element: HTMLDivElement | null) => void
  onChange: (id: string, val: QuestionAnswer) => void
  onSkip: (id: string) => void
  onUnskip: (id: string) => void
}) {
  const { t } = useTranslation()
  const fieldId = useId()
  const questionId = `${fieldId}-label`
  const errorId = `${fieldId}-error`
  const hasOptions = q.options && q.options.length > 0
  const isMulti = q.multi_select === true

  if (skipped) {
    return (
      <div data-slot="question-skipped" className="m-tool-call-block__question-skipped">
        <span data-slot="question-skipped-text" className="m-tool-call-block__question-skipped-text">
          {q.question}
        </span>
        <Button icon={<ArrowUTurnLeft />} variant="secondary" size="sm" onPress={() => onUnskip(q.id)}>
          {t('chat.tool.undo')}
        </Button>
      </div>
    )
  }

  return (
    <div ref={(element) => registerField(q.id, element)} data-slot="question" className="m-tool-call-block__question">
      <div data-slot="question-header" className="m-tool-call-block__question-header">
        <div id={questionId} data-slot="question-text" className="m-tool-call-block__question-text">
          {q.question}
          {/* The mark and the withheld skip button are one decision: an asker
              that will not take an answer without this one leaves nothing to
              skip to. */}
          {q.required && (
            <span
              aria-label={t('chat.tool.requiredQuestion')}
              data-slot="question-required"
              className="m-tool-call-block__question-required"
            >
              *
            </span>
          )}
        </div>
        {!q.required && (
          <Button icon={<SkipForward />} variant="ghost" size="sm" onPress={() => onSkip(q.id)}>
            {t('chat.tool.skipQuestion')}
          </Button>
        )}
      </div>

      {hasOptions &&
        (isMulti ? (
          <CheckboxGroup
            data-slot="question-answer"
            aria-labelledby={questionId}
            aria-describedby={invalid ? errorId : undefined}
            isInvalid={invalid}
            name={q.id}
            value={Array.isArray(value.selected) ? value.selected : []}
            onChange={(selected) => onChange(q.id, { ...value, selected })}
            className="m-tool-call-block__ask-options"
          >
            {q.options!.map((opt) => (
              <Checkbox
                key={opt.label}
                value={opt.label}
                description={opt.description}
                className="m-tool-call-block__ask-option"
              >
                {opt.label}
              </Checkbox>
            ))}
          </CheckboxGroup>
        ) : (
          // Number keys pick an option while focus is in the group — Pro's
          // questionnaire does the same, and so do most chat clients' polls.
          // The listener wraps the radios and nothing else: the notes box is a
          // sibling of this element, so a digit typed there stays a digit. Not
          // with a modifier either (those are the app's shortcuts). No
          // advancing to the next question: every question is on screen at
          // once, and a note may still be coming for this one.
          <div
            data-slot="question-keys"
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey) return
              const digit = Number(event.key)
              const option = Number.isInteger(digit) && digit >= 1 ? q.options![digit - 1] : undefined
              if (!option) return
              event.preventDefault()
              onChange(q.id, { ...value, selected: option.label })
            }}
          >
            <RadioGroup
              data-slot="question-answer"
              aria-labelledby={questionId}
              aria-describedby={invalid ? errorId : undefined}
              isInvalid={invalid}
              name={q.id}
              value={typeof value.selected === 'string' ? value.selected : ''}
              onChange={(selected) => onChange(q.id, { ...value, selected })}
              className="m-tool-call-block__ask-options"
            >
              {q.options!.map((opt, index) => (
                <Radio
                  key={opt.label}
                  value={opt.label}
                  description={opt.description}
                  className="m-tool-call-block__ask-option"
                >
                  {opt.label}
                  {index < 9 && <span aria-hidden="true"> ({index + 1})</span>}
                </Radio>
              ))}
            </RadioGroup>
          </div>
        ))}

      {/* Withheld where nothing could carry what was typed. A box that discards
          what is put in it is worse than no box, and this one would take the
          answer with it: `formatAnswer` folds a note into the selection, so a
          note beside a valid choice is what makes the pair unplaceable. */}
      {acceptsText(q) && (
        <div
          data-slot="question-notes"
          data-has-options={hasOptions || undefined}
          className="m-tool-call-block__question-notes"
        >
          <TextField
            data-slot="question-answer"
            name={`${q.id}-notes`}
            autoComplete="off"
            aria-labelledby={questionId}
            aria-describedby={invalid ? errorId : undefined}
            aria-invalid={invalid || undefined}
            value={value.notes}
            onChange={(e) => onChange(q.id, { ...value, notes: e })}
            placeholder={hasOptions ? t('chat.tool.notesPlaceholder') : t('chat.tool.askUserPlaceholder')}
          />
        </div>
      )}
      {invalid && (
        <p id={errorId} role="alert" data-slot="question-error" className="m-tool-call-block__error-text">
          {t('chat.tool.answerRequired')}
        </p>
      )}
    </div>
  )
}

export function AskUserBlock({
  data,
  onAnswered,
  chromeless = false,
}: {
  data: ToolCallDisplay
  onAnswered?: () => void
  /** The form with no card or key around it, for a question that is already
   *  inside another tool's panel — a delegated run's. A card inside a panel
   *  is a rounder corner inside a squarer one, the wrong way up the ladder. */
  chromeless?: boolean
}) {
  const { t } = useTranslation()
  const presentation = useContext(ChatToolPresentationContext)
  const expansion = usePanelExpansion(
    `${data.call_id}:ask`,
    data.answer_error !== undefined,
    data.status === 'pending' || data.answer_error !== undefined,
  )
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>({})
  const [skippedSet, setSkippedSet] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState(false)
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [emptyFormError, setEmptyFormError] = useState(false)
  const fieldRefs = useRef(new Map<string, HTMLDivElement>())
  const markOrphaned = useConversationStore((s) => s.markApprovalOrphaned)
  const retireAnswered = useConversationStore((s) => s.retireAnsweredApproval)

  // Held rather than read live, because answering retires the queue entry this
  // comes out of: without the ref the form would swap back to the call's own
  // input the instant send succeeded, taking every selection with it.
  const pending = useConversationStore((s) => {
    const attention = data.approval_id ? s.attention[data.approval_id] : undefined
    return attention?.kind === 'approval' || attention?.kind === 'ask' ? attention.arguments : undefined
  })
  const form = useRef<string | undefined>(undefined)
  if (pending) form.current = pending

  const questions = useMemo<AskQuestion[]>(
    () => askQuestionsFrom(pending ?? form.current ?? data.arguments),
    [pending, data.arguments],
  )

  const getAnswer = (id: string, q: AskQuestion) => answers[id] ?? emptyAnswer(q)

  const handleChange = useCallback((id: string, val: QuestionAnswer) => {
    setAnswers((prev) => ({ ...prev, [id]: val }))
    setEmptyFormError(false)
    setSkippedSet((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const handleSkip = useCallback((id: string) => {
    setSkippedSet((prev) => new Set(prev).add(id))
    setEmptyFormError(false)
  }, [])

  const handleUnskip = useCallback((id: string) => {
    setEmptyFormError(false)
    setSkippedSet((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const registerField = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) fieldRefs.current.set(id, element)
    else fieldRefs.current.delete(id)
  }, [])

  const focusQuestion = useCallback((id: string | undefined) => {
    if (!id) return
    requestAnimationFrame(() => {
      const field = fieldRefs.current.get(id)
      field
        ?.querySelector<HTMLElement>(
          '[data-slot="question-answer"] input, [data-slot="question-answer"] [role="radio"], [data-slot="question-answer"] [role="checkbox"], [data-slot="question-answer"]',
        )
        ?.focus()
    })
  }, [])

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const approvalId = data.approval_id
      if (!approvalId) return
      setSubmitAttempted(true)
      const missing = questions.filter((q) => q.required && !hasRequiredAnswer(q, answers[q.id]))
      const hasAnyAnswer = questions.some((q) => skippedSet.has(q.id) || hasContent(q, answers[q.id]))
      setEmptyFormError(!hasAnyAnswer)
      if (missing.length > 0 || !hasAnyAnswer) {
        focusQuestion(missing[0]?.id ?? questions[0]?.id)
        return
      }
      const result: Record<string, string> = {}
      for (const q of questions) {
        result[q.id] = formatAnswer(answers[q.id], skippedSet.has(q.id))
      }
      setSending(true)
      // The answer sent back to the backend, not anything drawn.
      // eslint-disable-next-line meridian-ui/no-json-tool-display -- wire payload, not display
      const response = JSON.stringify(result)
      api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'respond', response } }).then(
        // Same reason as `PendingApproval`: the queue is a separate ledger and
        // learns nothing from an answer given here. A question answered on this
        // form and left in it is offered again as a notification — "go and answer this"
        // for something already answered — the moment the reader moves on.
        () => {
          retireAnswered(approvalId)
          onAnswered?.()
        },
        // Nobody is listening any more: say so instead of leaving a form that
        // silently discards what the user typed — and say what the backend
        // said, which is the only account of why.
        (err: unknown) => {
          setSending(false)
          markOrphaned(approvalId, errorMessage(err))
        },
      )
    },
    [answers, skippedSet, questions, data.approval_id, markOrphaned, retireAnswered, onAnswered, focusQuestion],
  )

  // A question the asker will not do without has to be answered before this
  // form can go, and the check belongs here rather than only on the way out:
  // the backend declines the *whole* payload over one missing required answer,
  // and by then the card has already reported success and retired the queue
  // entry, so every other answer is lost without a word.
  const unanswered = questions.filter((q) => q.required && !hasRequiredAnswer(q, answers[q.id]))
  const standalonePending = !chromeless && data.status === 'pending'
  const inCard = !chromeless && !standalonePending && presentation === 'card'
  // In a bubble the panel is the lower half of the block and carries no
  // padding of its own — each section brings its inset, as ChatToolPanelHeader
  // and ChatToolPanelFooter do. Left empty, the form sat flush against the
  // block's edge. Chromeless and standalonePending bring their own container padding.
  const section =
    chromeless || standalonePending
      ? undefined
      : inCard
        ? 'm-tool-call-block__card-section'
        : 'm-tool-call-block__bubble-section'
  const body = (
    <>
      {data.status === 'pending' && (
        <form
          data-slot="ask-user-form"
          className={joinClasses('m-tool-call-block__ask-form', section)}
          aria-busy={sending}
          noValidate
          onSubmit={handleSubmit}
        >
          {questions.map((q) => (
            <QuestionBlock
              key={q.id}
              q={q}
              value={getAnswer(q.id, q)}
              skipped={skippedSet.has(q.id)}
              invalid={submitAttempted && q.required === true && !hasRequiredAnswer(q, answers[q.id])}
              registerField={registerField}
              onChange={handleChange}
              onSkip={handleSkip}
              onUnskip={handleUnskip}
            />
          ))}
          {emptyFormError && (
            <p role="alert" data-slot="ask-user-form-error" className="m-tool-call-block__error-text">
              {t('chat.tool.answerOrSkip')}
            </p>
          )}
          <div data-slot="ask-user-actions" className="m-tool-call-block__ask-actions">
            <Button icon={<Send />} type="submit" isPending={sending}>
              {t('chat.tool.askUserSubmit')}
            </Button>
            {/* A disabled button with no reason beside it reads as broken. Only
                once something has been filled in, so it is a correction rather
                than a demand made before anyone has started. */}
            {unanswered.length > 0 && questions.some((q) => hasContent(q, answers[q.id])) && (
              <span role="status" data-slot="ask-user-required-pending" className="m-tool-call-block__muted-caption">
                {t('chat.tool.askUserRequiredPending', { count: unanswered.length })}
              </span>
            )}
          </div>
        </form>
      )}

      {/* The questions are left on screen — they are still worth reading — but
          the form goes, since there is no longer anyone to send it to, and
          whatever did become of it is said here instead. */}
      {data.status !== 'pending' && data.status !== 'completed' && (
        <div data-slot="ask-user-outcome" className={section}>
          <CardOutcome status={data.status} reason={data.answer_error} />
        </div>
      )}

      {data.result && (
        <div data-slot="ask-user-result" data-in-card={inCard || undefined} className="m-tool-call-block__ask-result">
          <div data-slot="ask-user-result-scroll" className="m-tool-call-block__ask-result-scroll">
            <AskAnswers
              result={data.result}
              questions={questions}
              className={inCard ? 'm-tool-call-block__card-section' : 'm-tool-call-block__bubble-result'}
            />
          </div>
        </div>
      )}

      {data.status === 'completed' && !data.result && questions.length > 0 && (
        <div data-slot="ask-user-result" data-in-card={inCard || undefined} className="m-tool-call-block__ask-result">
          <div data-slot="ask-user-result-scroll" className="m-tool-call-block__ask-result-scroll">
            <dl
              data-slot="ask-user-answers"
              className={joinClasses(
                'm-tool-call-block__ask-answers',
                inCard ? 'm-tool-call-block__card-section' : 'm-tool-call-block__bubble-result',
              )}
            >
              {questions.map((q) => (
                <div key={q.id} data-slot="ask-user-answer" className="m-tool-call-block__ask-answer">
                  <dt data-slot="ask-user-answer-question" className="m-tool-call-block__ask-question">
                    {q.question}
                  </dt>
                  {q.options && q.options.length > 0 && (
                    <dd data-slot="ask-user-answer-value" className="m-tool-call-block__ask-value">
                      {q.options.map((opt) => opt.label).join(' · ')}
                    </dd>
                  )}
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </>
  )

  if (chromeless) {
    return (
      <div data-slot="ask-user" data-status={data.status} className="m-tool-call-block__ask-chromeless">
        {body}
      </div>
    )
  }

  // An active question is an interactive form, not a collapsible tool log or
  // chat bubble — render it as a single quiet, border-light prompt surface.
  if (standalonePending) {
    return (
      <div data-slot="ask-user-prompt" data-status={data.status} className="m-tool-call-block__ask-prompt">
        {body}
      </div>
    )
  }

  if (presentation === 'bubble') {
    const answerSummary =
      data.status === 'completed'
        ? data.result
          ? summarizeAskAnswers(data.result)
          : questions[0]?.question?.trim() || null
        : null
    return (
      <ChatTool state={mapChatToolState(data.status)} {...expansion}>
        <ChatToolTrigger
          endContent={
            answerSummary ? (
              <span data-slot="ask-user-summary" className="m-tool-call-block__trigger-meta">
                {answerSummary}
              </span>
            ) : null
          }
        >
          <ChatToolStatusIcon />
          <span data-slot="ask-user-title" className="m-tool-call-block__trigger-title">
            {t('chat.tool.askUser')}
          </span>
        </ChatToolTrigger>
        <ChatToolContent>{body}</ChatToolContent>
      </ChatTool>
    )
  }

  return (
    <div data-slot="ask-user-card" className="m-tool-call-block__card">
      <div data-slot="ask-user-header" className="m-tool-call-block__card-header">
        <CircleQuestion className="m-tool-call-block__icon-sm" />
        <span data-slot="ask-user-title" className="m-tool-call-block__card-title">
          {t('chat.tool.askUser')}
        </span>
        {/* No spinner here for `running`: the body below says so in words, and
            two of them side by side read as two things happening. */}
        {data.status === 'completed' && <Check className="m-tool-call-block__card-check" />}
      </div>
      {body}
    </div>
  )
}

// ---- Diff extraction for file-editing tools (write_file / edit_file / apply_patch,
// and a hosted Claude Code's Write / Edit, which carry the same arguments) ----
// The card itself lives in file-diff-card.tsx, shared with the workspace panel.

function firstString(args: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string') return value
  }
  return null
}

function writeFileDiff(args: Record<string, unknown>): FileDiff[] | null {
  // `path` is native write_file; `file_path` is Claude Code `Write`; `Path`/`TargetFile` are Antigravity.
  const path = firstString(args, 'path', 'file_path', 'Path', 'TargetFile')
  const content = firstString(args, 'content', 'Content', 'CodeContent')
  if (path === null || content === null) return null
  return [
    {
      path,
      op: 'modify',
      lines: splitDiffText(content).map((text): DiffLine => ({ kind: 'add', text })),
    },
  ]
}

function appendLineDiff(lines: DiffLine[], oldStr: string, newStr: string) {
  for (const change of diffLines(oldStr, newStr)) {
    const kind: DiffLineKind = change.added ? 'add' : change.removed ? 'remove' : 'context'
    for (const text of splitDiffText(change.value)) lines.push({ kind, text })
  }
}

function editFileDiff(args: Record<string, unknown>): FileDiff[] | null {
  const path = firstString(args, 'file_path', 'Path', 'TargetFile')
  if (path === null) return null

  const oldStr = firstString(args, 'old_string', 'Target', 'TargetContent')
  const newStr = firstString(args, 'new_string', 'Replacement', 'ReplacementContent')
  if (oldStr !== null && newStr !== null) {
    const lines: DiffLine[] = []
    appendLineDiff(lines, oldStr, newStr)
    return [
      {
        path,
        op: 'modify',
        replaceAll: args.replace_all === true || args.AllowMultiple === true,
        lines,
      },
    ]
  }

  // Antigravity multi-edit calls (`edit_file` with `Edits` or `multi_replace_file_content` with `ReplacementChunks`).
  const batch = Array.isArray(args.Edits)
    ? args.Edits
    : Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : null
  if (batch && batch.length > 0) {
    const lines: DiffLine[] = []
    let matched = 0
    for (const item of batch) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      const target = firstString(entry, 'Target', 'TargetContent')
      const replacement = firstString(entry, 'Replacement', 'ReplacementContent')
      if (target === null || replacement === null) continue
      if (matched > 0) lines.push({ kind: 'hunk', text: '@@' })
      appendLineDiff(lines, target, replacement)
      matched++
    }
    if (matched > 0) {
      return [{ path, op: 'modify', lines }]
    }
  }

  return null
}

function applyPatchDiff(args: Record<string, unknown>): FileDiff[] | null {
  const patch = typeof args.patch === 'string' ? args.patch : null
  if (patch === null) return null
  const parsed = parsePatchText(patch)
  if (parsed.length > 0) return parsed
  // Unrecognized format: still show the raw patch with real newlines.
  return [
    {
      path: '',
      op: 'modify',
      lines: splitDiffText(patch).map((text): DiffLine => ({ kind: 'context', text })),
    },
  ]
}

function toolFileDiffs(toolName: string, args: Record<string, unknown>): FileDiff[] | null {
  switch (toolUi(toolName)?.diff) {
    case 'write':
      return writeFileDiff(args)
    case 'edit':
      return editFileDiff(args)
    // `update_plan`'s patch is the same envelope, aimed at the one `plan.md`.
    case 'patch':
      return applyPatchDiff(args)
    default:
      return null
  }
}

/**
 * A button, not a link. It expands content in place and goes nowhere, and a
 * React Aria `Link` with `onPress` and no `href` renders `<span role="link">`:
 * measured, that announces itself as a link to a screen reader and — the part
 * with no workaround — answers Enter but **not** Space, which is half of a
 * button's keyboard contract. `ghost` keeps the quiet look the link had.
 */
function ResultToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  const { t } = useTranslation()
  return (
    <div data-slot="result-toggle" className="m-tool-call-block__result-toggle">
      <Button variant="secondary" size="sm" onPress={onToggle}>
        {t(expanded ? 'chat.tool.showLess' : 'chat.tool.showFullResult')}
      </Button>
    </div>
  )
}

/** A line under a listing saying what was left out of it. */
function Footnote({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="tool-footnote" className="m-tool-call-block__footnote">
      {children}
    </div>
  )
}

/** A result that is one sentence about nothing — no matches, an empty
 *  directory — said in the panel's own words rather than the tool's. */
function EmptyLine({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="tool-empty" className="m-tool-call-block__empty">
      {children}
    </div>
  )
}

function PlainText({ text, className }: { text: string; className?: string }) {
  return (
    <pre data-slot="plain-text" className={joinClasses('m-tool-call-block__plain-text', className)}>
      {text}
    </pre>
  )
}

/** The first `limit` characters, cut at a line end so no line is torn. */
function headOf(text: string, limit: number): string {
  if (text.length <= limit) return text
  const cut = text.lastIndexOf('\n', limit)
  return text.slice(0, cut > limit / 2 ? cut : limit)
}

/**
 * The file `read_file` returned, numbered from one. The tool has no range
 * argument, so what came back starts at the file's first line and the gutter
 * can say so; a reader can name a line to the model by its number.
 */
function ReadFileResult({ result, path, startLine }: { result: string; path: string; startLine?: number }) {
  const { t } = useTranslation()
  const { content, truncated: capped, startLine: parsedStart } = useMemo(() => parseReadFileOutput(result), [result])
  const [expanded, setExpanded] = useState(false)
  const long = content.length > 2000
  const body = long && !expanded ? headOf(content, 2000) : content
  return (
    <div data-slot="read-file-result" className="m-tool-call-block__read-file">
      <div data-slot="read-file-scroll" className="m-tool-call-block__scroll-lg">
        <NumberedCode code={body} language={pathExtension(path)} startLine={parsedStart ?? startLine ?? 1} />
      </div>
      {content !== '' && <CopyButton text={content} className="m-tool-call-block__read-copy" />}
      {long && <ResultToggle expanded={expanded} onToggle={() => setExpanded((current) => !current)} />}
      {capped && (
        <Footnote>
          {capped.totalBytes !== null
            ? t('chat.tool.panel.fileTruncatedTotal', { bytes: capped.totalBytes.toLocaleString() })
            : t('chat.tool.panel.fileTruncated')}
        </Footnote>
      )}
    </div>
  )
}

function SearchResult({ result }: { result: string }) {
  const { t } = useTranslation()
  const { body, footnote } = useMemo(() => splitListingFootnote(result), [result])
  const matches = useMemo(() => parseSearchMatches(body), [body])
  const groups = useMemo(() => {
    const map = new Map<string, { line: number; text: string }[]>()
    for (const m of matches ?? []) {
      const existing = map.get(m.file)
      if (existing) existing.push({ line: m.line, text: m.text })
      else map.set(m.file, [{ line: m.line, text: m.text }])
    }
    return Array.from(map.entries()).map(([file, items]) => ({ file, matches: items }))
  }, [matches])

  if (!matches) {
    if (body.trim() === NO_SEARCH_MATCHES) return <EmptyLine>{t('chat.tool.panel.noMatches')}</EmptyLine>
    return <PlainText text={body} />
  }

  return (
    <ToolSearchResult
      groups={groups}
      emptyMessage={t('chat.tool.panel.noMatches')}
      footnote={
        footnote.showingFirst !== null ? t('chat.tool.panel.showingFirst', { count: footnote.showingFirst }) : undefined
      }
      renderIcon={(file) => <FileIcon path={file} />}
    />
  )
}

/** `glob` answers with bare paths and nothing else — never `path:line:text`,
 *  so it gets a list of its own rather than a search's parser. */
function GlobResult({ result }: { result: string }) {
  const { t } = useTranslation()
  const { body, footnote } = useMemo(() => splitListingFootnote(result), [result])
  const { paths, empty } = useMemo(() => parseGlobResult(body), [body])
  const entries = useMemo(() => paths.map((path) => ({ path, kind: 'file' as const })), [paths])
  if (empty) return <EmptyLine>{t('chat.tool.panel.noGlobMatches')}</EmptyLine>
  return (
    <ToolFileList
      entries={entries}
      emptyMessage={t('chat.tool.panel.noGlobMatches')}
      footnote={
        footnote.showingFirst !== null ? t('chat.tool.panel.showingFirst', { count: footnote.showingFirst }) : undefined
      }
      renderIcon={(entry) => <FileIcon path={entry.path} />}
    />
  )
}

function DirectoryResult({ result }: { result: string }) {
  const { t } = useTranslation()
  const entries = useMemo(() => parseDirectoryListing(result), [result])
  const list = useMemo(
    () => (entries ?? []).map((entry) => ({ path: entry.name, kind: entry.kind, size: entry.size })),
    [entries],
  )
  if (entries === null) return <PlainText text={result} />
  return (
    <ToolFileList
      entries={list}
      emptyMessage={t('chat.tool.panel.emptyDirectory')}
      renderIcon={(entry) =>
        entry.kind === 'dir' ? (
          <Folder aria-hidden className="m-tool-call-block__icon-sm" />
        ) : entry.kind === 'link' ? (
          <Link aria-hidden className="m-tool-call-block__icon-sm" />
        ) : (
          <FileIcon path={entry.path} />
        )
      }
    />
  )
}

/**
 * What a command printed, in the parts `formatted()` joined: stdout, then
 * stderr in its own tinted section. The trailers — exit code, timeout, the
 * command's own cap — are chips in the panel header, drawn by the block.
 */
function CommandOutputView({ output }: { output: CommandOutput }) {
  const { t } = useTranslation()
  return (
    <ToolCommandView
      stdout={output.stdout}
      stderr={output.stderr}
      noOutput={output.noOutput}
      emptyMessage={t('chat.shell.noOutput')}
      stderrLabel={t('chat.tool.panel.stderr')}
    />
  )
}

/** The command itself, as the shell will see it. Highlighted as bash, which is
 *  the backend's default shell on every platform including Windows; a hosted
 *  agent's `Bash` is bash by name. */
function CommandCode({ command }: { command: string }) {
  return (
    <div data-slot="command-code" className="m-tool-call-block__command-code">
      {/* Wrapped, not scrolled: a command is read whole before it is
          approved, and a long `cd … && …` scrolled off to the right is the
          part that matters least visible. The copy button keeps its corner. */}
      <div data-slot="command-code-scroll" className="m-tool-call-block__command-scroll">
        <ShikiCode code={command} language="bash" />
      </div>
      <CopyButton text={command} className="m-tool-call-block__command-copy" />
    </div>
  )
}

/**
 * Prose a tool returned, rendered as prose: a sub-agent's report, a skill's
 * text. Bounded with a fade and a toggle past 1500 characters, since a report
 * can be pages and the panel is inside a bubble.
 */
function CollapsibleMarkdown({ content, blockId }: { content: string; blockId: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const long = content.length > 1500
  return (
    <div data-slot="collapsible-markdown" className="m-tool-call-block__collapsible">
      <div
        data-slot="collapsible-markdown-body"
        data-clamped={(long && !open) || undefined}
        className="m-tool-call-block__collapsible-body"
      >
        <MarkdownContent content={content} blockId={blockId} />
        {long && !open && (
          <div aria-hidden data-slot="collapsible-markdown-fade" className="m-tool-call-block__collapsible-fade" />
        )}
      </div>
      {long && (
        // A button for the same reason `ResultToggle` is one: this opens
        // content in place rather than going anywhere.
        <Button variant="secondary" size="sm" onPress={() => setOpen((current) => !current)}>
          {t(open ? 'chat.tool.showLess' : 'chat.tool.showFullResult')}
        </Button>
      )}
    </div>
  )
}

function ToolErrorResult({ result }: { result: string }) {
  const [expanded, setExpanded] = useState(false)
  const truncated = result.length > 1000
  return (
    <div data-slot="tool-error-result" className="m-tool-call-block__error-result">
      <ChatToolError>{truncated && !expanded ? `${result.slice(0, 1000)}…` : result}</ChatToolError>
      {truncated && <ResultToggle expanded={expanded} onToggle={() => setExpanded((current) => !current)} />}
    </div>
  )
}

function ToolResult({
  toolName,
  result,
  args,
  callId,
}: {
  toolName: string
  result: string
  args: Record<string, unknown>
  callId: string
}) {
  // Which view is decided per tool in `lib/tool-catalog.ts`, where the gate
  // holds every tool to having decided.
  switch (rendererFor(toolName).result) {
    case 'read-file': {
      const startLine =
        typeof args.StartLine === 'number' && Number.isInteger(args.StartLine) && args.StartLine > 0
          ? args.StartLine
          : typeof args.offset === 'number' && Number.isInteger(args.offset) && args.offset > 0
            ? args.offset
            : undefined
      return (
        <ReadFileResult
          result={result}
          path={String(args.path ?? args.file_path ?? args.Path ?? args.AbsolutePath ?? args.File ?? '')}
          startLine={startLine}
        />
      )
    }
    case 'search':
      return <SearchResult result={result} />
    case 'glob':
      return <GlobResult result={result} />
    case 'directory':
      return <DirectoryResult result={result} />
    // A skill, a sub-agent's report, a fetched page: Markdown written for a
    // reader, which reads better drawn as such than as a wall of `#` and `-`.
    case 'markdown':
      return (
        <div data-slot="markdown-result" className="m-tool-call-block__markdown-result">
          <CollapsibleMarkdown content={result} blockId={`${callId}:result`} />
        </div>
      )
    // `read_plan`: the plan is Markdown inside a JSON envelope.
    case 'structured':
      if (toolName === 'read_plan') {
        const plan = planContentOf(result)
        if (plan !== null) {
          return (
            <div data-slot="plan-result" className="m-tool-call-block__markdown-result">
              <CollapsibleMarkdown content={plan} blockId={`${callId}:plan`} />
            </div>
          )
        }
      }
      return <ToolTextResult text={result} />
    // `command` reaches here only when the output did not parse as one.
    case 'command':
    case 'text':
    case 'own-block':
      return <ToolTextResult text={result} />
  }
}

function planContentOf(result: string): string | null {
  try {
    const parsed: unknown = JSON.parse(result)
    if (typeof parsed === 'object' && parsed !== null && 'content' in parsed) {
      const content = (parsed as { content: unknown }).content
      return typeof content === 'string' ? content : null
    }
  } catch {
    /* not the envelope */
  }
  return null
}

/** Too long for the header's meta line: it gets a block in the body. An
 *  object or an array always does — it is drawn as fields, not flattened. */
function isLongArg(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\n') || value.length > 80
  return !isInlineValue(value)
}

/**
 * The short arguments, on one wrapping line under the title: `路径 src/lib ·
 * 最大结果数 50`. Every panel has this line where it has such arguments, so
 * a search, a memory write and an MCP call all open on the same shape.
 */
function ArgsMeta({ entries }: { entries: [string, unknown][] }) {
  const { t } = useTranslation()
  return (
    <span data-slot="tool-args-meta" className="m-tool-call-block__args-meta">
      {entries.map(([key, value]) => (
        <span key={key} data-slot="tool-args-meta-entry" className="m-tool-call-block__args-meta-entry">
          <span data-slot="tool-args-meta-label" className="m-tool-call-block__args-meta-label">
            {fieldLabel(t, key)}
          </span>
          <span
            data-slot="tool-args-meta-value"
            onPointerEnter={titleIfTruncated}
            className="m-tool-call-block__args-meta-value"
          >
            {typeof value === 'string' ? value : <ToolValue value={value} />}
          </span>
        </span>
      ))}
    </span>
  )
}

/**
 * The long arguments, each as a block under its label: a prompt, a patch
 * that could not be parsed, a JSON payload. What is short is in the header.
 */
function ArgsList({ entries }: { entries: [string, unknown][] }) {
  const { t } = useTranslation()
  if (entries.length === 0) return null
  return (
    <dl data-slot="tool-args-list" className="m-tool-call-block__args-list">
      {entries.map(([key, value]) => (
        <Fragment key={key}>
          <dt data-slot="tool-args-list-label" className="m-tool-call-block__args-list-label">
            {fieldLabel(t, key)}
          </dt>
          {typeof value === 'string' ? (
            <dd data-slot="tool-args-list-value" data-kind="string" className="m-tool-call-block__args-list-value">
              {value}
            </dd>
          ) : (
            <dd data-slot="tool-args-list-value" className="m-tool-call-block__args-list-value">
              <ToolValue value={value} />
            </dd>
          )}
        </Fragment>
      ))}
    </dl>
  )
}

/** The chips a command's trailers become. */
function commandChips(t: TFunction, output: CommandOutput): React.ReactNode[] {
  const chips: React.ReactNode[] = []
  if (output.exitCode !== null) {
    chips.push(
      <Badge key="exit" size="sm" tone={output.exitCode === 0 ? 'neutral' : 'danger'}>
        {t('chat.shell.exitCode', { code: output.exitCode })}
      </Badge>,
    )
  }
  if (output.timedOut) {
    chips.push(
      <Badge key="timeout" size="sm" tone="warning">
        {t('chat.tool.panel.timedOut')}
      </Badge>,
    )
  }
  if (output.truncated) {
    chips.push(
      <Badge key="cap" size="sm">
        {t('chat.shell.truncated')}
      </Badge>,
    )
  }
  return chips
}

/** What a card says when it asks to run a call outside the sandbox. The two
 *  kinds are different situations and must not share words: a denial ran the
 *  command inside the sandbox, an unreadable setting ran nothing anywhere. */
export function escalationPromptKey(kind: ApprovalRetryKind) {
  return kind === 'settings_unreadable' ? 'chat.tool.settingsUnreadablePrompt' : 'chat.tool.sandboxRetryPrompt'
}

export function escalationAllowKey(kind: ApprovalRetryKind) {
  return kind === 'settings_unreadable' ? 'chat.tool.runOutsideSandbox' : 'chat.tool.retryWithoutSandbox'
}

export function PendingApproval({
  approvalId,
  retry,
  acpEscalation,
  onAnswered,
}: {
  approvalId: string
  /** Set when this asks to run an already-asked call outside the sandbox. */
  retry?: ApprovalEscalation
  /** Escalation context reported by a hosted ACP agent's automatic reviewer. */
  acpEscalation?: AcpApprovalEscalation
  /** Called once an answer is accepted. Ordinary approvals need nothing here —
   *  the tool result that follows retires the card — but a delegated run's
   *  result is emitted on its own conversation, which the card's session
   *  never hears about. */
  onAnswered?: () => void
}) {
  const { t } = useTranslation()
  // One state, not two booleans: the pair had combinations that mean nothing
  // ("sent" and "typing a reason" at once) and no way to express "sending
  // failed, put the buttons back".
  const [ui, setUi] = useState<'idle' | 'feedback' | 'sent'>('idle')
  const [feedback, setFeedback] = useState('')
  const markOrphaned = useConversationStore((s) => s.markApprovalOrphaned)
  const retireAnswered = useConversationStore((s) => s.retireAnsweredApproval)
  const isEscalation = retry !== undefined

  // The refuse shortcut cannot refuse on its own — a reason may be typed — so
  // it asks; this is the answer, and taking it up clears the ask.
  const denyRequested = useConversationStore((s) => s.denyRequestApprovalId === approvalId)
  const consumeDenyRequest = useConversationStore((s) => s.consumeDenyRequest)
  useEffect(() => {
    if (!denyRequested) return
    if (ui === 'idle') setUi('feedback')
    consumeDenyRequest(approvalId)
  }, [denyRequested, ui, approvalId, consumeDenyRequest])

  // Optimistic, with a way back. The backend rejects when it is no longer
  // holding the turn open, and a card that swallowed that would spin forever.
  const decide = (send: () => Promise<void>) => {
    const previous = ui
    setUi('sent')
    send().then(
      () => {
        // The queue is a separate ledger from this card, and it does not learn
        // anything from an answer given here. Left in it, this question is
        // offered again as a notification the moment the reader moves to another
        // conversation — buttons for a decision that has already been made.
        retireAnswered(approvalId)
        onAnswered?.()
      },
      (err: unknown) => {
        setUi(previous)
        markOrphaned(approvalId, errorMessage(err))
      },
    )
  }

  if (ui === 'sent') {
    return (
      <div data-slot="approval-sent" className="m-tool-call-block__approval-sent">
        <span aria-hidden>
          <Spinner size="sm" />
        </span>
        <span data-slot="approval-sent-text" className="m-tool-call-block__approval-sent-text">
          {t('chat.tool.running')}
        </span>
      </div>
    )
  }

  if (ui === 'idle') {
    const acpModeLabel = acpEscalation?.mode
      ? t(`chat.acp.value.mode.${acpEscalation.mode.toLowerCase()}`, { defaultValue: acpEscalation.mode })
      : null
    const acpTriggerDetail = acpEscalation?.reason
      ? acpEscalation.reason
      : acpEscalation?.trigger_type === 'default_fallback'
        ? t('chat.tool.acpAutoReviewTrigger.default_fallback')
        : acpEscalation?.trigger_type
          ? t('chat.tool.acpAutoReviewTrigger.generic', { trigger: acpEscalation.trigger_type })
          : null
    const escalationNotice = isEscalation ? (
      <div data-slot="approval-escalation" className="m-tool-call-block__notice-line">
        <TriangleAlert data-tone="warning" className="m-tool-call-block__icon-sm" />
        <span data-slot="approval-escalation-text">
          {t(escalationPromptKey(retry.kind))}
          {/* What went wrong, verbatim: the card is asking the user to
              decide without the setting, and this is why it has to. */}
          {retry.kind === 'settings_unreadable' && (
            <span data-slot="approval-escalation-error" className="m-tool-call-block__escalation-error">
              {retry.reason}
            </span>
          )}
        </span>
      </div>
    ) : acpEscalation ? (
      <div data-slot="acp-approval-escalation" className="m-tool-call-block__notice-line">
        <ShieldCheck className="m-tool-call-block__icon-sm" />
        <span data-slot="acp-approval-escalation-text">
          {t('chat.tool.acpAutoReviewEscalated')}
          {acpModeLabel ? ` · ${t('chat.tool.acpAutoReviewMode', { mode: acpModeLabel })}` : ''}
          {acpTriggerDetail ? ` — ${acpTriggerDetail}` : ''}
        </span>
      </div>
    ) : undefined

    return (
      <ChatToolApproval notice={escalationNotice}>
        {/* The label in its own span, with the chord beside it as a hint the
            accessible name leaves out: `aria-keyshortcuts` is what a screen
            reader announces, and `aria-hidden` keeps the hint from being read
            as part of the button's name. */}
        <Button
          icon={<X />}
          variant="destructive"
          aria-keyshortcuts={ariaHotkey(DENY_HOTKEY)}
          onPress={() => setUi('feedback')}
        >
          <span data-slot="approval-deny-label">{t('chat.tool.deny')}</span>
          <HotkeyHint combo={DENY_HOTKEY} />
        </Button>
        <Button
          icon={<Check />}
          aria-keyshortcuts={ariaHotkey(APPROVE_HOTKEY)}
          onPress={() =>
            decide(() => api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'approve' } }))
          }
        >
          <span data-slot="approval-allow-label">
            {retry ? t(escalationAllowKey(retry.kind)) : t('chat.tool.allow')}
          </span>
          <HotkeyHint combo={APPROVE_HOTKEY} />
        </Button>
      </ChatToolApproval>
    )
  }

  const deny = () =>
    decide(() =>
      api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'deny', reason: feedback || null } }),
    )

  return (
    <div data-slot="approval-feedback" className="m-tool-call-block__approval-feedback">
      <TextField
        name="tool-denial-reason"
        autoComplete="off"
        aria-label={t('chat.tool.denyReason')}
        value={feedback}
        onChange={(e) => setFeedback(e)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') deny()
          else if (e.key === 'Escape') {
            e.preventDefault()
            setUi('idle')
          }
        }}
        placeholder={t('chat.tool.denyReasonPlaceholder')}
        autoFocus
      />
      <ChatToolApproval className="m-tool-call-block__approval-compact">
        <Button variant="secondary" onPress={() => setUi('idle')}>
          {t('chat.tool.cancel')}
        </Button>
        <Button icon={<X />} variant="destructive" onPress={deny}>
          {feedback.trim() ? t('chat.tool.denyWithReason') : t('chat.tool.deny')}
        </Button>
      </ChatToolApproval>
    </div>
  )
}

interface RawWebSearchSource {
  title?: string
  url?: string
  content?: string
  snippet?: string
  favicon?: string | null
  site_name?: string
}

interface ParsedWebSearch {
  sources: ToolWebSource[]
  summary?: string
}

function toToolWebSource(raw: RawWebSearchSource): ToolWebSource {
  const title = raw.title?.trim() || raw.site_name?.trim() || raw.url?.trim() || ''
  return {
    title,
    url: raw.url?.trim() || undefined,
    domain: raw.site_name?.trim() || undefined,
    snippet: (raw.content ?? raw.snippet)?.trim() || undefined,
    favicon: raw.favicon?.trim() || undefined,
  }
}

const HOSTED_LINKS_RE = /^Links:\s*(\[[^\n]*\])\s*$/m
const HOSTED_HEADER_RE = /^Web search results for query:[^\n]*\n*/

// null means the result is not valid tool output (i.e. a raw error string).
function parseWebSearchResult(result: string): ParsedWebSearch | null {
  try {
    const data = JSON.parse(result)
    if (data && Array.isArray(data.sources)) {
      return { sources: (data.sources as RawWebSearchSource[]).map(toToolWebSource) }
    }
  } catch {
    /* not JSON */
  }
  // Hosted Claude Code `WebSearch` returns prose carrying a `Links: [...]` JSON array line.
  const linksMatch = HOSTED_LINKS_RE.exec(result)
  if (linksMatch) {
    try {
      const parsed = JSON.parse(linksMatch[1])
      if (Array.isArray(parsed)) {
        const sources = (parsed as RawWebSearchSource[]).map(toToolWebSource)
        const summary = result.replace(HOSTED_LINKS_RE, '').replace(HOSTED_HEADER_RE, '').trim()
        return { sources, summary: summary || undefined }
      }
    } catch {
      /* malformed Links array */
    }
  }
  return null
}

function providerWebToolTitle(t: ReturnType<typeof useTranslation>['t'], toolName: string) {
  if (toolName === 'google_search') return t('chat.tool.name.google_search')
  if (toolName === 'url_context') return t('chat.tool.name.url_context')
  return t('chat.tool.name.web_search')
}

function WebSearchBlock({ data }: { data: ToolCallDisplay }) {
  const { t } = useTranslation()

  const { query, domain } = useMemo(() => {
    try {
      const args = JSON.parse(data.arguments)
      const domain = typeof args?.domain === 'string' && args.domain.trim() ? args.domain.trim() : ''
      if (typeof args?.query === 'string') return { query: args.query, domain }
      if (Array.isArray(args?.queries)) {
        return { query: args.queries.filter((value: unknown) => typeof value === 'string').join(', '), domain }
      }
      if (Array.isArray(args?.urls)) {
        return { query: args.urls.filter((value: unknown) => typeof value === 'string').join(', '), domain }
      }
      return { query: '', domain }
    } catch {
      return { query: '', domain: '' }
    }
  }, [data.arguments])

  const parsed = useMemo(() => (data.result ? parseWebSearchResult(data.result) : null), [data.result])
  const sources = parsed?.sources ?? null
  const summary = parsed?.summary
  // Some ACP servers (e.g. `agy acp`) replay completed `search_web` calls without
  // embedding result links/text; treat an empty completed result as completed rather than failed.
  const emptyReplay = data.status === 'completed' && (!data.result || data.result.trim() === '')
  const openSource = useCallback((url: string) => {
    void openExternalUrl(url)
  }, [])
  const presentation = useContext(ChatToolPresentationContext)
  const settled =
    data.status === 'completed' || data.status === 'denied' || data.status === 'error' || data.status === 'orphaned'
  const expansion = usePanelExpansion(
    data.call_id,
    !settled || data.answer_error !== undefined,
    data.status === 'pending' || data.answer_error !== undefined,
  )

  // One key whatever the state, so the row of keys under a bubble does not
  // change shape as a search goes from asked to running to answered. The card
  // below draws each state as its own thing, which was right for a card in a
  // column and wrong for a key in a row.
  if (presentation === 'bubble') {
    const failed = data.status === 'error' || (data.status === 'completed' && !emptyReplay && sources === null)
    const state: ChatToolState = failed ? 'output-error' : mapChatToolState(data.status)
    return (
      <ChatTool state={state} {...expansion}>
        <ChatToolTrigger
          endContent={
            sources && sources.length > 0 ? (
              <span data-slot="web-search-count" className="m-tool-call-block__tabular">
                {t('chat.tool.webSearch.sources', { count: sources.length })}
              </span>
            ) : domain ? (
              <span data-slot="web-search-domain" className="m-tool-call-block__trigger-meta">
                {domain}
              </span>
            ) : null
          }
        >
          <ChatToolStatusIcon />
          <span data-slot="web-search-title" className="m-tool-call-block__trigger-title">
            {providerWebToolTitle(t, data.tool_name)}
          </span>
          {query && (
            <span data-slot="tool-arg" className="m-tool-call-block__search-query">
              {query}
            </span>
          )}
        </ChatToolTrigger>
        <ChatToolContent>
          {() => (
            <>
              {data.status === 'pending' && data.approval_id && (
                <ChatToolPanelFooter>
                  <PendingApproval key={data.approval_id} approvalId={data.approval_id} retry={data.retry} />
                </ChatToolPanelFooter>
              )}
              {data.status === 'orphaned' && (
                <div data-slot="web-search-outcome" className="m-tool-call-block__bubble-section">
                  <OrphanedNotice reason={data.answer_error} />
                </div>
              )}
              {!settled && data.status !== 'pending' && (
                <div
                  data-slot="web-search-searching"
                  className="m-tool-call-block__inline-status m-tool-call-block__bubble-section"
                >
                  <span aria-hidden>
                    <Spinner size="sm" />
                  </span>
                  <span data-slot="web-search-searching-text">{t('chat.tool.webSearch.searching')}</span>
                </div>
              )}
              {data.status === 'denied' && (
                <div data-slot="web-search-outcome" className="m-tool-call-block__bubble-section">
                  <CardOutcome status="denied" detail={data.result} />
                </div>
              )}
              {failed && (
                <>
                  <div
                    data-slot="web-search-failed"
                    data-tone="danger"
                    className="m-tool-call-block__inline-status m-tool-call-block__bubble-section"
                  >
                    <Globe data-tone="danger" className="m-tool-call-block__icon-sm" />
                    <span data-slot="web-search-failed-text">{t('chat.tool.webSearch.failed')}</span>
                  </div>
                  {data.result && <ToolErrorResult result={data.result} />}
                </>
              )}
              {emptyReplay && (
                <div
                  data-slot="web-search-completed"
                  className="m-tool-call-block__inline-status m-tool-call-block__bubble-section"
                >
                  <Globe className="m-tool-call-block__icon-sm" />
                  <span data-slot="web-search-completed-text">{domain ? `${query} (${domain})` : query}</span>
                </div>
              )}
              {sources && sources.length === 0 && (
                <div
                  data-slot="web-search-empty"
                  className="m-tool-call-block__inline-status m-tool-call-block__bubble-section"
                >
                  <Globe className="m-tool-call-block__icon-sm" />
                  <span data-slot="web-search-empty-text">{t('chat.tool.webSearch.noResults')}</span>
                </div>
              )}
              {sources && sources.length > 0 && (
                <div data-slot="web-search-sources">
                  <ToolWebSources sources={sources} onOpen={openSource} externalHref="#meridian-external" />
                </div>
              )}
              {summary && (
                <div data-slot="web-search-summary" className="m-tool-call-block__markdown-result">
                  <CollapsibleMarkdown content={summary} blockId={`${data.call_id}:summary`} />
                </div>
              )}
            </>
          )}
        </ChatToolContent>
      </ChatTool>
    )
  }

  if (data.status === 'pending') {
    return (
      <ChatTool state="requires-action" defaultExpanded className="m-tool-call-block__card-disclosure">
        <ChatToolTrigger>
          <ChatToolStatusIcon />
          <span data-slot="web-search-title" className="m-tool-call-block__trigger-title">
            {providerWebToolTitle(t, data.tool_name)}
          </span>
          {query && (
            <span
              data-slot="web-search-query"
              onPointerEnter={titleIfTruncated}
              className="m-tool-call-block__search-query"
            >
              {query}
            </span>
          )}
        </ChatToolTrigger>
        <ChatToolContent>
          {data.approval_id && (
            <PendingApproval
              // A new approval id is a new question, and the answer to the last
              // one must not still be on screen. Without this the card keeps the
              // "sent" it was left in — which is the spinner — so a sandbox
              // escalation arrives behind a card that looks like it is already
              // working, and the buttons only appear if the conversation is
              // reopened and the component is rebuilt from scratch.
              key={data.approval_id}
              approvalId={data.approval_id}
              retry={data.retry}
            />
          )}
        </ChatToolContent>
      </ChatTool>
    )
  }

  // Ahead of the loading state below, which would otherwise claim a dead call
  // is still searching.
  if (data.status === 'orphaned') {
    return (
      <ChatTool state="output-interrupted" defaultExpanded={false} className="m-tool-call-block__card-disclosure">
        <ChatToolTrigger>
          <ChatToolStatusIcon />
          <span data-slot="web-search-title" className="m-tool-call-block__trigger-title">
            {providerWebToolTitle(t, data.tool_name)}
          </span>
          {query && (
            <span
              data-slot="web-search-query"
              onPointerEnter={titleIfTruncated}
              className="m-tool-call-block__search-query"
            >
              {query}
            </span>
          )}
        </ChatToolTrigger>
        <ChatToolContent>
          <OrphanedNotice reason={data.answer_error} />
        </ChatToolContent>
      </ChatTool>
    )
  }

  if (data.status !== 'completed' && data.status !== 'denied' && data.status !== 'error') {
    return (
      <div data-slot="web-search-searching" className="m-tool-call-block__card-status-row">
        <span aria-hidden>
          <Spinner size="sm" />
        </span>
        <span data-slot="web-search-searching-text">{t('chat.tool.webSearch.searching')}</span>
        {query && (
          <span
            data-slot="web-search-query"
            onPointerEnter={titleIfTruncated}
            className="m-tool-call-block__card-query"
          >
            {query}
          </span>
        )}
      </div>
    )
  }

  if (data.status === 'denied') {
    return (
      <div data-slot="web-search-denied" className="m-tool-call-block__card-status-row">
        <Globe className="m-tool-call-block__icon-sm" />
        <X data-tone="danger" className="m-tool-call-block__icon-sm" />
      </div>
    )
  }

  if (emptyReplay) {
    return (
      <div data-slot="web-search-completed" className="m-tool-call-block__card-status-row">
        <Globe className="m-tool-call-block__icon-sm" />
        <span data-slot="web-search-title">{providerWebToolTitle(t, data.tool_name)}</span>
        {query && (
          <span
            data-slot="web-search-query"
            onPointerEnter={titleIfTruncated}
            className="m-tool-call-block__card-query"
          >
            {domain ? `${query} (${domain})` : query}
          </span>
        )}
      </div>
    )
  }

  if (data.status === 'error' || sources === null) {
    return (
      <div data-slot="web-search-failed" className="m-tool-call-block__card-status-block">
        <div data-slot="web-search-failed-line" className="m-tool-call-block__card-status-line">
          <Globe data-tone="danger" className="m-tool-call-block__icon-sm" />
          <span data-slot="web-search-failed-text" className="m-tool-call-block__card-failed-text">
            {t('chat.tool.webSearch.failed')}
          </span>
        </div>
        {data.result && <ToolErrorResult result={data.result} />}
      </div>
    )
  }

  if (sources.length === 0) {
    return (
      <div data-slot="web-search-empty" className="m-tool-call-block__card-status-row">
        <Globe className="m-tool-call-block__icon-sm" />
        <span data-slot="web-search-empty-text">{t('chat.tool.webSearch.noResults')}</span>
        {query && (
          <span
            data-slot="web-search-query"
            onPointerEnter={titleIfTruncated}
            className="m-tool-call-block__card-query"
          >
            {query}
          </span>
        )}
      </div>
    )
  }

  return (
    <Disclosure data-slot="chat-sources" defaultExpanded={false} className="m-tool-call-block__sources-card">
      <AriaButton slot="trigger" data-slot="chat-sources-trigger" className="m-tool-call-block__sources-trigger">
        {t('chat.tool.webSearch.sources', { count: sources.length })}
      </AriaButton>
      <DisclosurePanel data-slot="chat-sources-content" className="m-tool-call-block__sources-content">
        <div data-slot="chat-sources-list" className="m-tool-call-block__sources-list">
          <ToolWebSources sources={sources} onOpen={openSource} externalHref="#meridian-external" />
          {summary && (
            <div data-slot="web-search-summary" className="m-tool-call-block__markdown-result">
              <CollapsibleMarkdown content={summary} blockId={`${data.call_id}:summary`} />
            </div>
          )}
        </div>
      </DisclosurePanel>
    </Disclosure>
  )
}

/**
 * A finished plan awaiting the user's verdict. Approving it ends plan mode and
 * the same reply carries straight on into implementing, so the buttons say what
 * happens next rather than a bare allow/deny.
 */
/**
 * The model asking to stop building and plan instead. Deliberately plainer than
 * the plan card: there is no artifact to read yet, just a reason and a decision.
 */
function EnterPlanBlock({ data, reason }: { data: ToolCallDisplay; reason: string }) {
  const { t } = useTranslation()
  const [sent, setSent] = useState(false)
  const markOrphaned = useConversationStore((s) => s.markApprovalOrphaned)
  const retireAnswered = useConversationStore((s) => s.retireAnsweredApproval)
  const declined = data.status === 'denied'
  const approvalId = data.approval_id

  const decide = useCallback(
    (send: () => Promise<void>) => {
      setSent(true)
      send().then(
        () => {
          if (approvalId) retireAnswered(approvalId)
        },
        (err: unknown) => {
          // eslint-disable-next-line meridian-ui/no-default-on-load-failure -- rolls back an optimistic "sent" flag, not loaded data
          setSent(false)
          if (approvalId) markOrphaned(approvalId, errorMessage(err))
        },
      )
    },
    [approvalId, markOrphaned, retireAnswered],
  )

  const presentation = useContext(ChatToolPresentationContext)
  const expansion = usePanelExpansion(
    data.call_id,
    data.answer_error !== undefined,
    data.status === 'pending' || data.answer_error !== undefined,
  )
  const inCard = presentation === 'card'
  const section = inCard ? 'm-tool-call-block__card-section' : 'm-tool-call-block__bubble-section'
  const divider = inCard ? 'm-tool-call-block__card-divider' : undefined

  const body = (
    <>
      <div data-slot="enter-plan-reason" className={joinClasses('m-tool-call-block__enter-plan-reason', section)}>
        {reason}
      </div>

      {data.status === 'pending' && approvalId && !sent && (
        <div data-slot="enter-plan-actions" className={joinClasses(divider, section)}>
          <ChatToolApproval>
            <Button
              icon={<X />}
              variant="secondary"
              onPress={() =>
                decide(() =>
                  api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'deny', reason: null } }),
                )
              }
            >
              {t('chat.plan.keepBuilding')}
            </Button>
            <Button
              icon={<Compass />}
              onPress={() =>
                decide(() => api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'approve' } }))
              }
            >
              {t('chat.plan.startPlanning')}
            </Button>
          </ChatToolApproval>
        </div>
      )}

      {data.status === 'pending' && sent && (
        <div
          data-slot="enter-plan-waiting"
          className={joinClasses('m-tool-call-block__waiting-inline', divider, section)}
        >
          <span aria-hidden>
            <Spinner size="sm" />
          </span>
          <span data-slot="enter-plan-waiting-text">{t('chat.tool.running')}</span>
        </div>
      )}

      {data.status !== 'pending' && data.status !== 'completed' && (
        <div data-slot="enter-plan-outcome" className={joinClasses(divider, section)}>
          <CardOutcome status={data.status} detail={data.result} reason={data.answer_error} />
        </div>
      )}
    </>
  )

  if (presentation === 'bubble') {
    return (
      <ChatTool state={mapChatToolState(data.status)} {...expansion}>
        <ChatToolTrigger>
          <ChatToolStatusIcon />
          <span data-slot="enter-plan-title" className="m-tool-call-block__trigger-title">
            {t('chat.plan.enterTitle')}
          </span>
        </ChatToolTrigger>
        <ChatToolContent>{body}</ChatToolContent>
      </ChatTool>
    )
  }

  return (
    <div data-slot="enter-plan" data-status={data.status} className="m-tool-call-block__card">
      <div data-slot="enter-plan-header" className="m-tool-call-block__card-header">
        <Compass aria-hidden className="m-tool-call-block__icon-sm" />
        <span data-slot="enter-plan-title" className="m-tool-call-block__card-title">
          {t('chat.plan.enterTitle')}
        </span>
        {data.status === 'completed' && <Check className="m-tool-call-block__card-check" />}
        {declined && <X className="m-tool-call-block__card-dismissed-icon" />}
      </div>
      {body}
    </div>
  )
}

function ExitPlanBlock({ data, plan }: { data: ToolCallDisplay; plan: string }) {
  const { t } = useTranslation()
  // One state instead of two booleans: `sent` and `feedback` are mutually
  // exclusive, and a pair of flags allows a fourth combination that means
  // nothing.
  const [ui, setUi] = useState<'idle' | 'feedback' | 'sent'>('idle')
  const [feedback, setFeedback] = useState('')
  const markOrphaned = useConversationStore((s) => s.markApprovalOrphaned)
  const retireAnswered = useConversationStore((s) => s.retireAnsweredApproval)
  const wasRejected = data.status === 'denied'
  const approvalId = data.approval_id

  // The waiter on the Rust side is gone once the turn is cancelled, so these
  // calls really can reject. Falling back to the buttons beats spinning forever
  // on a decision nobody is waiting for — and the card is retired outright,
  // since the answer has nowhere left to go.
  const decide = useCallback(
    (send: () => Promise<void>) => {
      setUi('sent')
      send().then(
        () => {
          if (approvalId) retireAnswered(approvalId)
        },
        (err: unknown) => {
          setUi('idle')
          if (approvalId) markOrphaned(approvalId, errorMessage(err))
        },
      )
    },
    [approvalId, markOrphaned, retireAnswered],
  )

  const sendBack = useCallback(() => {
    if (approvalId)
      decide(() =>
        api.approvals.submitDecision({
          approval_id: approvalId,
          decision: { kind: 'deny', reason: feedback.trim() || null },
        }),
      )
  }, [decide, approvalId, feedback])

  const presentation = useContext(ChatToolPresentationContext)
  const expansion = usePanelExpansion(
    data.call_id,
    data.answer_error !== undefined,
    data.status === 'pending' || data.answer_error !== undefined,
  )
  const inCard = presentation === 'card'
  const section = inCard ? 'm-tool-call-block__card-section' : 'm-tool-call-block__bubble-section'
  const divider = inCard ? 'm-tool-call-block__card-divider' : undefined

  const body = (
    <>
      <div data-slot="exit-plan-body" className={joinClasses('m-tool-call-block__exit-plan-body', section)}>
        <MarkdownContent content={plan} />
      </div>

      {data.status === 'pending' &&
        approvalId &&
        ui !== 'sent' &&
        (ui === 'feedback' ? (
          <div data-slot="exit-plan-actions" className={joinClasses(divider, section)}>
            <div data-slot="exit-plan-feedback" className="m-tool-call-block__feedback-box">
              <TextField
                name="plan-feedback"
                autoComplete="off"
                aria-label={t('chat.plan.feedbackLabel')}
                value={feedback}
                onChange={(e) => setFeedback(e)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') sendBack()
                }}
                placeholder={t('chat.plan.feedbackPlaceholder')}
                autoFocus
              />
              <ChatToolApproval className="m-tool-call-block__approval-compact">
                <Button variant="secondary" onPress={() => setUi('idle')}>
                  {t('chat.tool.cancel')}
                </Button>
                <Button icon={<ArrowUTurnLeft />} variant="secondary" onPress={sendBack}>
                  {t('chat.plan.sendBack')}
                </Button>
              </ChatToolApproval>
            </div>
          </div>
        ) : inCard ? (
          <div data-slot="exit-plan-actions" className={joinClasses(divider, section)}>
            <ChatToolApproval>
              <Button icon={<ArrowUTurnLeft />} variant="secondary" onPress={() => setUi('feedback')}>
                {t('chat.plan.revise')}
              </Button>
              <Button
                icon={<Check />}
                onPress={() =>
                  decide(() => api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'approve' } }))
                }
              >
                {t('chat.plan.approve')}
              </Button>
            </ChatToolApproval>
          </div>
        ) : (
          <ChatToolApproval>
            <Button icon={<ArrowUTurnLeft />} variant="secondary" onPress={() => setUi('feedback')}>
              {t('chat.plan.revise')}
            </Button>
            <Button
              icon={<Check />}
              onPress={() =>
                decide(() => api.approvals.submitDecision({ approval_id: approvalId, decision: { kind: 'approve' } }))
              }
            >
              {t('chat.plan.approve')}
            </Button>
          </ChatToolApproval>
        ))}

      {data.status === 'pending' && ui === 'sent' && (
        <div
          data-slot="exit-plan-waiting"
          className={joinClasses('m-tool-call-block__waiting-inline', divider, section)}
        >
          <span aria-hidden>
            <Spinner size="sm" />
          </span>
          <span data-slot="exit-plan-waiting-text">{t('chat.tool.running')}</span>
        </div>
      )}

      {data.status !== 'pending' && data.status !== 'completed' && (
        <div data-slot="exit-plan-outcome" className={joinClasses(divider, section)}>
          <CardOutcome status={data.status} detail={data.result} reason={data.answer_error} />
        </div>
      )}
    </>
  )

  if (presentation === 'bubble') {
    return (
      <ChatTool state={mapChatToolState(data.status)} {...expansion}>
        <ChatToolTrigger>
          <ChatToolStatusIcon />
          <span data-slot="exit-plan-title" className="m-tool-call-block__trigger-title">
            {t('chat.plan.title')}
          </span>
        </ChatToolTrigger>
        <ChatToolContent>{body}</ChatToolContent>
      </ChatTool>
    )
  }

  return (
    <div data-slot="exit-plan" data-status={data.status} className="m-tool-call-block__card">
      <div data-slot="exit-plan-header" className="m-tool-call-block__card-header">
        <List aria-hidden className="m-tool-call-block__icon-sm" />
        <span data-slot="exit-plan-title" className="m-tool-call-block__card-title">
          {t('chat.plan.title')}
        </span>
        {data.status === 'completed' && <Check className="m-tool-call-block__card-check" />}
        {wasRejected && <X className="m-tool-call-block__card-dismissed-icon" />}
      </div>
      {body}
    </div>
  )
}

function hostedTodos(value: unknown, t: TFunction): unknown {
  if (!Array.isArray(value)) return value
  return value.map((item) => {
    if (typeof item !== 'object' || item === null) return item
    const record = item as Record<string, unknown>
    // Claude Code `TodoWrite`: `{ content, activeForm, status }`
    if ('activeForm' in record) {
      return { ...record, active_form: record.activeForm }
    }
    // Antigravity `update_steps`: `{ title, status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed' }`
    if (typeof record.title === 'string' && typeof record.status === 'string') {
      const rawStatus = record.status
      const status =
        rawStatus === 'done' || rawStatus === 'completed' || rawStatus === 'skipped'
          ? 'completed'
          : rawStatus === 'in_progress'
            ? 'in_progress'
            : 'pending'
      const suffix =
        rawStatus === 'skipped'
          ? ` (${t('chat.todo.stepSkipped')})`
          : rawStatus === 'failed'
            ? ` (${t('chat.todo.stepFailed')})`
            : ''
      const content = `${record.title}${suffix}`
      return { content, active_form: content, status }
    }
    return item
  })
}

function TodoListBlock({ data, title, todos }: { data: ToolCallDisplay; title: string; todos: TodoDraft[] }) {
  const { t } = useTranslation()
  const { done, total } = todoProgress(todos)
  const expansion = usePanelExpansion(data.call_id, done < total, false)

  return (
    <ChatTool state={mapChatToolState(data.status)} {...expansion}>
      <ChatToolTrigger
        endContent={
          <span data-slot="todo-progress" className="m-tool-call-block__todo-progress">
            {t('chat.todo.progress', { done, total })}
          </span>
        }
      >
        <ListCheck aria-hidden className="m-tool-call-block__icon-sm" />
        <span data-slot="todo-title" onPointerEnter={titleIfTruncated} className="m-tool-call-block__todo-title">
          {title}
        </span>
      </ChatToolTrigger>
      <ChatToolContent>
        {() => (
          <>
            <ChatToolPanelBody>
              <TodoItemList todos={todos} className="m-tool-call-block__todo-list" />
            </ChatToolPanelBody>
            {data.status === 'error' && data.result && (
              <ChatToolPanelFooter>
                <ChatToolError>{data.result}</ChatToolError>
              </ChatToolPanelFooter>
            )}
          </>
        )}
      </ChatToolContent>
    </ChatTool>
  )
}

/**
 * What to call a tool in front of a person.
 *
 * `t()` hands back the key it was given when nothing is written for it, which is
 * how a tool with no translation — anything from MCP or the custom registry — is
 * told apart and shown under its bare id.
 */
/** Splits a third-party `mcp__<server>__<action>` tool id into readable parts; bridged Meridian tools return null. */
function parseMcpToolName(toolName: string): { server: string; action: string } | null {
  const canonical = canonicalToolName(toolName)
  if (!canonical.startsWith('mcp__')) return null
  const rest = canonical.slice('mcp__'.length)
  const sep = rest.indexOf('__')
  if (sep <= 0 || sep + 2 >= rest.length) return null
  return { server: rest.slice(0, sep), action: rest.slice(sep + 2) }
}

/** Concise trailing count for collapsed/expanded search and file listing tools. */
function toolResultSummary(t: TFunction, toolName: string, body: string): string | null {
  switch (rendererFor(toolName).result) {
    case 'search': {
      const { body: clean } = splitListingFootnote(body)
      if (clean.trim() === NO_SEARCH_MATCHES) return t('chat.tool.panel.noMatches')
      const matches = parseSearchMatches(clean)
      return matches ? t('chat.tool.summary.matches', { count: matches.length }) : null
    }
    case 'glob': {
      const { paths, empty } = parseGlobResult(splitListingFootnote(body).body)
      return empty ? t('chat.tool.panel.noGlobMatches') : t('chat.tool.summary.files', { count: paths.length })
    }
    case 'directory': {
      const entries = parseDirectoryListing(body)
      if (entries === null) return null
      return entries.length === 0
        ? t('chat.tool.panel.emptyDirectory')
        : t('chat.tool.summary.items', { count: entries.length })
    }
    default:
      return null
  }
}

export function toolLabel(t: TFunction, toolName: string): string {
  const key = `chat.tool.name.${canonicalToolName(toolName)}`
  const name = t(key)
  return name === key ? toolName : name
}

/**
 * A one-line summary a person wrote, when the call carries one.
 *
 * Every tool whose arguments are opaque takes a `description` — a shell command
 * is the case that forces it, since `cd … && git log --reverse --diff-filter=A
 * --format=…` says what will run and nothing about why. Claude Code's `Bash` and
 * `Task` carry one; ours follow.
 *
 * **It is drawn beside the identifying argument, never instead of it.** Letting
 * it win the one summary line read well and quietly took the path off a
 * `write_file` card — and `toolFileDiffs` means the body then renders a diff
 * rather than the raw arguments, with the file's own name in the header and the
 * directory only in a `title`, which a touch screen cannot reach. Approving a
 * write is exactly when the directory matters most. See `ChatToolTrigger`'s
 * `subtitle` for where this goes instead.
 */
export function toolDescription(args: Record<string, unknown>): string | null {
  for (const key of ['description', 'Description', 'toolSummary', 'toolAction']) {
    const value = args[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') return trimmed
    }
  }
  return null
}

/**
 * The identifying argument, for the tools that have one: a path, a command, a
 * pattern. `null` for everything else, including anything from MCP or the custom
 * registry — a summary guessed off an unknown schema is worse than none.
 *
 * The capitalised names are Claude Code's, reaching us through
 * `_meta.claudeCode.toolName` on a hosted session. Without them a hosted
 * transcript is a column of cards saying `Read` and nothing else.
 */
/** What kind of thing the identifying argument is, which decides how it is
 *  drawn: a path keeps its file name, a command keeps its first line. */
export interface IdentifyingArg {
  kind: 'path' | 'command' | 'text'
  value: string
  /** The argument it was read from, so the panel can list the others. `null`
   *  when it was derived rather than read — a patch's file name. */
  key: string | null
}

/**
 * The identifying argument, for the tools that have one: a path, a command, a
 * pattern. The capitalised names are Claude Code's, reaching us through
 * `_meta.claudeCode.toolName` on a hosted session.
 *
 * `null` for everything else, including anything from MCP or the custom
 * registry — a summary guessed off an unknown schema is worse than none on a
 * key or a notification, where it would stand for the whole call. The panel's title
 * line is the one place a guess is cheap, and `panelTitleArg` makes it there.
 */
export function identifyingArg(toolName: string, args: Record<string, unknown>): IdentifyingArg | null {
  const ident = toolUi(toolName)?.ident
  if (ident === undefined) return null
  if (ident === 'patch') {
    const patch = typeof args.patch === 'string' ? args.patch : ''
    const m = patch.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/m) ?? patch.match(/^\+\+\+ (?:b\/)?(.+)$/m)
    return m ? { kind: 'path', value: m[1].trim(), key: null } : null
  }
  for (const key of ident.keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return { kind: ident.kind, value, key }
  }
  return null
}

/**
 * What the panel's title line says. The identifying argument where there is
 * one; otherwise the first string argument the model wrote — a skill's name,
 * a memory's key — which is a guess, and a cheap one here: the rest of the
 * arguments are listed right under it, so a wrong pick costs a wrong emphasis
 * and never a hidden value.
 */
function panelTitleArg(toolName: string, args: Record<string, unknown>): IdentifyingArg | null {
  const known = identifyingArg(toolName, args)
  if (known !== null) return known
  // Short ones only: a patch or a prompt is a body, not a name.
  const first = Object.entries(args).find(
    ([key, value]) =>
      key !== 'description' &&
      key !== 'Description' &&
      key !== 'toolSummary' &&
      key !== 'toolAction' &&
      typeof value === 'string' &&
      value.trim() !== '' &&
      !isLongArg(value),
  )
  return first ? { kind: 'text', value: first[1] as string, key: first[0] } : null
}

/** A command's first line, with a count of the lines it is standing in for. */
function commandHeadline(command: string): { head: string; more: number } {
  const lines = command.split('\n').filter((line) => line.trim() !== '')
  return { head: lines[0] ?? command, more: Math.max(0, lines.length - 1) }
}

/**
 * The one line that says *which* call this is: a path, a command, a pattern.
 *
 * Deliberately not the description, which answers a different question and gets
 * its own line — see [`toolDescription`] for what happened when it did not.
 *
 * Exported because the approval queue draws the same question outside the
 * transcript, and two answers to "what is this call" would disagree in exactly
 * the place it matters — an `apply_patch` whose file the card names and the
 * queue does not is a decision made on less than the card offered.
 *
 * **`compact` is for an ordinary key and nothing else.** A key is half a row
 * and shows one line, so a path keeps its file name and gives up its directory
 * from the end, and a command keeps its first line with a count of the rest.
 * A key waiting on a decision and the approval notification show the whole value:
 * what is being approved cannot be something the reader did not see. Neither
 * clamps here — how many lines the whole value may take is the container's
 * call, and it says so with a descendant selector on `tool-arg`.
 */
export function ToolArgsSummary({
  toolName,
  args,
  compact = false,
  className,
}: {
  toolName: string
  args: Record<string, unknown>
  compact?: boolean
  className?: string
}) {
  const arg = identifyingArg(toolName, args)
  if (arg === null) return null
  if (arg.kind === 'path') {
    return (
      <span data-slot="tool-arg" data-layout="flex" className={joinClasses('m-tool-call-block__arg', className)}>
        <PathLabel path={arg.value} wrap={!compact} />
      </span>
    )
  }
  if (arg.kind === 'command' && compact) {
    const { head, more } = commandHeadline(arg.value)
    return (
      <span data-slot="tool-arg" data-layout="command" className={joinClasses('m-tool-call-block__arg', className)}>
        <span className="m-tool-call-block__arg-command">
          <span data-slot="tool-arg-head" className="m-tool-call-block__arg-head">
            {head}
          </span>
          {more > 0 && (
            <span aria-hidden data-slot="tool-arg-more" className="m-tool-call-block__arg-more">
              ⏎ +{more}
            </span>
          )}
        </span>
      </span>
    )
  }
  return (
    <span
      data-slot="tool-arg"
      data-layout={compact ? 'compact' : 'wrap'}
      className={joinClasses('m-tool-call-block__arg', className)}
    >
      {arg.value}
    </span>
  )
}

function mapChatToolState(status: ToolCallDisplay['status']): ChatToolState {
  switch (status) {
    case 'pending':
      return 'requires-action'
    case 'approved':
    case 'running':
      return 'input-available'
    case 'queued':
      return 'queued'
    // Not `requires-action`: nothing here can act on it. It is a wait like any
    // other wait, and the card says who it is waiting on.
    case 'awaiting_parent':
      return 'input-available'
    case 'completed':
      return 'output-available'
    case 'denied':
      return 'output-denied'
    case 'orphaned':
      return 'output-interrupted'
    case 'error':
      return 'output-error'
  }
}

/** A chord drawn beside a decision, the way a menu item shows its shortcut:
 *  quiet text in the button's own ink, not a `Kbd`, whose key caps are for
 *  prose. Hidden from assistive technology: `aria-keyshortcuts` on the button
 *  says the same thing in a form a screen reader knows how to announce. */
function HotkeyHint({ combo }: { combo: string }) {
  return (
    <span aria-hidden className="m-tool-call-block__hotkey">
      {formatHotkey(combo)}
    </span>
  )
}

/** The turn that asked this is gone, so there is no longer anything to answer.
 *  Shown in place of the buttons, which would have nothing to address.
 *
 *  With a `reason` it was the answer that failed, and the backend's words for
 *  why are the whole point — the line alone said "nothing is waiting" about a
 *  refusal that may have been anything. */
function OrphanedNotice({ reason }: { reason?: string }) {
  const { t } = useTranslation()
  if (reason) {
    return <ErrorAlert data-slot="orphaned-notice" title={t('chat.tool.answerFailed')} message={reason} />
  }
  return (
    <div data-slot="orphaned-notice" className="m-tool-call-block__notice-line">
      <TriangleAlert data-tone="warning" className="m-tool-call-block__icon-sm" />
      <span data-slot="orphaned-notice-text">{t('chat.tool.orphaned')}</span>
    </div>
  )
}

/**
 * Who decided this call, when it was not the person reading the transcript.
 *
 * Drawn for every automatic verdict rather than only for refusals. A denial has
 * to be attributable — without this the model's "Tool call denied" reads as it
 * changing its mind, which is the one reading that leads nowhere — but an
 * approval matters too: it is the only place the user can see what is being
 * waved through on their behalf, and the only way they can tell the mode is
 * working before it refuses something.
 *
 * `unreadable` is neither. The review ran, cost money and answered nothing, and
 * the decision fell back to the card below this one. Saying so is what keeps a
 * misconfigured reviewer from looking like no reviewer at all.
 */
function AutoReviewNotice({ verdict }: { verdict: AutoReviewVerdictInfoResponse }) {
  const { t } = useTranslation()
  const denied = verdict.outcome === 'deny'
  const unreadable = verdict.outcome === 'unreadable'
  const label = denied
    ? t('chat.tool.autoReview.denied')
    : unreadable
      ? t('chat.tool.autoReview.unreadable')
      : t('chat.tool.autoReview.allowed')

  return (
    <div data-slot="auto-review" data-outcome={verdict.outcome} className="m-tool-call-block__auto-review">
      <div data-slot="auto-review-header" className="m-tool-call-block__auto-review-header">
        {denied ? (
          <Ban className="m-tool-call-block__auto-review-icon" />
        ) : unreadable ? (
          <TriangleAlert data-tone="warning" className="m-tool-call-block__auto-review-icon" />
        ) : (
          <CircleCheck className="m-tool-call-block__auto-review-icon" />
        )}
        <span data-slot="auto-review-label" className="m-tool-call-block__auto-review-label">
          {label}
        </span>
        {verdict.risk && (
          <span data-slot="auto-review-risk" className="m-tool-call-block__shrink-0">
            {t(`chat.tool.autoReview.risk.${verdict.risk}`)}
          </span>
        )}
        {verdict.authorization && (
          <span data-slot="auto-review-auth" className="m-tool-call-block__shrink-0">
            {t(`chat.tool.autoReview.auth.${verdict.authorization}`)}
          </span>
        )}
        {/* Only worth saying when it went and looked: the cheap pass is the
            default and naming it on every card would be noise. */}
        {verdict.stage === 'investigate' && (
          <span data-slot="auto-review-stage" className="m-tool-call-block__auto-review-stage">
            {t('chat.tool.autoReview.investigated')}
          </span>
        )}
      </div>
      {verdict.rationale?.trim() && (
        <p data-slot="auto-review-rationale" className="m-tool-call-block__auto-review-rationale">
          {verdict.rationale}
        </p>
      )}
    </div>
  )
}

/**
 * How an interactive card ended, whenever that was not "the user answered".
 *
 * The three cards that draw their own body — the question, and the two plan
 * cards — each handled only the states they were written against: waiting, and
 * answered. Everything else fell through to a header with nothing under it, or
 * worse, to a refusal printed in the same place an answer would go.
 *
 * They meet those states routinely now. `tool_outcome` records how a call went,
 * so `denied` and `error` survive a reload instead of quietly becoming
 * `completed`, and an unanswered call on a turn that is still running reads as
 * `running` rather than being written off as abandoned.
 *
 * Returns null for the two the cards do draw themselves, and for nothing else.
 * The `never` binding at the end is what makes that true rather than merely
 * intended: a status added to the union and not handled here fails to compile,
 * where without it the switch would simply fall off the end and React would
 * render an empty card that nobody notices.
 *
 * `detail` is what the tool actually said — a refusal's reason, an error's
 * message. Shown under the general line rather than in place of it, because
 * "this failed" and "here is what it said" answer different questions and the
 * second is often a stack trace.
 */
function CardOutcome({
  status,
  detail,
  sentence,
  reason,
}: {
  status: ToolCallDisplay['status']
  detail?: string
  /** Why sending the answer failed, when it did. */
  reason?: string
  /** A finished call's one-line confirmation, in the tool's own words. */
  sentence?: string
}) {
  const { t } = useTranslation()
  const notice = (icon: React.ReactNode, text: string, withDetail = false) => (
    <div data-slot="card-outcome" className="m-tool-call-block__card-outcome">
      <div data-slot="card-outcome-line" className="m-tool-call-block__card-outcome-line">
        {icon}
        <span data-slot="card-outcome-text">{text}</span>
      </div>
      {withDetail && detail?.trim() && (
        <pre data-slot="card-outcome-detail" className="m-tool-call-block__card-outcome-detail">
          {detail}
        </pre>
      )}
    </div>
  )

  switch (status) {
    case 'pending':
      return null
    case 'completed':
      return sentence ? notice(<CircleCheck className="m-tool-call-block__check-icon" />, sentence) : null
    case 'orphaned':
      return <OrphanedNotice reason={reason} />
    case 'denied':
      return notice(<Ban className="m-tool-call-block__icon-sm" />, t('chat.tool.wasDenied'), true)
    case 'error':
      return notice(
        <TriangleAlert data-tone="danger" className="m-tool-call-block__icon-sm" />,
        t('chat.tool.wasError'),
        true,
      )
    // `approved` alongside `running` because it means the same thing to a card:
    // decided, not yet finished. Neither has a result to show yet.
    case 'approved':
    case 'running':
      return notice(
        <span aria-hidden>
          <Spinner size="sm" />
        </span>,
        t('chat.tool.running'),
      )
    // Still, because it is still. The spinner above is what claims work is
    // happening, and for this one nothing is.
    case 'queued':
      return notice(<Clock className="m-tool-call-block__icon-sm" />, t('chat.tool.queued'))
    // Waiting on a person, but not on whoever is reading this. The question was
    // put on the card that spawned the run, and saying so is the point — a card
    // that simply sat there would read as hung.
    case 'awaiting_parent':
      return notice(<Clock className="m-tool-call-block__icon-sm" />, t('chat.tool.awaitingParent'))
    default: {
      const unhandled: never = status
      throw new Error(`unhandled tool call status: ${String(unhandled)}`)
    }
  }
}

export function ToolCallBlock({
  data: raw,
  queued,
  className,
}: {
  data: ToolCallDisplay
  queued?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  // Two corrections, both made once here where every card is dispatched from,
  // so no individual card has to remember either.
  //
  // A call cannot be pending without an id to answer it with, or it draws a
  // button that addresses nothing. And a call whose predecessor has not finished
  // is not running, whatever the transcript says — that one is decided by
  // position, which only the caller can see.
  const data: ToolCallDisplay = useMemo(() => {
    if (raw.status === 'pending' && !raw.approval_id && !raw.plan_review_id) return { ...raw, status: 'orphaned' }
    if (queued && raw.status === 'running') return { ...raw, status: 'queued' }
    return raw
  }, [raw, queued])
  // Nothing to look at until it starts, so a queued call keeps itself shut.
  const isCompleted =
    data.status === 'completed' ||
    data.status === 'denied' ||
    data.status === 'error' ||
    data.status === 'orphaned' ||
    data.status === 'queued'

  // Mid-stream the JSON is unfinished; what has arrived so far is read as the
  // fields it already has (`parsePartialObject`) rather than shown as source.
  const parsedArgs: Record<string, unknown> = useMemo(() => {
    try {
      const parsed = JSON.parse(data.arguments)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return parsePartialObject(data.arguments) ?? {}
    }
    return {}
  }, [data.arguments])

  // Open while it works or waits, shut once it has an outcome — unless the
  // reader said otherwise. Called before the specialised cards return, because
  // hooks are; the ones that draw their own chrome keep an expansion of their
  // own and ignore this one. An answer that was refused opens it too: the
  // reason is in the footer, and a shut panel is a reason nobody reads.
  const answerFailed = data.answer_error !== undefined
  // A picture the tool made is what the call was for; shut away behind its
  // label, nobody would see it arrive. Open by default, closable as any.
  const media = data.media ?? []
  const expansion = usePanelExpansion(
    data.call_id,
    !isCompleted || answerFailed || media.length > 0,
    data.status === 'pending' || answerFailed,
  )
  const presentation = useContext(ChatToolPresentationContext)

  // What the agent said it changed wins over what the arguments imply: it has
  // the file's pre-overwrite text and each hunk's line, neither of which the
  // arguments carry. Absent — every native call, and a hosted one before it
  // ran — the diff is derived from the arguments as before.
  //
  // While the panel is collapsed, only keep lightweight `+N -M` counts for the
  // trigger instead of retaining full `DiffLine[]` arrays in every closed card.
  const agentDiffs = data.diffs !== undefined && data.diffs.length > 0 ? data.diffs : null
  const fileDiffs = useMemo(
    () =>
      expansion.isExpanded
        ? agentDiffs !== null
          ? agentFileDiffs(agentDiffs)
          : toolFileDiffs(data.tool_name, parsedArgs)
        : null,
    [expansion.isExpanded, agentDiffs, data.tool_name, parsedArgs],
  )
  const diffStats = useMemo(() => {
    const source =
      fileDiffs ?? (agentDiffs !== null ? agentFileDiffs(agentDiffs) : toolFileDiffs(data.tool_name, parsedArgs))
    if (!source || source.length === 0) return null
    let added = 0
    let removed = 0
    for (const diff of source) {
      for (const line of diff.lines) {
        if (line.kind === 'add') added++
        else if (line.kind === 'remove') removed++
      }
    }
    return added > 0 || removed > 0 ? { added, removed } : null
  }, [fileDiffs, agentDiffs, data.tool_name, parsedArgs])

  // Where an edit lands. Asked here, ahead of the early returns, because it is
  // a hook; it asks nothing unless the call is an edit that has not run yet.
  // Not asked when the agent's own diff is here: its hunks carry their line.
  const diffKind = toolUi(data.tool_name)?.diff
  const isEdit = agentDiffs === null && diffKind === 'edit'
  const editLine = useEditLocation(
    data,
    isEdit ? firstString(parsedArgs, 'file_path', 'Path', 'TargetFile') : null,
    isEdit ? firstString(parsedArgs, 'old_string', 'Target', 'TargetContent') : null,
  )

  // Numbers where somebody knows them. A whole-file write starts at one; a
  // unified patch says where each hunk starts; an edit is placed by the probe
  // that read the file for `old_string`. Anything else is drawn unnumbered.
  const numberedDiffs = useMemo(() => {
    if (!fileDiffs) return null
    // The agent's hunks are numbered where the agent said, or not at all.
    if (agentDiffs !== null) return fileDiffs
    return fileDiffs.map((diff) => {
      if (diffKind === 'write') {
        return { ...diff, lines: numberDiffLines(diff.lines, { oldStart: 1, newStart: 1 }) }
      }
      if (diffKind === 'edit') {
        return editLine === null
          ? diff
          : { ...diff, lines: numberDiffLines(diff.lines, { oldStart: editLine, newStart: editLine }) }
      }
      const start = firstHunkStart(diff.lines)
      return start === null ? diff : { ...diff, lines: numberDiffLines(diff.lines, start) }
    })
  }, [fileDiffs, agentDiffs, diffKind, editLine])

  // A hosted agent's questions and plans are the same two cards under different
  // names. Matching the name rather than translating it upstream keeps the
  // transcript honest about which tool actually ran — the card is a rendering
  // decision, and `AskUserQuestion` is what the agent called.
  const block = toolUi(data.tool_name)?.block
  if (block === 'ask') {
    return <AskUserBlock data={data} />
  }

  if (block === 'web-search') {
    return <WebSearchBlock data={data} />
  }

  if (block === 'enter-plan') {
    const reason = typeof parsedArgs.reason === 'string' ? parsedArgs.reason.trim() : ''
    if (reason) {
      return <EnterPlanBlock data={data} reason={reason} />
    }
  }

  if (block === 'exit-plan') {
    if (data.plan_review_id) {
      return <PlanReviewEntryBlock data={data} reviewId={data.plan_review_id} />
    }
    const plan = typeof parsedArgs.plan === 'string' ? parsedArgs.plan.trim() : ''
    if (plan) {
      return <ExitPlanBlock data={data} plan={plan} />
    }
  }

  // A delegation on its own is a group of one; `BubbleKeys` gathers the ones
  // made together into one group before they reach here. Mid-stream the
  // description is not there yet, so the call renders as a plain tool card
  // until the model has finished writing it.
  if (block === 'delegate' && typeof parsedArgs.description === 'string' && parsedArgs.description.trim()) {
    return <SubAgentGroup calls={[data]} />
  }

  // Mid-stream the arguments are partial JSON and this parse fails, so the
  // call renders as a plain tool card until the checklist is complete.
  if (block === 'todos') {
    const todoArgs = parseTodoArgs(parsedArgs)
    if (todoArgs) {
      return <TodoListBlock data={data} title={todoArgs.title} todos={todoArgs.todos} />
    }
  }

  // Hosted checklists: Claude Code's `TodoWrite` (`todos` with `activeForm`)
  // and Antigravity's `update_steps` (`steps` with `title` / `done`).
  if (block === 'hosted-todos') {
    const todoArgs = parseTodoArgs({
      title: toolLabel(t, data.tool_name),
      todos: hostedTodos(parsedArgs.todos ?? parsedArgs.steps, t),
    })
    if (todoArgs) {
      return <TodoListBlock data={data} title={todoArgs.title} todos={todoArgs.todos} />
    }
  }

  const label = toolLabel(t, data.tool_name)
  const mcp = parseMcpToolName(data.tool_name)
  const description = toolDescription(parsedArgs)
  const arg = identifyingArg(data.tool_name, parsedArgs)

  const parsedOk = Object.keys(parsedArgs).length > 0
  const isCommandTool = toolUi(data.tool_name)?.args === 'command'
  const isCommand = arg?.kind === 'command'
  // Commands always show the full highlighted command inside `<CommandCode>`
  // when expanded. Showing the raw command on the trigger as well repeats
  // multi-line shell text above the code block and clutters collapsed rows;
  // show only the human reason when present, and fall back to a compact
  // single-line command headline when no reason was provided.
  const commandUsesReason = isCommandTool && description !== null

  // What came back, with the turn-level truncation taken off the front so the
  // renderers below see what the tool wrote. Errors and denials carry the
  // error/reason in `data.result` and draw it via `CardOutcome`; the body
  // should not repeat it.
  const hasBody = data.result !== undefined && data.status !== 'error' && data.status !== 'denied'
  const output = hasBody ? splitTruncation(data.result!) : null
  const command = isCommand && output !== null ? parseCommandOutput(output.body) : null
  const commandFailed =
    data.status === 'completed' &&
    command !== null &&
    ((command.exitCode !== null && command.exitCode !== 0) || command.timedOut)
  const state: ChatToolState = commandFailed ? 'output-error' : mapChatToolState(data.status)
  // A key is half a row; a key waiting on a decision, or a card, shows the
  // whole value. See `ToolArgsSummary`.
  const compact = presentation === 'bubble' && state !== 'requires-action'

  // Lightweight outcome metadata lives on the trigger row so collapsed blocks
  // communicate diff stats, non-zero exit codes, and match/file counts at a
  // glance without duplicating them on a second row inside the panel.
  const triggerEnd: React.ReactNode[] = []
  if (diffStats) {
    triggerEnd.push(<ToolDiffStats key="stats" added={diffStats.added} removed={diffStats.removed} />)
  }
  if (command) triggerEnd.push(...commandChips(t, command))
  if (data.status === 'completed' && output !== null) {
    const summaryText = toolResultSummary(t, data.tool_name, output.body)
    if (summaryText) {
      triggerEnd.push(
        <span key="summary" data-slot="tool-result-summary" className="m-tool-call-block__trigger-meta">
          {summaryText}
        </span>,
      )
    }
  }
  if (output?.truncation) {
    triggerEnd.push(
      <Hint key="truncated" label={t('chat.tool.panel.truncatedTokens', { count: output.truncation.originalTokens })}>
        <Badge size="sm">{t('chat.tool.panel.truncated')}</Badge>
      </Hint>,
    )
  }

  return (
    <ChatTool state={state} {...expansion} className={className}>
      {/* Non-command tools keep both on separate lines (what the call touches
          and why — see `toolDescription`). Command cards show the reason alone
          on the trigger when present, since `<CommandCode>` renders the full
          command inside the panel. */}
      <ChatToolTrigger
        subtitle={commandUsesReason ? undefined : description}
        endContent={triggerEnd.length > 0 ? triggerEnd : undefined}
      >
        <ChatToolStatusIcon />
        {mcp ? (
          <span data-slot="tool-label" className="m-tool-call-block__trigger-title m-tool-call-block__mcp-title">
            <span data-slot="tool-mcp-server" className="m-tool-call-block__mcp-server">
              {mcp.server}
            </span>
            <span data-slot="tool-mcp-action" className="m-tool-call-block__mcp-action">
              {mcp.action}
            </span>
          </span>
        ) : (
          <span data-slot="tool-label" className="m-tool-call-block__trigger-title">
            {label}
          </span>
        )}
        {commandUsesReason ? (
          <span
            data-slot="tool-arg"
            data-kind="reason"
            onPointerEnter={titleIfTruncated}
            className="m-tool-call-block__command-reason"
          >
            {description}
          </span>
        ) : (
          <ToolArgsSummary toolName={data.tool_name} args={parsedArgs} compact={compact || isCommand} />
        )}
        {/* In the trigger, not the body: a queued card is collapsed, and a
            standing clock beside a spinning one is too fine a distinction to
            rest the whole answer on. The summary stays — with three commands
            queued, which one this is matters as much as that it is waiting. */}
        {data.status === 'queued' && (
          <span data-slot="tool-queued" className="m-tool-call-block__queued-label">
            {t('chat.tool.queued')}
          </span>
        )}
      </ChatToolTrigger>
      <ChatToolContent>
        {() => {
          // A confirmation — "Successfully wrote 312 bytes to …", "Saved memory …" —
          // is one sentence about the outcome and goes in the footer as such. What a
          // reading tool returns is the reading, however short, and stays in the body;
          // so does a command's one line of output. A one-line JSON document is not a
          // sentence: printed in the footer it was JSON source again.
          const sentence =
            output !== null &&
            !isCommand &&
            // A reading tool's result is what it read, and belongs in the body whatever
            // its length — never folded into a footer sentence.
            toolUi(data.tool_name)?.reading !== true &&
            isOneLiner(output.body) &&
            parseStructured(output.body) === null
              ? output.body.trim()
              : null

          const singleDiff = numberedDiffs !== null && numberedDiffs.length === 1 ? numberedDiffs[0] : null

          // Only show a panel heading when it adds information the trigger did not
          // already display in full:
          // - Commands show their reason on the trigger (and full code in
          //   `<CommandCode>`), so only a long/multi-line reason truncated in a
          //   compact single-line bubble trigger repeats here.
          // - Known identifying args only repeat when long enough to truncate in a
          //   compact single-line bubble trigger.
          // - Unknown tools (MCP / custom) have no trigger arg, so the first short arg
          //   headlines the expanded panel.
          const unknownTitleArg = arg === null && !isCommandTool ? panelTitleArg(data.tool_name, parsedArgs) : null
          const showExpandedLongArg = !isCommandTool && arg !== null && compact && arg.value.length > 36
          const titleArg = isCommandTool ? null : showExpandedLongArg ? arg : unknownTitleArg
          const showExpandedLongReason =
            commandUsesReason && compact && (description.length > 80 || description.includes('\n'))
          const title = isCommandTool ? (
            showExpandedLongReason ? (
              description
            ) : null
          ) : titleArg === null ? null : titleArg.kind === 'path' ? (
            <PathLabel path={titleArg.value} wrap />
          ) : (
            <span data-slot="tool-panel-title-text" className="m-tool-call-block__panel-title-mono">
              {titleArg.value}
            </span>
          )
          const headerDescription = compact && !isCommandTool ? description : null
          // Exclude arguments already rendered by the trigger, panel heading, diff, or
          // command block so neither bubble nor card mode repeats them as meta fields.
          const shownKeys = new Set<string>(['description', 'Description', 'toolSummary', 'toolAction'])
          if (arg?.key) shownKeys.add(arg.key)
          if (titleArg?.key) shownKeys.add(titleArg.key)
          if (isCommand) {
            shownKeys.add('command')
            shownKeys.add('CommandLine')
          }
          if (fileDiffs) {
            for (const key of [
              'content',
              'Content',
              'CodeContent',
              'old_string',
              'new_string',
              'Target',
              'Replacement',
              'Edits',
              'TargetContent',
              'ReplacementContent',
              'ReplacementChunks',
              'patch',
              'replace_all',
              'AllowMultiple',
            ]) {
              shownKeys.add(key)
            }
          }
          const restArgs = Object.entries(parsedArgs).filter(
            ([key, value]) =>
              !shownKeys.has(key) &&
              !(
                diffKind === 'patch' &&
                key === 'base_path' &&
                typeof value === 'string' &&
                (value.trim() === '.' || value.trim() === './')
              ),
          )
          const metaArgs = restArgs.filter(([, value]) => !isLongArg(value))
          const longArgs = restArgs.filter(([, value]) => isLongArg(value))

          const pendingRow = data.status === 'pending' && data.approval_id !== undefined
          // Only the ends nothing else on the panel shows: a refusal, a turn that
          // died, a question parked on another card. Running has the key's spinner
          // and queued has the key's label.
          const outcome = data.status === 'denied' || data.status === 'orphaned' || data.status === 'awaiting_parent'
          const hasFooter = pendingRow || outcome || data.auto_review !== undefined || sentence !== null

          return (
            <>
              {(title !== null || headerDescription !== null || metaArgs.length > 0) && (
                <ChatToolPanelHeader
                  heading={title}
                  description={
                    headerDescription !== null || metaArgs.length > 0 ? (
                      <>
                        {headerDescription !== null && (
                          <span
                            data-slot="tool-panel-description"
                            className="m-tool-call-block__panel-description-line"
                          >
                            {headerDescription}
                          </span>
                        )}
                        {metaArgs.length > 0 && <ArgsMeta entries={metaArgs} />}
                      </>
                    ) : null
                  }
                />
              )}
              <ChatToolPanelBody>
                {singleDiff ? (
                  // The panel header already names the file; a second header would
                  // name it again an inch lower.
                  <FileDiffCard diff={singleDiff} header={false} />
                ) : numberedDiffs ? (
                  numberedDiffs.map((d, i) => <FileDiffCard key={i} diff={d} />)
                ) : isCommand ? (
                  <CommandCode command={arg.value} />
                ) : (
                  parsedOk && longArgs.length > 0 && <ArgsList entries={longArgs} />
                )}

                {data.status === 'error' && data.result !== undefined && (
                  <div data-slot="tool-error" className="m-tool-call-block__panel-divider">
                    <ToolErrorResult result={data.result} />
                  </div>
                )}
                {data.status !== 'error' && output !== null && sentence === null && (
                  <div data-slot="tool-result" className="m-tool-call-block__panel-divider">
                    {command ? (
                      <CommandOutputView output={command} />
                    ) : (
                      <ToolResult
                        toolName={data.tool_name}
                        result={output.body}
                        args={parsedArgs}
                        callId={data.call_id}
                      />
                    )}
                  </div>
                )}
                {/* Beside the text, whatever view drew it: media never travels
                    inside `result`, so no result view could have drawn it. */}
                {media.length > 0 && (
                  <div data-slot="tool-media" className="m-tool-call-block__panel-divider">
                    <MediaResult media={media} />
                  </div>
                )}
              </ChatToolPanelBody>
              {hasFooter && (
                <ChatToolPanelFooter>
                  {/* Above the buttons rather than below: when a review came back
                      unreadable there *are* buttons under this, and what it says is
                      why the user is being asked at all. */}
                  {data.auto_review && <AutoReviewNotice verdict={data.auto_review} />}
                  {pendingRow && (
                    <PendingApproval
                      key={data.approval_id}
                      approvalId={data.approval_id!}
                      retry={data.retry}
                      acpEscalation={data.acp_escalation}
                    />
                  )}
                  <CardOutcome
                    status={data.status}
                    reason={data.answer_error}
                    detail={data.status === 'denied' ? data.result : undefined}
                    sentence={sentence ?? undefined}
                  />
                </ChatToolPanelFooter>
              )}
            </>
          )
        }}
      </ChatToolContent>
    </ChatTool>
  )
}
