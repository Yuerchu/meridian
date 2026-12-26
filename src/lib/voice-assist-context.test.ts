import { describe, expect, it } from 'vitest'
import { parseVoiceAssistMessage } from './voice-assist-context'

describe('parseVoiceAssistMessage', () => {
  it('passes regular user messages through untouched', () => {
    const text = '帮我看看今天的待办事项'
    expect(parseVoiceAssistMessage(text)).toEqual({
      utterance: text,
      context: null,
    })
  })

  it('parses Windows desktop voice assist context into structured fields', () => {
    const raw = [
      '打开一个 Excel，做一个花名册',
      '',
      '<voice_assist_desktop_context execution_mode="background" foreground_hwnd="4394068" foreground_process="QQ.exe">',
      '你正以 Windows 桌面全局语音助手【后台无焦点模式】协助用户：用户可能正在全屏娱乐/工作，请优先在后台操作目标窗口。',
      '唤起时前景窗口：hwnd=4394068 | 进程=QQ.exe | 标题="QQ" | 位置=(3850,1928) 243x64',
      '当前已打开窗口：',
      '- hwnd=263464 | Lyricify Lite.exe | "灵动词岛"',
      '- hwnd=4394068 | QQ.exe | "QQ"',
      '- hwnd=5573368 | Antigravity.exe | "Meridian \\"Dev\\"" [已最小化]',
      '与指令匹配的已安装应用（可直接调用 `computer_launch_app`）：Excel、Word',
      '</voice_assist_desktop_context>',
    ].join('\n')

    const parsed = parseVoiceAssistMessage(raw)
    expect(parsed.utterance).toBe('打开一个 Excel，做一个花名册')
    expect(parsed.context).toEqual({
      kind: 'desktop',
      executionMode: 'background',
      foregroundHwnd: '4394068',
      foregroundProcess: 'QQ.exe',
      foregroundWindow: {
        hwnd: '4394068',
        process: 'QQ.exe',
        title: 'QQ',
        minimized: false,
        bounds: '(3850,1928) 243x64',
      },
      openWindows: [
        { hwnd: '263464', process: 'Lyricify Lite.exe', title: '灵动词岛', minimized: false },
        { hwnd: '4394068', process: 'QQ.exe', title: 'QQ', minimized: false },
        { hwnd: '5573368', process: 'Antigravity.exe', title: 'Meridian "Dev"', minimized: true },
      ],
      matchedApps: ['Excel', 'Word'],
      extraLines: [],
    })
  })

  it('parses Android screen voice assist context with matched apps and JSON UI nodes', () => {
    const raw = [
      '点一下蓝牙',
      '',
      '<voice_assist_screen_context foreground_package="com.android.settings">',
      '你正以 Android 系统默认语音助手模式协助用户操控当前手机。',
      'UI 节点摘要：',
      '与指令匹配的已安装应用：设置 (com.android.settings)、蓝牙传输 (com.android.bluetooth)',
      '[{"id":1,"text":"蓝牙","class_name":"android.widget.TextView","clickable":true},{"id":2,"content_desc":"返回","class_name":"android.widget.ImageButton"}]',
      '</voice_assist_screen_context>',
    ].join('\n')

    const parsed = parseVoiceAssistMessage(raw)
    expect(parsed.utterance).toBe('点一下蓝牙')
    expect(parsed.context).toEqual({
      kind: 'screen',
      foregroundPackage: 'com.android.settings',
      matchedApps: ['设置 (com.android.settings)', '蓝牙传输 (com.android.bluetooth)'],
      uiNodes: [
        { id: '1', label: '蓝牙', role: 'TextView', clickable: true },
        { id: '2', label: '返回', role: 'ImageButton', clickable: undefined },
      ],
      uiTreeTruncated: false,
      uiTreeRaw: null,
      extraLines: [],
    })
  })

  it('recovers complete UI nodes when backend 2000-char cap truncates JSON mid-object', () => {
    const raw = [
      '帮我点下单',
      '',
      '<voice_assist_screen_context foreground_package="com.taobao.taobao">',
      'UI 节点摘要：',
      '[{"id":1,"text":"购物车"},{"id":2,"text":"结算"},{"id":3,"text":"截断到一',
      '</voice_assist_screen_context>',
    ].join('\n')

    const parsed = parseVoiceAssistMessage(raw)
    expect(parsed.utterance).toBe('帮我点下单')
    expect(parsed.context).toEqual({
      kind: 'screen',
      foregroundPackage: 'com.taobao.taobao',
      matchedApps: [],
      uiNodes: [
        { id: '1', label: '购物车', role: undefined, clickable: undefined },
        { id: '2', label: '结算', role: undefined, clickable: undefined },
      ],
      uiTreeTruncated: true,
      uiTreeRaw: null,
      extraLines: [],
    })
  })
})
