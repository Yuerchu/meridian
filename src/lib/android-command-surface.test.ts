import { renderHook, waitFor } from '@testing-library/react'

import { IPC_ANDROID_STANDALONE_COMMANDS, IPC_COMMAND_SURFACE } from './ipc-surface.generated'

const mockInvoke = vi.fn()
vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  listen: vi.fn().mockResolvedValue(() => {}),
}))

import { useBackgroundTasks } from '@/hooks/use-background-tasks'

/**
 * Standalone Android contract & smoke test backed by `ipc-surface.generated.ts`
 * (generated straight from `src-tauri/src/command_table.rs`).
 */
describe('Android standalone command surface', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
  })

  it('keeps background-task and user-command IPC stubs registered on Standalone Android', () => {
    for (const cmd of [
      'list_background_tasks',
      'list_background_task_counts',
      'stop_background_task',
      'read_background_task_output',
      'invoke_user_command',
      'get_active_user_command',
      'get_user_command_result',
    ]) {
      expect(IPC_COMMAND_SURFACE[cmd]).toBe('all')
      expect(IPC_ANDROID_STANDALONE_COMMANDS.has(cmd)).toBe(true)
    }
  })

  it('compiles desktop-only notify, journal, and workspace browser commands out of Android', () => {
    for (const cmd of [
      'get_notify_config',
      'set_notify_config',
      'list_notification_webhooks',
      'create_notification_webhook',
      'update_notification_webhook',
      'delete_notification_webhook',
      'test_notification_webhook',
      'get_journal_blame',
      'list_journal_versions',
      'read_journal_version',
      'get_workspace_root',
      'list_workspace_entries',
      'read_workspace_file',
      'get_workspace_git_diff',
    ]) {
      expect(IPC_ANDROID_STANDALONE_COMMANDS.has(cmd)).toBe(false)
    }
  })

  it('mounts useBackgroundTasks cleanly against a strict Standalone Android command router', async () => {
    // Simulate Standalone Android Tauri router: any command absent from
    // IPC_ANDROID_STANDALONE_COMMANDS fails with the exact Tauri error.
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (!IPC_ANDROID_STANDALONE_COMMANDS.has(cmd)) {
        throw new Error(`Command ${cmd} not found`)
      }
      if (cmd === 'list_background_tasks') return []
      throw new Error(`Unexpected command in smoke test: ${cmd}`)
    })

    const { result } = renderHook(() => useBackgroundTasks('conv-new-1'))

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('list_background_tasks', {
        request: { conversation_id: 'conv-new-1' },
      })
    })
    expect(result.current.error).toBeNull()
    expect(result.current.tasks).toEqual([])
  })
})
