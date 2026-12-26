import { act, fireEvent, render, screen } from '@testing-library/react'
import { VoiceAssistHud } from './voice-assist-hud'
import i18n from '@/i18n'
import type { VoiceAssistHudStateResponse } from '@/types'

const mocks = vi.hoisted(() => ({
  stateCb: null as ((event: { payload: VoiceAssistHudStateResponse }) => void) | null,
  submitDecision: vi.fn(async () => undefined),
  stopAssist: vi.fn(async () => undefined),
  submitAssistText: vi.fn(async () => undefined),
  setAssistHudFocusable: vi.fn(async () => undefined),
  startAssist: vi.fn(async () => undefined),
  openAssistConversation: vi.fn(async () => undefined),
}))

vi.mock('@/lib/transport', () => ({
  listen: vi.fn((event: string, cb: typeof mocks.stateCb) => {
    if (event === 'voice-assist-state') mocks.stateCb = cb
    return Promise.resolve(() => {})
  }),
}))

vi.mock('@/api', () => ({
  api: {
    voice: {
      getAssistHudState: vi.fn(async () => ({
        visible: true,
        mode: 'ptt',
        phase: 'listening',
        status_text: '松开发送…',
        partial_transcript: '',
        final_transcript: '',
        assistant_reply: '',
        speaking: false,
        peak: 0,
        conversation_id: 'conv-voice',
        execution_mode: 'background',
        target_window: 'Feishu.exe — 飞书',
        error: null,
        pending_approval: null,
      })),
      stopAssist: mocks.stopAssist,
      submitAssistText: mocks.submitAssistText,
      setAssistHudFocusable: mocks.setAssistHudFocusable,
      startAssist: mocks.startAssist,
      openAssistConversation: mocks.openAssistConversation,
    },
    approvals: {
      submitDecision: mocks.submitDecision,
    },
  },
}))

describe('VoiceAssistHud', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders live transcript, background badge, and inline high-risk approval actions', async () => {
    render(<VoiceAssistHud />)
    expect(await screen.findByText('Feishu.exe — 飞书')).toBeInTheDocument()
    expect(screen.getByText(i18n.t('voiceAssist.hud.exec.background'))).toBeInTheDocument()

    act(() => {
      mocks.stateCb?.({
        payload: {
          visible: true,
          mode: 'continuous',
          phase: 'waiting_approval',
          status_text: '等待确认：computer_click',
          partial_transcript: '',
          final_transcript: '发给张三',
          assistant_reply: '我是 Elegy，已帮你找到飞书窗口。',
          speaking: false,
          peak: 0,
          conversation_id: 'conv-voice',
          execution_mode: 'background',
          target_window: 'Feishu.exe — 飞书',
          error: null,
          pending_approval: {
            approval_id: 'appr-1',
            tool_name: 'computer_click',
            summary: '点击发送按钮',
            target_label: 'Feishu.exe',
          },
        },
      })
    })

    expect(screen.getByText('点击发送按钮')).toBeInTheDocument()
    expect(screen.getByText('我是 Elegy，已帮你找到飞书窗口。')).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: i18n.t('voiceAssist.hud.approve') }))
    })
    expect(mocks.submitDecision).toHaveBeenCalledWith({
      approval_id: 'appr-1',
      decision: { kind: 'approve' },
    })
  })
})
