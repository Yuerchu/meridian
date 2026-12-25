import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { listen } from '@/lib/transport'
import type { VoiceButtonState } from '@/components/ui/voice-button'
import type { VoiceNotice } from './use-voice-recorder'

/** Below this a press is a tap, which starts nothing. */
const HOLD_THRESHOLD_MS = 300
/** Hard stop, matching the familiar voice-message cap. */
const MAX_DURATION_MS = 60_000
/** Upward travel that arms the cancel. Well past the scroll slop, and about a
 *  thumb's reach so it can be done without looking. */
const CANCEL_SLIDE_PX = 60
/** Travel before the hold commits that means the finger was going somewhere
 *  else. The gesture is handed back rather than held onto. */
const SCROLL_SLOP_PX = 10

export type AndroidVoiceState = VoiceButtonState | 'cancelling'

interface Options {
  onSend: (text: string) => void
  onNotice: (notice: VoiceNotice, detail?: string) => void
  /** Whether holding the field starts a recording at this moment. */
  enabled: boolean
}

/**
 * Hold-to-talk on the composer itself, backed by native Android `AudioRecord`
 * (16 kHz mono PCM16 + hardware AEC/NS) through the unified `api.voice` session
 * commands (`startPrewarm`, `startRecording`, `stopRecording`, `cancelRecording`).
 *
 * Keeps the exact touch-on-field gesture contract: a short press is left
 * completely alone so the platform raises the IME cleanly, while a hold past
 * `HOLD_THRESHOLD_MS` cancels the tap and captures natively without WebView
 * `getUserMedia` startup latency or base64 PCM marshaling.
 */
