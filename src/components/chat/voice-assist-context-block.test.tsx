import '@/i18n'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UserMessage } from './message-item'
import type { MessageViewModel } from '@/types'

function makeVoiceMessage(content: string): MessageViewModel {
  return {
    id: 'msg-voice-1',
    conversation_id: 'conv-voice',
    role: 'user',
    content,
    source: 'voice',
    created_at: 1_760_000_000_000,
    parent_id: null,
    turn_id: 'turn-1',
    model_id: null,
    provider_id: null,
    reasoning: null,
    reasoning_signature: null,
    usage_json: null,
    rating: null,
    sender_id: null,
    tool_calls: [],
    context_items: [],
  }
}

describe('UserMessage voice assist context formatting', () => {
  it('hides raw desktop context XML behind a collapsed summary badge and expands structured details', () => {
    const payload = JSON.stringify([
      {
        type: 'text',
        text: [
          '打开一个 Excel',
          '',
          '<voice_assist_desktop_context execution_mode="background" foreground_hwnd="4394068" foreground_process="QQ.exe">',
          '你正以 Windows 桌面全局语音助手【后台无焦点模式】协助用户。',
          '唤起时前景窗口：hwnd=4394068 | 进程=QQ.exe | 标题="QQ" | 位置=(3850,1928) 243x64',
          '当前已打开窗口：',
          '- hwnd=4394068 | QQ.exe | "QQ"',
          '- hwnd=1771362 | EXCEL.EXE | "工作簿1 - Excel" [已最小化]',
          '与指令匹配的已安装应用（可直接调用 `computer_launch_app`）：Excel',
          '</voice_assist_desktop_context>',
        ].join('\n'),
      },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    ])

    const { container } = render(<UserMessage message={makeVoiceMessage(payload)} />)

    // Clean utterance is visible and raw XML tag is absent.
    expect(screen.getByText('打开一个 Excel')).toBeInTheDocument()
    expect(container.textContent).not.toContain('voice_assist_desktop_context')
    expect(container.textContent).not.toContain('后台无焦点模式')

    // Collapsed by default: panel is not mounted in DOM.
    const badge = container.querySelector('[data-slot="bubble-fold-badge"]') as HTMLButtonElement | null
    expect(badge).not.toBeNull()
    expect(badge?.getAttribute('aria-expanded')).toBe('false')
    expect(badge?.textContent).toContain('QQ.exe')
    expect(container.querySelector('[data-slot="voice-context-panel"]')).toBeNull()

    // Clicking the badge expands the structured desktop context panel as a direct bubble block.
    fireEvent.click(badge!)
    expect(badge?.getAttribute('aria-expanded')).toBe('true')

    const panel = container.querySelector('[data-slot="voice-context-panel"]')
    expect(panel).not.toBeNull()
    expect(panel?.parentElement?.getAttribute('data-slot')).toBe('bubble')
    expect(panel?.textContent).toContain('EXCEL.EXE')
    expect(panel?.textContent).toContain('工作簿1 - Excel')
    expect(panel?.textContent).toContain('Excel')
    expect(panel?.textContent).toContain('(3850,1928) 243x64')
  })

  it('parses Android screen context and reveals UI elements on expand', () => {
    const content = [
      '打开蓝牙开关',
      '',
      '<voice_assist_screen_context foreground_package="com.android.settings">',
      '你正以 Android 系统默认语音助手模式协助用户操控当前手机。',
      'UI 节点摘要：',
      '[{"id":1,"text":"蓝牙","clickable":true}]',
      '</voice_assist_screen_context>',
    ].join('\n')

    const { container } = render(<UserMessage message={makeVoiceMessage(content)} />)
    expect(screen.getByText('打开蓝牙开关')).toBeInTheDocument()
    expect(container.textContent).not.toContain('voice_assist_screen_context')

    const badge = container.querySelector('[data-slot="bubble-fold-badge"]') as HTMLButtonElement
    expect(badge.textContent).toContain('settings')
    fireEvent.click(badge)

    const panel = container.querySelector('[data-slot="voice-context-panel"]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('com.android.settings')
    expect(panel?.textContent).toContain('蓝牙')
  })
})
