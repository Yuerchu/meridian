import { act, render } from '@testing-library/react'

import { useAndroidVoiceRecorder } from './use-android-voice-recorder'

let startResolve: (() => void) | null = null

const mockVoice = {
  startPrewarm: vi.fn(() => Promise.resolve()),
  stopPrewarm: vi.fn(() => Promise.resolve()),
  startRecording: vi.fn(
    () =>
      new Promise<void>((resolve) => {
        startResolve = resolve
      }),
  ),
  stopRecording: vi.fn(() => Promise.resolve({ status: 'ok' as const, text: 'hello', duration_ms: 1200 })),
  cancelRecording: vi.fn(() => Promise.resolve()),
}

vi.mock('@/api', () => ({
  api: {
    voice: {
      startPrewarm: () => mockVoice.startPrewarm(),
      stopPrewarm: () => mockVoice.stopPrewarm(),
      startRecording: () => mockVoice.startRecording(),
      stopRecording: () => mockVoice.stopRecording(),
      cancelRecording: () => mockVoice.cancelRecording(),
    },
  },
}))

vi.mock('@/lib/transport', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}))

type Api = ReturnType<typeof useAndroidVoiceRecorder>

function mount(onSend = vi.fn(), onNotice = vi.fn()) {
  const ref: { current: Api | null } = { current: null }
  function Probe() {
    ref.current = useAndroidVoiceRecorder({ onSend, onNotice, enabled: true })
    return null
  }
  render(<Probe />)
  return { ref, onSend, onNotice }
}

/** jsdom has no `TouchEvent` constructor; the hook only reads `touches`. */
function touch(el: HTMLElement, type: string, y = 0) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'touches', {
    value: type === 'touchend' ? [] : [{ clientY: y }],
  })
  el.dispatchEvent(e)
  return e
}

function field(api: Api) {
  const el = document.createElement('textarea')
  document.body.append(el)
  api.attachField(el)
  return el
}

describe('useAndroidVoiceRecorder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    startResolve = null
    mockVoice.startPrewarm.mockClear()
    mockVoice.stopPrewarm.mockClear()
    mockVoice.startRecording.mockClear()
    mockVoice.stopRecording.mockClear()
    mockVoice.cancelRecording.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('leaves a short press to the platform, so the keyboard still opens', () => {
    const { ref } = mount()
    const el = field(ref.current!)

    act(() => {
      touch(el, 'touchstart')
    })
    let end!: Event
    act(() => {
      end = touch(el, 'touchend')
    })

    expect(end.defaultPrevented).toBe(false)
    expect(ref.current!.state).toBe('idle')
    expect(mockVoice.stopPrewarm).toHaveBeenCalled()
  })

  it('cancels the touch of a press that became a recording', async () => {
    const { ref } = mount()
    const el = field(ref.current!)

    act(() => {
      touch(el, 'touchstart')
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(ref.current!.state).toBe('starting')
    await act(async () => {
      startResolve!()
    })
    expect(ref.current!.state).toBe('recording-hold')

    let end!: Event
    await act(async () => {
      end = touch(el, 'touchend')
    })
    expect(end.defaultPrevented).toBe(true)
    expect(mockVoice.stopRecording).toHaveBeenCalled()
  })

  it('gives the gesture back when the finger travels before the hold commits', () => {
    const { ref } = mount()
    const el = field(ref.current!)

    act(() => {
      touch(el, 'touchstart', 100)
    })
    act(() => {
      touch(el, 'touchmove', 130)
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(ref.current!.state).toBe('idle')
    expect(mockVoice.startRecording).not.toHaveBeenCalled()
  })

  it('does not resurrect a press that is already over', () => {
    const { ref } = mount()
    const el = field(ref.current!)
    act(() => {
      touch(el, 'touchstart')
    })
    act(() => {
      touch(el, 'touchend')
    })

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(ref.current!.state).toBe('idle')
    expect(ref.current!.isActive).toBe(false)
    expect(mockVoice.startRecording).not.toHaveBeenCalled()
  })

  it('says nothing until the press has lasted long enough to be a hold', async () => {
    const { ref } = mount()
    const el = field(ref.current!)
    act(() => {
      touch(el, 'touchstart')
    })
    expect(ref.current!.isActive).toBe(false)
    expect(mockVoice.startRecording).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(ref.current!.state).toBe('starting')
    await act(async () => {
      startResolve!()
    })
    expect(ref.current!.state).toBe('recording-hold')
  })

  it('throws the recording away when released after sliding up', async () => {
    const { ref, onSend } = mount()
    const el = field(ref.current!)
    act(() => {
      touch(el, 'touchstart', 500)
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    await act(async () => {
      startResolve!()
    })
    act(() => {
      touch(el, 'touchmove', 400)
    })
    expect(ref.current!.state).toBe('cancelling')

    act(() => {
      touch(el, 'touchend')
    })
    expect(ref.current!.state).toBe('idle')
    expect(onSend).not.toHaveBeenCalled()
    expect(mockVoice.cancelRecording).toHaveBeenCalled()
  })

  it('drops the previous binding when the field is replaced', () => {
    const { ref } = mount()
    const first = field(ref.current!)
    field(ref.current!)

    act(() => {
      touch(first, 'touchstart')
    })
    expect(mockVoice.startPrewarm).not.toHaveBeenCalled()
  })

  it('ignores a hold while disabled', () => {
    const ref: { current: Api | null } = { current: null }
    function Probe() {
      ref.current = useAndroidVoiceRecorder({
        onSend: vi.fn(),
        onNotice: vi.fn(),
        enabled: false,
      })
      return null
    }
    render(<Probe />)
    const el = field(ref.current!)

    let end!: Event
    act(() => {
      touch(el, 'touchstart')
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    act(() => {
      end = touch(el, 'touchend')
    })

    expect(ref.current!.state).toBe('idle')
    expect(mockVoice.startPrewarm).not.toHaveBeenCalled()
    expect(end.defaultPrevented).toBe(false)
  })
})