export function useAndroidVoiceRecorder({ onSend, onNotice, enabled }: Options) {
  const [state, setState] = useState<AndroidVoiceState>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [peak, setPeak] = useState(0)

  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  const enabledRef = useRef(enabled)
  useEffect(() => {
    enabledRef.current = enabled
  }, [enabled])

  const pressActiveRef = useRef(false)
  const committedRef = useRef(false)
  const recordingReadyRef = useRef(false)
  const pressedAtRef = useRef(0)
  const captureAtRef = useRef(0)
  const startYRef = useRef(0)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelledRef = useRef(false)
  const peakRef = useRef(0)

  /** Every exit runs through here. A leaked native capture leaves the system
   *  microphone indicator lit, which reads as spying. */
  const release = useCallback((stopNative: 'cancel' | 'prewarm' | 'none' = 'cancel') => {
    pressActiveRef.current = false
    committedRef.current = false
    recordingReadyRef.current = false
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    if (stopNative === 'cancel') {
      api.voice.cancelRecording().catch(() => {})
    } else if (stopNative === 'prewarm') {
      api.voice.stopPrewarm().catch(() => {})
    }
    peakRef.current = 0
    setState('idle')
    setElapsed(0)
    setPeak(0)
  }, [])

  useEffect(() => () => release('cancel'), [release])

  const cancel = useCallback(() => {
    cancelledRef.current = true
    release(committedRef.current ? 'cancel' : 'prewarm')
  }, [release])

  const finish = useCallback(async () => {
    committedRef.current = false
    pressActiveRef.current = false
    recordingReadyRef.current = false
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setState('transcribing')
    setPeak(0)

    try {
      const result = await api.voice.stopRecording()
      if (result.status === 'ok') onSend(result.text)
      else onNotice(result.status)
    } catch (e) {
      onNotice('error', String(e))
    }
    setState('idle')
    setElapsed(0)
  }, [onNotice, onSend])

  const beginPress = useCallback(
    (clientY: number) => {
      if (stateRef.current !== 'idle' || pressActiveRef.current) return
      pressActiveRef.current = true
      committedRef.current = false
      recordingReadyRef.current = false
      cancelledRef.current = false
      pressedAtRef.current = Date.now()
      startYRef.current = clientY

      // Prewarm both native AudioRecord and the 149MB Zipformer encoder on touch
      // down, discarding audio until the hold threshold commits.
      api.voice.startPrewarm().catch(() => {})

      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null
        if (cancelledRef.current || !pressActiveRef.current) return
        committedRef.current = true
        navigator.vibrate?.(15)
        setState('starting')

        api.voice.startRecording().then(
          () => {
            if (cancelledRef.current || !pressActiveRef.current) {
              api.voice.cancelRecording().catch(() => {})
              return
            }
            recordingReadyRef.current = true
            captureAtRef.current = Date.now()
            setState('recording-hold')
          },
          (err) => {
            if (cancelledRef.current) return
            release('none')
            onNotice('error', String(err))
          },
        )
      }, HOLD_THRESHOLD_MS)
    },
    [onNotice, release],
  )

  const movePress = useCallback(
    (clientY: number) => {
      if (!pressActiveRef.current) return
      const slid = startYRef.current - clientY
      if (!committedRef.current) {
        if (Math.abs(slid) > SCROLL_SLOP_PX) cancel()
        return
      }
      const s = stateRef.current
      if (s !== 'recording-hold' && s !== 'cancelling') return
      if (slid > CANCEL_SLIDE_PX && s !== 'cancelling') {
        setState('cancelling')
        navigator.vibrate?.(10)
      } else if (slid <= CANCEL_SLIDE_PX && s === 'cancelling') {
        setState('recording-hold')
      }
    },
    [cancel],
  )

  const endPress = useCallback(() => {
    if (!pressActiveRef.current) return
    pressActiveRef.current = false

    if (stateRef.current === 'cancelling') {
      cancel()
      return
    }
    if (Date.now() - pressedAtRef.current < HOLD_THRESHOLD_MS) {
      cancel()
      return
    }
    if (!recordingReadyRef.current) {
      cancel()
      onNotice('too_short')
      return
    }
    void finish()
  }, [cancel, finish, onNotice])

  const detachRef = useRef<(() => void) | null>(null)
  const attachField = useCallback(
    (el: HTMLTextAreaElement | null) => {
      detachRef.current?.()
      detachRef.current = null
      if (!el) return

      const onTouchStart = (e: TouchEvent) => {
        if (!enabledRef.current || e.touches.length !== 1) return
        beginPress(e.touches[0].clientY)
      }
      const onTouchMove = (e: TouchEvent) => {
        if (!pressActiveRef.current) return
        movePress(e.touches[0]?.clientY ?? 0)
        if (committedRef.current && e.cancelable) e.preventDefault()
      }
      const onTouchEnd = (e: TouchEvent) => {
        const held = committedRef.current
        endPress()
        if (held && e.cancelable) e.preventDefault()
      }
      const onTouchCancel = () => cancel()
      const onContextMenu = (e: Event) => {
        if (pressActiveRef.current) e.preventDefault()
      }

      el.addEventListener('touchstart', onTouchStart, { passive: false })
      el.addEventListener('touchmove', onTouchMove, { passive: false })
      el.addEventListener('touchend', onTouchEnd, { passive: false })
      el.addEventListener('touchcancel', onTouchCancel)
      el.addEventListener('contextmenu', onContextMenu)

      detachRef.current = () => {
        el.removeEventListener('touchstart', onTouchStart)
        el.removeEventListener('touchmove', onTouchMove)
        el.removeEventListener('touchend', onTouchEnd)
        el.removeEventListener('touchcancel', onTouchCancel)
        el.removeEventListener('contextmenu', onContextMenu)
      }
    },
    [beginPress, cancel, endPress, movePress],
  )

  useEffect(
    () => () => {
      detachRef.current?.()
    },
    [],
  )

  const liveRef = useRef({ finish, cancel })
  useEffect(() => {
    liveRef.current = { finish, cancel }
  }, [finish, cancel])

  const capturing = state === 'recording-hold' || state === 'cancelling'
  useEffect(() => {
    if (!capturing) return
    let active = true
    const unlistenPeak = listen('voice-peak', (e) => {
      if (active) peakRef.current = e.payload.peak
    })
    const onHidden = () => {
      if (document.hidden) liveRef.current.cancel()
    }
    document.addEventListener('visibilitychange', onHidden)
    const timer = setInterval(() => {
      setPeak(peakRef.current)
      const ms = Date.now() - captureAtRef.current
      setElapsed(ms / 1000)
      if (ms >= MAX_DURATION_MS) void liveRef.current.finish()
    }, 100)
    return () => {
      active = false
      void unlistenPeak.then((fn) => fn())
      document.removeEventListener('visibilitychange', onHidden)
      clearInterval(timer)
    }
  }, [capturing])

  return {
    state,
    elapsed,
    peak,
    isActive: state !== 'idle',
    cancel,
    attachField,
  }
}
