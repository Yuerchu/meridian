import './voice-assist-hud.css'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, Check, SquareArrowUpRight, Stop, X } from '@keyline-icons/react/two-tone'
import { Badge } from '@/components/yuerchu-ui/components/badge/badge'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { TextField } from '@/components/yuerchu-ui/components/text-field/text-field'
import { api } from '@/api'
import { listen } from '@/lib/transport'
import type { VoiceAssistHudStateResponse } from '@/types'

const BAR_WEIGHTS = [0.45, 0.8, 1.0, 0.72, 0.5]

const INITIAL_HUD: VoiceAssistHudStateResponse = {
  visible: false,
  mode: 'idle',
  phase: 'idle',
  status_text: '',
  partial_transcript: '',
  final_transcript: '',
  assistant_reply: '',
  speaking: false,
  peak: 0,
  conversation_id: null,
  execution_mode: 'background',
  target_window: null,
  error: null,
  pending_approval: null,
}

export function VoiceAssistHud() {
  const { t } = useTranslation()
  const [state, setState] = useState<VoiceAssistHudStateResponse>(INITIAL_HUD)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [replyDismissed, setReplyDismissed] = useState(false)
  const replyBodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    document.documentElement.dataset.voiceHud = 'true'
    let disposed = false
    void api.voice
      .getAssistHudState()
      .then((next) => {
        if (!disposed) setState(next)
      })
      .catch(() => {})

    const unlisten = listen('voice-assist-state', (e) => {
      if (!disposed) {
        setState((prev) => {
          if (e.payload.assistant_reply !== prev.assistant_reply && e.payload.assistant_reply.trim().length > 0) {
            setReplyDismissed(false)
          }
          return e.payload
        })
      }
    })

    return () => {
      disposed = true
      delete document.documentElement.dataset.voiceHud
      void unlisten.then((fn) => fn())
    }
  }, [])

  useEffect(() => {
    const el = replyBodyRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [state.assistant_reply])

  const openTyping = () => {
    setTyping(true)
    void api.voice.setAssistHudFocusable({ focusable: true }).catch(() => {})
  }

  const closeTyping = () => {
    setTyping(false)
    setDraft('')
    void api.voice.setAssistHudFocusable({ focusable: false }).catch(() => {})
  }

  const submitTyped = () => {
    const trimmed = draft.trim()
    if (!trimmed) {
      closeTyping()
      return
    }
    setTyping(false)
    setDraft('')
    void api.voice.submitAssistText({ text: trimmed }).catch(() => {})
  }

  const handleStop = () => {
    setTyping(false)
    setDraft('')
    void api.voice.stopAssist({ cancel_turn: true }).catch(() => {})
  }

  const handleOpenMain = () => {
    void api.voice.openAssistConversation().catch(() => {})
  }

  const handleApproval = async (allow: boolean) => {
    const pending = state.pending_approval
    if (!pending || approvalBusy) return
    setApprovalBusy(true)
    try {
      await api.approvals.submitDecision({
        approval_id: pending.approval_id,
        decision: allow ? { kind: 'approve' } : { kind: 'deny', reason: '用户在桌面语音悬浮窗拒绝了该操作' },
      })
    } finally {
      setApprovalBusy(false)
    }
  }

  const primaryLine =
    state.error ??
    (state.partial_transcript.trim() ||
      (state.phase === 'listening' ? state.status_text : state.status_text || state.final_transcript))

  const modeTone =
    state.phase === 'error'
      ? 'danger'
      : state.phase === 'waiting_approval'
        ? 'warning'
        : state.mode === 'continuous' || state.mode === 'ptt'
          ? 'accent'
          : 'neutral'

  return (
    <div data-slot="voice-assist-hud" className="m-voice-hud">
      {state.pending_approval && (
        <section
          data-slot="voice-assist-hud-approval"
          aria-label={t('voiceAssist.hud.approvalTitle')}
          className="m-voice-hud__approval"
        >
          <div className="m-voice-hud__approval-head">
            <span className="m-voice-hud__approval-title">{t('voiceAssist.hud.approvalTitle')}</span>
            <Badge tone="warning">
              {state.pending_approval.target_label
                ? `${state.pending_approval.target_label} · ${state.pending_approval.tool_name}`
                : state.pending_approval.tool_name}
            </Badge>
          </div>
          <p className="m-voice-hud__approval-summary">{state.pending_approval.summary}</p>
          <div className="m-voice-hud__approval-actions">
            <Button
              size="sm"
              variant="secondary"
              icon={<X />}
              isDisabled={approvalBusy}
              onPress={() => void handleApproval(false)}
            >
              {t('voiceAssist.hud.deny')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Check />}
              isDisabled={approvalBusy}
              onPress={() => void handleApproval(true)}
            >
              {t('voiceAssist.hud.approve')}
            </Button>
          </div>
        </section>
      )}

      {state.assistant_reply.trim().length > 0 && !replyDismissed && (
        <section
          data-slot="voice-assist-hud-reply"
          aria-label={t('voiceAssist.hud.replyTitle')}
          className="m-voice-hud__reply"
        >
          <div className="m-voice-hud__reply-head">
            <Badge tone={state.phase === 'responding' ? 'accent' : 'neutral'}>
              {state.phase === 'responding' ? t('voiceAssist.hud.replyStreaming') : t('voiceAssist.hud.replyTitle')}
            </Badge>
            <Button
              size="sm"
              variant="ghost"
              icon={<X />}
              aria-label={t('voiceAssist.hud.dismissReply')}
              onPress={() => setReplyDismissed(true)}
            />
          </div>
          <div ref={replyBodyRef} className="m-voice-hud__reply-body">
            {state.assistant_reply}
          </div>
        </section>
      )}

      <div data-slot="voice-assist-hud-capsule" className="m-voice-hud__capsule">
        {typing ? (
          <form
            className="m-voice-hud__type-form"
            onSubmit={(e) => {
              e.preventDefault()
              submitTyped()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeTyping()
            }}
          >
            <TextField
              aria-label={t('voiceAssist.hud.inputPlaceholder')}
              placeholder={t('voiceAssist.hud.inputPlaceholder')}
              value={draft}
              onChange={setDraft}
              autoFocus
              className="m-voice-hud__type-field"
            />
            <Button size="sm" variant="ghost" onPress={closeTyping}>
              {t('voiceAssist.hud.cancelType')}
            </Button>
            <Button size="sm" variant="primary" type="submit" icon={<ArrowUp />}>
              {t('voiceAssist.hud.send')}
            </Button>
          </form>
        ) : (
          <>
            <div className="m-voice-hud__bars" aria-hidden="true">
              {BAR_WEIGHTS.map((weight, idx) => {
                const level = state.speaking ? Math.max(0.25, Math.min(1, state.peak * 3.2)) : 0.14
                const heightPx = Math.round(4 + level * weight * 18)
                return (
                  <span
                    key={idx}
                    className="m-voice-hud__bar"
                    data-speaking={state.speaking ? 'true' : 'false'}
                    style={{ height: `${heightPx}px` }}
                  />
                )
              })}
            </div>

            <div className="m-voice-hud__body">
              <div className="m-voice-hud__meta">
                <Badge tone={modeTone}>{t(`voiceAssist.hud.mode.${state.mode}`)}</Badge>
                <Badge tone="neutral">{t(`voiceAssist.hud.exec.${state.execution_mode}`)}</Badge>
                {state.target_window && <span className="m-voice-hud__target">{state.target_window}</span>}
              </div>
              <p className="m-voice-hud__transcript" data-error={state.error ? 'true' : 'false'}>
                {primaryLine || t('voiceAssist.hud.mode.idle')}
              </p>
            </div>

            <div className="m-voice-hud__actions">
              {state.mode === 'idle' && (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => void api.voice.startAssist({ mode: 'continuous' }).catch(() => {})}
                >
                  {t('voiceAssist.hud.mode.continuous')}
                </Button>
              )}
              <Button size="sm" variant="ghost" onPress={openTyping}>
                {t('voiceAssist.hud.type')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<SquareArrowUpRight />}
                aria-label={t('voiceAssist.hud.open')}
                onPress={handleOpenMain}
              />
              <Button
                size="sm"
                variant="secondary"
                icon={<Stop />}
                aria-label={t('voiceAssist.hud.stop')}
                onPress={handleStop}
              >
                {t('voiceAssist.hud.stop')}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
