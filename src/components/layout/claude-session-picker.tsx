import './claude-session-picker.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open } from '@tauri-apps/plugin-dialog'
import { Checkbox } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { SearchField } from '@/components/yuerchu-ui/components/search-field/search-field'
import { Select } from '@/components/yuerchu-ui/components/select/select'
import { ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { FolderOpen, X } from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import { can } from '@/lib/capabilities'
import { HostedAgentGlyph } from '@/components/ui/agent-icon'
import { useRelativeTime } from '@/hooks/use-relative-time'
import { SessionFlowSurface, type SessionFlowPresentation } from './session-flow-surface'
import type { AcpAgentInfoResponse, AcpDiscoveredSessionInfoResponse, ProjectInfoResponse } from '@/types'
import { titleIfTruncated } from '@/lib/truncation'

const VISIBLE_LIMIT = 100
const ALL_PROJECTS_KEY = '__all__'

/**
 * Discovered ACP sessions on this machine, supporting single/batch import and
 * attaching an existing conversation to a session on disk.
 */
export function ClaudeSessionPicker({
  isOpen,
  onOpenChange,
  mode,
  conversationId,
  initialAgentId,
  initialFolder,
  projects,
  onOpenConversation,
  presentation = 'dialog',
}: {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  mode: 'import' | 'attach'
  /** The conversation being attached to. Only read in `attach` mode. */
  conversationId?: string | null
  /** Optional ACP agent id pre-selected by the caller (e.g. from a harness submenu). */
  initialAgentId?: string | null
  /** Optional directory scope pre-selected by the caller (e.g. active local project). */
  initialFolder?: string | null
  /** Local projects offered as quick directory filters in `import` mode. */
  projects?: ProjectInfoResponse[]
  onOpenConversation?: (conversationId: string) => void
  presentation?: SessionFlowPresentation
}) {
  const { t } = useTranslation()
  const relative = useRelativeTime()

  const [agents, setAgents] = useState<AcpAgentInfoResponse[]>([])
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [sessions, setSessions] = useState<AcpDiscoveredSessionInfoResponse[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  /** The directory the list is narrowed to. Empty means every project. */
  const [folder, setFolder] = useState('')
  /** Which row is currently importing/attaching. */
  const [busy, setBusy] = useState<string | null>(null)
  /** Active batch import progress, or `null` when idle. */
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  /** Selected session ids for batch import. */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  /** Per-row errors so one failed import in a batch never hides the rest. */
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  /** Sessions that came back as a tail rather than whole. */
  const [truncated, setTruncated] = useState<ReadonlySet<string>>(() => new Set())
  const generation = useRef(0)
  const cancelBatchRef = useRef(false)

  const localProjects = useMemo(
    () =>
      (projects ?? []).filter(
        (p): p is ProjectInfoResponse & { path: string } => p.source_type === 'local' && !!p.path,
      ),
    [projects],
  )

  const load = useCallback(async (scope: string, agentId: string | null) => {
    const mine = ++generation.current
    cancelBatchRef.current = true
    setBatchProgress(null)
    setSelectedIds(new Set())
    setSessions(null)
    setError(null)
    try {
      const listed = await api.acp.listSessions({ agent_id: agentId, cwd: scope.trim() || null })
      if (generation.current !== mine) return
      setSessions(listed)
    } catch (err) {
      if (generation.current !== mine) return
      setError(String(err))
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    const start = async () => {
      let scope = initialFolder?.trim() ?? ''
      let targetAgentId: string | null = initialAgentId ?? null
      const listedAgents = await api.acp
        .listAgents()
        .then((rows) => rows.filter((a) => a.enabled))
        .catch(() => [] as AcpAgentInfoResponse[])
      if (cancelled) return
      setAgents(listedAgents)

      if (mode === 'attach' && conversationId) {
        const record = await api.acp.getSession({ conversation_id: conversationId }).catch(() => null)
        scope = record?.cwd ?? ''
        targetAgentId = record?.agent_id ?? null
      } else if (listedAgents.length > 0) {
        const matched = targetAgentId ? listedAgents.find((a) => a.id === targetAgentId) : undefined
        const def = matched ?? listedAgents.find((a) => a.is_default) ?? listedAgents[0]
        targetAgentId = def?.id ?? null
      }
      if (cancelled) return
      setSelectedAgentId(targetAgentId)
      setQuery('')
      setRowErrors(new Map())
      setSelectedIds(new Set())
      setBatchProgress(null)
      setBusy(null)
      setFolder(scope)
      await load(scope, targetAgentId)
    }
    void start()
    return () => {
      cancelled = true
      cancelBatchRef.current = true
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++
    }
  }, [isOpen, mode, conversationId, initialAgentId, initialFolder, load])

  const { rows, hidden } = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matching = (sessions ?? []).filter(
      (s) => !needle || (s.title ?? '').toLowerCase().includes(needle) || s.cwd.toLowerCase().includes(needle),
    )
    matching.sort((a, b) => stamp(b.updated_at) - stamp(a.updated_at))
    return { rows: matching.slice(0, VISIBLE_LIMIT), hidden: Math.max(0, matching.length - VISIBLE_LIMIT) }
  }, [sessions, query])

  const importableRows = useMemo(() => (mode === 'import' ? rows.filter((s) => s.owned_by === null) : []), [mode, rows])

  const selectedVisible = useMemo(
    () => importableRows.filter((s) => selectedIds.has(s.session_id)),
    [importableRows, selectedIds],
  )

  const allSelected = importableRows.length > 0 && selectedVisible.length === importableRows.length
  const someSelected = selectedVisible.length > 0 && !allSelected

  const scopeTo = (scope: string, nextAgentId: string | null = selectedAgentId) => {
    setFolder(scope)
    setSelectedAgentId(nextAgentId)
    setRowErrors(new Map())
    setSelectedIds(new Set())
    void load(scope, nextAgentId)
  }

  const selectedAgent = useMemo(() => agents.find((a) => a.id === selectedAgentId) ?? null, [agents, selectedAgentId])

  const matchedProjectKey = useMemo(() => {
    if (!folder) return ALL_PROJECTS_KEY
    const found = localProjects.find((p) => p.path === folder)
    return found ? found.id : null
  }, [folder, localProjects])

  const browse = async () => {
    const selected = await open({ directory: true, multiple: false }).catch(() => null)
    if (typeof selected === 'string') scopeTo(selected)
  }

  const toggleRowSelection = (sessionId: string, selected: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (selected) next.add(sessionId)
      else next.delete(sessionId)
      return next
    })
  }

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(() => {
      if (!checked) return new Set()
      return new Set(importableRows.map((s) => s.session_id))
    })
  }

  const act = async (session: AcpDiscoveredSessionInfoResponse) => {
    if (busy || batchProgress) return
    const mine = generation.current
    setBusy(session.session_id)
    setRowErrors((prev) => {
      if (!prev.has(session.session_id)) return prev
      const next = new Map(prev)
      next.delete(session.session_id)
      return next
    })
    try {
      if (mode === 'attach') {
        if (!conversationId) return
        await api.acp.attachSession({
          conversation_id: conversationId,
          session_id: session.session_id,
          cwd: session.cwd,
        })
        if (generation.current !== mine) return
        onOpenChange(false)
      } else {
        const created = await api.acp.importSession({
          agent_id: selectedAgentId,
          session_id: session.session_id,
          cwd: session.cwd,
          title: session.title,
          updated_at: session.updated_at,
        })
        if (generation.current !== mine) return
        setSessions((current) =>
          (current ?? []).map((s) =>
            s.session_id === session.session_id ? { ...s, owned_by: created.conversation_id } : s,
          ),
        )
        setSelectedIds((prev) => {
          if (!prev.has(session.session_id)) return prev
          const next = new Set(prev)
          next.delete(session.session_id)
          return next
        })
        if (created.truncated) setTruncated((prior) => new Set(prior).add(session.session_id))
      }
    } catch (err) {
      if (generation.current !== mine) return
      setRowErrors((prev) => new Map(prev).set(session.session_id, String(err)))
    } finally {
      if (generation.current === mine) setBusy(null)
    }
  }

  const runBatchImport = async () => {
    if (busy || batchProgress || selectedVisible.length === 0) return
    const mine = generation.current
    const targets = [...selectedVisible]
    cancelBatchRef.current = false
    setBatchProgress({ done: 0, total: targets.length })

    for (let i = 0; i < targets.length; i++) {
      if (cancelBatchRef.current || generation.current !== mine) break
      const session = targets[i]
      setBusy(session.session_id)
      setRowErrors((prev) => {
        if (!prev.has(session.session_id)) return prev
        const next = new Map(prev)
        next.delete(session.session_id)
        return next
      })
      try {
        const created = await api.acp.importSession({
          agent_id: selectedAgentId,
          session_id: session.session_id,
          cwd: session.cwd,
          title: session.title,
          updated_at: session.updated_at,
        })
        if (generation.current !== mine) return
        setSessions((current) =>
          (current ?? []).map((s) =>
            s.session_id === session.session_id ? { ...s, owned_by: created.conversation_id } : s,
          ),
        )
        setSelectedIds((prev) => {
          const next = new Set(prev)
          next.delete(session.session_id)
          return next
        })
        if (created.truncated) setTruncated((prior) => new Set(prior).add(session.session_id))
      } catch (err) {
        if (generation.current !== mine) return
        setRowErrors((prev) => new Map(prev).set(session.session_id, String(err)))
      }
      if (generation.current === mine) {
        setBatchProgress({ done: i + 1, total: targets.length })
      }
    }

    if (generation.current === mine) {
      setBusy(null)
      setBatchProgress(null)
    }
  }

  const title = t(mode === 'attach' ? 'sessionPicker.attachHeading' : 'sessionPicker.importHeading')

  return (
    <SessionFlowSurface
      presentation={presentation}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={title}
      heading={
        <span className="m-session-picker__heading">
          <HostedAgentGlyph size={18} builtinKind={selectedAgent?.builtin_kind ?? null} />
          {title}
        </span>
      }
      description={t(mode === 'attach' ? 'sessionPicker.attachHint' : 'sessionPicker.importHint')}
      dialogFooter={
        <Button slot="close" variant="secondary">
          {t('common.close')}
        </Button>
      }
    >
      <div data-slot="claude-session-picker" className="m-session-picker">
        <div data-slot="session-picker-toolbar" className="m-session-picker__toolbar">
          {mode === 'import' && agents.length > 1 && (
            <Select
              size="sm"
              aria-label={t('sidebar.hostedSessionAgent')}
              selectedKey={selectedAgentId}
              isDisabled={batchProgress !== null}
              onSelectionChange={(key) => {
                if (typeof key === 'string') scopeTo(folder, key)
              }}
            >
              {agents.map((agent) => (
                <ListBoxItem key={agent.id} id={agent.id} textValue={agent.name}>
                  {agent.name}
                </ListBoxItem>
              ))}
            </Select>
          )}
          {mode === 'import' && localProjects.length > 0 && (
            <Select
              size="sm"
              aria-label={t('sessionPicker.projectScope')}
              selectedKey={matchedProjectKey}
              placeholder={folder ? leafOf(folder) : t('sessionPicker.allProjects')}
              isDisabled={batchProgress !== null}
              onSelectionChange={(key) => {
                if (key === ALL_PROJECTS_KEY) {
                  scopeTo('')
                } else if (typeof key === 'string') {
                  const chosen = localProjects.find((p) => p.id === key)
                  if (chosen) scopeTo(chosen.path)
                }
              }}
            >
              <ListBoxItem id={ALL_PROJECTS_KEY} textValue={t('sessionPicker.allProjects')}>
                {t('sessionPicker.allProjects')}
              </ListBoxItem>
              {localProjects.map((project) => (
                <ListBoxItem key={project.id} id={project.id} textValue={project.name}>
                  {project.name}
                </ListBoxItem>
              ))}
            </Select>
          )}
          <div className="m-session-picker__search">
            <SearchField
              aria-label={t('sessionPicker.search')}
              value={query}
              onChange={setQuery}
              placeholder={t('sessionPicker.search')}
            />
          </div>
          {can.browseForDirectory && (
            <Button
              icon={<FolderOpen />}
              variant="secondary"
              isDisabled={batchProgress !== null}
              onPress={() => void browse()}
            >
              {t('sessionPicker.folder')}
            </Button>
          )}
          {folder && (
            <TooltipTrigger>
              <Button
                icon={<X />}
                size="sm"
                variant="ghost"
                aria-label={t('sessionPicker.allProjects')}
                isDisabled={batchProgress !== null}
                onPress={() => scopeTo('')}
              />
              <Tooltip>{t('sessionPicker.allProjects')}</Tooltip>
            </TooltipTrigger>
          )}
        </div>
        {folder && (
          <p data-slot="session-picker-folder" onPointerEnter={titleIfTruncated} className="m-session-picker__folder">
            {folder}
          </p>
        )}

        {mode === 'import' && importableRows.length > 0 && (
          <div data-slot="session-picker-batch" className="m-session-picker__batch">
            <Checkbox
              isSelected={allSelected}
              isIndeterminate={someSelected}
              isDisabled={batchProgress !== null}
              onChange={toggleSelectAll}
            >
              {t('sessionPicker.selectAll', { count: importableRows.length })}
            </Checkbox>
            <div className="m-session-picker__batch-actions">
              {batchProgress ? (
                <>
                  <span className="m-session-picker__muted">
                    {t('sessionPicker.batchImporting', {
                      done: batchProgress.done,
                      total: batchProgress.total,
                    })}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      cancelBatchRef.current = true
                    }}
                  >
                    {t('sessionPicker.batchStop')}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={selectedVisible.length === 0 || busy !== null}
                  onPress={() => void runBatchImport()}
                >
                  {t('sessionPicker.batchImport', { count: selectedVisible.length })}
                </Button>
              )}
            </div>
          </div>
        )}

        <div
          data-slot="session-picker-list"
          role="status"
          aria-live="polite"
          aria-busy={sessions === null}
          className="m-session-picker__list"
        >
          {error ? (
            <div data-slot="session-picker-error" className="m-session-picker__error">
              <p data-slot="session-picker-error-message" role="alert" className="m-session-picker__error-message">
                {error}
              </p>
              <Button size="sm" variant="secondary" onPress={() => void load(folder, selectedAgentId)}>
                {t('sessionPicker.retry')}
              </Button>
            </div>
          ) : sessions === null ? (
            <div data-slot="session-picker-loading" className="m-session-picker__loading">
              <Spinner />
              <span data-slot="session-picker-loading-label" className="m-session-picker__muted">
                {t('sessionPicker.loading')}
              </span>
            </div>
          ) : rows.length === 0 ? (
            <p data-slot="session-picker-empty" className="m-session-picker__empty">
              {t('sessionPicker.empty')}
            </p>
          ) : (
            <ul
              data-slot="session-picker-rows"
              aria-label={t('sessionPicker.listLabel')}
              className="m-session-picker__rows"
            >
              {rows.map((session) => (
                <SessionRow
                  key={session.session_id}
                  session={session}
                  mode={mode}
                  conversationId={conversationId ?? null}
                  selected={selectedIds.has(session.session_id)}
                  onToggleSelect={(checked) => toggleRowSelection(session.session_id, checked)}
                  busy={busy === session.session_id}
                  disabled={busy !== null || batchProgress !== null}
                  error={rowErrors.get(session.session_id) ?? null}
                  truncated={truncated.has(session.session_id)}
                  when={stamp(session.updated_at) > 0 ? relative(stamp(session.updated_at)) : null}
                  onAct={() => void act(session)}
                  onOpen={() => {
                    if (!session.owned_by) return
                    onOpenConversation?.(session.owned_by)
                    onOpenChange(false)
                  }}
                />
              ))}
              {hidden > 0 && (
                <li data-slot="session-picker-more" className="m-session-picker__more">
                  {t('sessionPicker.more', { count: hidden })}
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
    </SessionFlowSurface>
  )
}

function SessionRow({
  session,
  mode,
  conversationId,
  selected,
  onToggleSelect,
  busy,
  disabled,
  error,
  truncated,
  when,
  onAct,
  onOpen,
}: {
  session: AcpDiscoveredSessionInfoResponse
  mode: 'import' | 'attach'
  conversationId: string | null
  selected: boolean
  onToggleSelect: (selected: boolean) => void
  busy: boolean
  disabled: boolean
  error: string | null
  truncated: boolean
  when: string | null
  onAct: () => void
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const mine = session.owned_by !== null && session.owned_by === conversationId
  const taken = session.owned_by !== null && !mine
  const title = session.title?.trim() || leafOf(session.cwd)

  return (
    <li data-slot="session-row" aria-busy={busy} className="m-session-picker__row">
      {mode === 'import' && !taken && !mine && (
        <Checkbox
          aria-label={t('sessionPicker.selectRow', { title })}
          isSelected={selected}
          isDisabled={disabled}
          onChange={onToggleSelect}
        />
      )}
      <div data-slot="session-row-body" className="m-session-picker__row-body">
        <p data-slot="session-title" onPointerEnter={titleIfTruncated} className="m-session-picker__row-title">
          {title}
        </p>
        <p data-slot="session-row-path" onPointerEnter={titleIfTruncated} className="m-session-picker__row-path">
          {session.cwd}
          {when && ` · ${when}`}
        </p>
        {error && (
          <p data-slot="session-row-error" role="alert" className="m-session-picker__row-note" data-tone="danger">
            {error}
          </p>
        )}
        {truncated && (
          <p data-slot="session-row-truncated" className="m-session-picker__row-note" data-tone="warning">
            {t('sessionPicker.truncated')}
          </p>
        )}
      </div>
      {mine ? (
        <span data-slot="session-row-current" className="m-session-picker__row-status">
          {t('sessionPicker.current')}
        </span>
      ) : taken && mode === 'attach' ? (
        <span data-slot="session-row-taken" className="m-session-picker__row-status">
          {t('sessionPicker.taken')}
        </span>
      ) : taken ? (
        <Button size="sm" variant="secondary" onPress={onOpen}>
          {t('sessionPicker.alreadyImported')}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onPress={onAct} isDisabled={disabled}>
          {busy && (
            <span data-slot="session-row-spinner" aria-hidden>
              <Spinner size="sm" />
            </span>
          )}
          {t(mode === 'attach' ? 'sessionPicker.attach' : 'sessionPicker.import')}
        </Button>
      )}
    </li>
  )
}

function stamp(iso: string | null): number {
  if (!iso) return 0
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? 0 : parsed
}

function leafOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}
