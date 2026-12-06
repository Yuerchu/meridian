import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api'
import { useBoardStore } from '@/stores/board-store'
import { useConversationStore } from '@/stores/conversation-store'
import type { BoardTaskInfoResponse } from '@/types'

vi.mock('@/api', () => ({
  api: {
    board: {
      listTasks: vi.fn(() => Promise.resolve([])),
      listTaskReviews: vi.fn(() => Promise.resolve([])),
      listLocks: vi.fn(() => Promise.resolve([])),
    },
  },
}))

afterEach(() => {
  vi.clearAllMocks()
  useBoardStore.setState({
    tasks: [],
    reviews: [],
    locks: [],
    loaded: false,
    indexLoaded: false,
    error: null,
    composerText: {},
    draftProjectId: {},
  })
})

describe('draft project selection', () => {
  it('keeps a draft project across a remount-shaped store read', () => {
    useBoardStore.getState().setDraftProjectId('draft:backlog', 'project-other')
    expect(useBoardStore.getState().draftProjectId['draft:backlog']).toBe('project-other')
  })

  it('drops a cleared draft project so the next open uses the remembered default', () => {
    useBoardStore.getState().setDraftProjectId('draft:backlog', 'project-other')
    useBoardStore.getState().setDraftProjectId('draft:backlog', null)
    expect(useBoardStore.getState().draftProjectId).not.toHaveProperty('draft:backlog')
  })
})

describe('loadIndex vs load', () => {
  it('loadIndex fetches card metadata without preloading conversation messages', async () => {
    const runningCard = {
      id: 'card-1',
      project_id: 'p1',
      conversation_id: 'conv-1',
      source: 'local',
      title: 'Running task',
      request: null,
      stage: 'running',
      position: 0,
      agent_kind: 'native',
      acp_agent_id: null,
      worktree_path: '/repo.worktrees/card1',
      created_at: 1,
      updated_at: 1,
      worktree_removed_at: null,
    } satisfies BoardTaskInfoResponse
    vi.mocked(api.board.listTasks).mockResolvedValueOnce([runningCard])
    const loadMessagesSpy = vi.spyOn(useConversationStore.getState(), 'loadMessages').mockResolvedValue()

    await useBoardStore.getState().loadIndex()

    expect(useBoardStore.getState().tasks).toEqual([runningCard])
    expect(useBoardStore.getState().indexLoaded).toBe(true)
    expect(useBoardStore.getState().loaded).toBe(false)
    expect(loadMessagesSpy).not.toHaveBeenCalled()
    loadMessagesSpy.mockRestore()
  })
})
