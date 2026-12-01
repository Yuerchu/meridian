import './ime-settings.css'
import { Checkbox, CheckboxGroup } from '@/components/yuerchu-ui/components/checkbox/checkbox'
import { Switch } from '@/components/yuerchu-ui/components/switch/switch'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open } from '@tauri-apps/plugin-dialog'
import { Spinner } from '@/components/yuerchu-ui/components/spinner/spinner'
import { TextArea } from '@/components/yuerchu-ui/components/text-area/text-area'
import { Alert } from '@/components/yuerchu-ui/components/alert/alert'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Bin } from '@keyline-icons/react/two-tone'

import { api } from '@/api'
import { can } from '@/lib/capabilities'
import { useConfirm } from '@/hooks/use-confirm'
import { usePlatform } from '@/hooks/use-platform'
import { useTemporaryFlag } from '@/hooks/use-temporary-flag'
import type {
  AndroidImeStatusInfoResponse,
  ImeConfigInfoResponse,
  ImeDictionaryImportReportResponse,
  ImeDictionaryStagedInfoResponse,
  ImeDictionaryInfoResponse,
  ImeDictionaryState,
  ImePunctuation,
  ImeScheme,
  ImeStatusInfoResponse,
} from '@/types'
import { ListBoxItem } from '@/components/yuerchu-ui/components/listbox/listbox'
import { Select } from '@/components/yuerchu-ui/components/select/select'
import { SettingsGroup, SettingsRow } from '@/components/yuerchu-ui/components/settings-list/settings-list'
import { SettingsHeader, SettingsPane, SettingsSkeleton } from './primitives'
import { useSettingsDirtyRegistration } from './dirty-guard'
import { ImeLearningSection } from './ime-learning-section'
import { ImeLmSection } from './ime-lm-section'
import { useSystemNoticeStore } from '@/stores/system-notice-store'
import { titleIfTruncated } from '@/lib/truncation'

/** Mirrors `HostConfig::default()`; only used until the first load lands. */
const DEFAULTS: ImeConfigInfoResponse = {
  scheme: 'pinyin',
  page_size: 5,
  punctuation: 'full_width',
  learning: true,
  private_apps: [],
  debug_log: false,
  context_apps: [],
  prediction: true,
  haptic_feedback: true,
  key_preview: true,
  keyboard_height_percent: 100,
  long_press_ms: 300,
}

const KEYBOARD_HEIGHT_OPTIONS = ['90', '100', '112'] as const
const LONG_PRESS_OPTIONS = ['200', '300', '400'] as const

/** One executable name per line, blanks dropped. */
function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const PAGE_SIZES = ['3', '4', '5', '6', '7', '8', '9'] as const

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${n} B`
}

/**
 * The input method. On Windows a text service and the host process behind
 * it; on Android the keyboard in this same APK. Configuration, dictionaries,
 * models and memory hints are the same files on both; the status block and
 * its actions are each platform's own.
 *
 * Three things on this page are decisions the rest of the app never makes.
 * Registration is machine-wide and needs one elevation prompt, so it is a
 * button and not a switch. Whether the profile is on for *this user* is a
 * per-user setting TSF lets an ordinary process flip, so that one is a switch.
 * And the host is a process that belongs to the login session, not to this
 * window: starting it here is a convenience, stopping it is a debugging aid,
 * and closing Meridian does neither.
 */
export function ImeSettings() {
  const { t } = useTranslation()
  const platform = usePlatform()
  const android = platform === 'android'
  const { confirm, confirmDialog } = useConfirm()
  const [status, setStatus] = useState<ImeStatusInfoResponse | null>(null)
  const [androidStatus, setAndroidStatus] = useState<AndroidImeStatusInfoResponse | null>(null)
  const [config, setConfig] = useState<ImeConfigInfoResponse>(DEFAULTS)
  const [dictionaries, setDictionaries] = useState<ImeDictionaryInfoResponse[]>([])
  const [privateAppsInput, setPrivateAppsInput] = useState('')
  const [contextAppsInput, setContextAppsInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, markSaved] = useTemporaryFlag()
  const [busy, setBusy] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [reports, setReports] = useState<ImeDictionaryImportReportResponse[]>([])
  // A zip holding several root dictionaries, waiting for the person to choose.
  const [staged, setStaged] = useState<ImeDictionaryStagedInfoResponse | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [savedDraft, setSavedDraft] = useState<string | null>(null)
  const draft = JSON.stringify({ ...config, private_apps: privateAppsInput, context_apps: contextAppsInput })
  const dirty = loaded && draft !== savedDraft
  useSettingsDirtyRegistration('ime', 'ime-config', dirty)

  const adoptConfig = (cfg: ImeConfigInfoResponse) => {
    const apps = cfg.private_apps.join('\n')
    const contextApps = cfg.context_apps.join('\n')
    setConfig(cfg)
    setPrivateAppsInput(apps)
    setContextAppsInput(contextApps)
    setSavedDraft(JSON.stringify({ ...cfg, private_apps: apps, context_apps: contextApps }))
  }

  // Each platform has its own status; neither command exists on the other.
  const refreshStatus = useCallback(async (onAndroid: boolean) => {
    if (onAndroid) setAndroidStatus(await api.ime.getAndroidStatus())
    else setStatus(await api.ime.getStatus())
  }, [])

  const loadData = useCallback(
    async (onAndroid: boolean) => {
      setLoadError(null)
      try {
        const [, cfg, dicts] = await Promise.all([
          refreshStatus(onAndroid),
          api.ime.getConfig(),
          api.ime.listDictionaries(),
        ])
        adoptConfig(cfg)
        setDictionaries(dicts)
        setLoaded(true)
      } catch (err) {
        setLoadError(String(err))
      } finally {
        setLoading(false)
      }
    },
    [refreshStatus],
  )

  // The platform arrives asynchronously, and which status to ask for depends on it.
  useEffect(() => {
    if (platform !== null) void loadData(android)
  }, [platform, android, loadData])

  // A dictionary upgrade running in the background reports through the
  // inbox; each change it reports may be a row here moving from "upgrading"
  // to ready (or failed), so the list is read again. Only the list: the
  // config form may be holding an unsaved draft.
  const notices = useSystemNoticeStore((st) => st.notices)
  useEffect(() => {
    if (notices.length === 0) return
    api.ime
      .listDictionaries()
      .then(setDictionaries)
      .catch(() => {
        // The next change, or the next visit, reads it again.
      })
  }, [notices])

  // Polled: on Android the person leaves for the system's keyboard settings
  // and comes back, and the page should say what changed without a reload.
  useEffect(() => {
    if (platform === null) return
    const interval = setInterval(async () => {
      try {
        await refreshStatus(android)
      } catch {
        // Polling failures are not worth a banner: the next tick will say.
      }
    }, 3000)
    return () => clearInterval(interval)
  }, [platform, android, refreshStatus])

  const handleSave = async () => {
    setError(null)
    setSaving(true)
    try {
      const next = await api.ime.setConfig({
        ...config,
        private_apps: splitLines(privateAppsInput),
        context_apps: splitLines(contextAppsInput),
      })
      adoptConfig(next)
      markSaved()
    } catch (err) {
      setError(String(err))
    } finally {
      setSaving(false)
    }
  }

  const run = async (what: string, action: () => Promise<ImeStatusInfoResponse>) => {
    setError(null)
    setBusy(what)
    try {
      setStatus(await action())
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(null)
    }
  }

  const importRoots = async (stagingId: string, roots: string[]) => {
    const result = await api.ime.importDictionaries({ staging_id: stagingId, roots, license: null })
    setReports(result)
    setDictionaries(await api.ime.listDictionaries())
  }

  // A `.dict.yaml` imports at once; a zip is looked into first, and when it
  // holds more than one root dictionary the person chooses (rime-ice's holds
  // an English table and a radical table beside the Chinese one).
  const handleImport = async () => {
    setError(null)
    // Android's picker filters by MIME type, and a .dict.yaml has none it knows.
    const file = await open({
      multiple: false,
      directory: false,
      ...(android ? {} : { filters: [{ name: 'Rime / Meridian', extensions: ['yaml', 'mdict', 'zip'] }] }),
    })
    if (!file) return
    setImporting(true)
    setReports([])
    setStaged(null)
    try {
      const found = await api.ime.stageDictionary({ path: file })
      if (found.roots.length === 1) {
        await importRoots(found.staging_id, [found.roots[0].path])
      } else {
        setStaged(found)
        setChosen(found.roots.length > 0 ? [found.roots[0].path] : [])
      }
    } catch (err) {
      setError(String(err))
    } finally {
      setImporting(false)
    }
  }

  // What is staged lives in the backend, unpacked on disk; closing the chooser
  // or leaving the page hands it back rather than leaving it for the next
  // start's sweep. A failure is left to that sweep.
  const stagedId = useRef<string | null>(null)
  useEffect(() => {
    stagedId.current = staged?.staging_id ?? null
  }, [staged])
  useEffect(
    () => () => {
      if (stagedId.current)
        void api.ime.cancelDictionaryStaging({ staging_id: stagedId.current }).catch(() => undefined)
    },
    [],
  )
  const handleCancelStaged = () => {
    if (!staged) return
    setStaged(null)
    void api.ime.cancelDictionaryStaging({ staging_id: staged.staging_id }).catch(() => undefined)
  }

  const handleImportChosen = async () => {
    if (!staged) return
    setError(null)
    setImporting(true)
    try {
      await importRoots(staged.staging_id, chosen)
      setStaged(null)
    } catch (err) {
      setError(String(err))
    } finally {
      setImporting(false)
    }
  }

  const handleDownload = async () => {
    setError(null)
    setDownloading(true)
    setReports([])
    try {
      setReports(await api.ime.importRimeIce())
      setDictionaries(await api.ime.listDictionaries())
    } catch (err) {
      setError(String(err))
    } finally {
      setDownloading(false)
    }
  }

  const handleToggleDictionary = async (file: string, enabled: boolean) => {
    setError(null)
    try {
      setDictionaries(await api.ime.setDictionaryEnabled({ file, enabled }))
    } catch (err) {
      setError(String(err))
    }
  }

  const handleRemoveDictionary = async (dict: ImeDictionaryInfoResponse) => {
    if (
      !(await confirm({
        description: t('settings.ime.removeConfirm', { name: dict.name }),
        tone: 'danger',
        confirmLabel: t('common.delete'),
      }))
    )
      return
    setError(null)
    try {
      setDictionaries(await api.ime.deleteDictionary({ file: dict.file }))
    } catch (err) {
      setError(String(err))
    }
  }

  if (loading) return <SettingsSkeleton />
  if (!loaded) {
    return (
      <SettingsPane>
        <SettingsHeader title={t('settings.ime.title')} subtitle={t('settings.ime.subtitle')} />
        <Alert
          tone="danger"
          shouldAnnounce
          heading={t('settings.ime.loadError')}
          actions={
            <Button
              size="sm"
              variant="secondary"

              onPress={() => {
                setLoading(true)
                void loadData(android)
              }}
            >
              {t('settings.ime.retry')}
            </Button>
          }
        >
          {loadError}
        </Alert>
      </SettingsPane>
    )
  }

  const registered = status?.registered_x64 ?? false
  const hostRunning = status?.host_running ?? false

  return (
    <SettingsPane>
      <SettingsHeader
        title={t('settings.ime.title')}
        subtitle={t(android ? 'settings.ime.subtitleAndroid' : 'settings.ime.subtitle')}
      />

      {android && androidStatus && (
        <div className="m-ime__status">
          <p className="m-ime__status-title">
            {/* Decoration: the state is spelled out beside it. */}
            <span
              data-slot="ime-status-dot"
              data-on={androidStatus.current || undefined}
              aria-hidden
              className="m-ime__dot"
            />
            {!androidStatus.enabled
              ? t('settings.ime.android.notEnabled')
              : androidStatus.current
                ? t('settings.ime.android.current')
                : t('settings.ime.android.enabledNotCurrent')}
          </p>
          {/* Only when there is a button below to take them there. */}
          {!androidStatus.current && <p className="m-ime__hint">{t('settings.ime.android.statusHint')}</p>}
          <p className="m-ime__path">{androidStatus.data_dir}</p>
        </div>
      )}

      {android && androidStatus && !androidStatus.current && (
        <div data-slot="ime-android-actions" className="m-ime__actions">
          {!androidStatus.enabled ? (
            <Button variant="primary" onPress={() => api.ime.openAndroidSettings().catch((e) => setError(String(e)))}>
              {t('settings.ime.android.openSettings')}
            </Button>
          ) : (
            <Button variant="primary" onPress={() => api.ime.openAndroidPicker().catch((e) => setError(String(e)))}>
              {t('settings.ime.android.showPicker')}
            </Button>
          )}
        </div>
      )}

      {!android && status && (
        <div className="m-ime__status">
          <p className="m-ime__status-title">
            {/* Decoration: the state is spelled out beside it. */}
            <span
              data-slot="ime-status-dot"
              data-on={(registered && hostRunning) || undefined}
              aria-hidden
              className="m-ime__dot"
            />
            {!status.installed
              ? t('settings.ime.notInstalled')
              : !registered
                ? t('settings.ime.notRegistered')
                : hostRunning
                  ? t('settings.ime.hostRunning')
                  : t('settings.ime.hostStopped')}
          </p>
          <p className="m-ime__hint">
            {registered && (
              <span data-slot="ime-status-arch">
                {status.registered_x86 ? t('settings.ime.registeredBoth') : t('settings.ime.registeredX64Only')}
              </span>
            )}
            {hostRunning && (
              <span data-slot="ime-status-host">
                {' · '}
                {t('settings.ime.hostDetail', {
                  version: status.host_version ?? '?',
                  count: status.sessions,
                })}
                {!status.protocol_compatible && ` · ${t('settings.ime.protocolMismatch')}`}
              </span>
            )}
          </p>
          <p className="m-ime__path">{status.data_dir}</p>
        </div>
      )}

      {!android && (
        <>
          <div data-slot="ime-actions" className="m-ime__actions">
            <Button
              variant={registered ? 'secondary' : 'primary'}
              isDisabled={!status?.installed || busy !== null}
              isPending={busy === 'register'}
              onPress={() => run('register', api.ime.register)}
            >
              {registered ? t('settings.ime.reregister') : t('settings.ime.register')}
            </Button>
            {hostRunning ? (
              <Button
                variant="destructive"
                isDisabled={busy !== null}
                isPending={busy === 'stop'}
                onPress={() => run('stop', api.ime.stopHost)}
              >
                {t('settings.ime.stopHost')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                isDisabled={!status?.installed || busy !== null}
                isPending={busy === 'start'}
                onPress={() => run('start', api.ime.startHost)}
              >
                {t('settings.ime.startHost')}
              </Button>
            )}
          </div>
          <p data-slot="ime-register-hint" className="m-ime__hint">
            {t('settings.ime.registerHint')}
          </p>

          <div data-slot="ime-enable">
            <SettingsGroup>
              <SettingsRow
                label={t('settings.ime.enableForUser')}
                description={<span data-slot="ime-enable-hint">{t('settings.ime.enableForUserHint')}</span>}
              >
                <Switch
                  isSelected={status?.enabled_for_user ?? false}
                  isDisabled={!registered || busy !== null}
                  onChange={(selected) => run('profile', () => api.ime.setProfileEnabled({ enabled: selected }))}
                />
              </SettingsRow>
            </SettingsGroup>
          </div>
        </>
      )}

      <div data-slot="ime-config">
        <SettingsGroup
          description={
            <span data-slot="ime-scheme-hint">
              {t(android ? 'settings.ime.schemeHintAndroid' : 'settings.ime.schemeHint')}
            </span>
          }
        >
          {!android && (
            <SettingsRow label={t('settings.ime.scheme')}>
              <div className="m-ime__select">
                <Select
                  selectedKey={config.scheme}
                  onSelectionChange={(key) =>
                    typeof key === 'string' && setConfig({ ...config, scheme: key as ImeScheme })
                  }
                >
                  <ListBoxItem id="pinyin" textValue={t('settings.ime.scheme.pinyin')}>
                    {t('settings.ime.scheme.pinyin')}
                  </ListBoxItem>
                  <ListBoxItem id="zhuyin" textValue={t('settings.ime.scheme.zhuyin')}>
                    {t('settings.ime.scheme.zhuyin')}
                  </ListBoxItem>
                  {/* The grid is a touch layout a physical keyboard cannot type, and
                      this select is Windows' (on Android the keyboard's layer picks
                      the scheme). Listed only when a config already names it, so
                      the select has something to show. */}
                  {config.scheme === 'grid' && (
                    <ListBoxItem id="grid" textValue={t('settings.ime.scheme.grid')}>
                      {t('settings.ime.scheme.grid')}
                    </ListBoxItem>
                  )}
                </Select>
              </div>
            </SettingsRow>
          )}
          {/* The Windows candidate window's numbered page. The touch keyboard
              has none: it scrolls one row and opens a grid of the lot. */}
          {!android && (
            <SettingsRow label={t('settings.ime.pageSize')}>
              <div className="m-ime__select">
                <Select
                  selectedKey={String(config.page_size)}
                  onSelectionChange={(key) =>
                    typeof key === 'string' && setConfig({ ...config, page_size: Number(key) })
                  }
                >
                  {PAGE_SIZES.map((v) => (
                    <ListBoxItem key={v} id={v} textValue={v}>
                      {v}
                    </ListBoxItem>
                  ))}
                </Select>
              </div>
            </SettingsRow>
          )}
          <SettingsRow label={t('settings.ime.punctuation')}>
            <div className="m-ime__select">
              <Select
                selectedKey={config.punctuation}
                onSelectionChange={(key) =>
                  typeof key === 'string' && setConfig({ ...config, punctuation: key as ImePunctuation })
                }
              >
                <ListBoxItem id="full_width" textValue={t('settings.ime.punctuation.fullWidth')}>
                  {t('settings.ime.punctuation.fullWidth')}
                </ListBoxItem>
                <ListBoxItem id="half_width" textValue={t('settings.ime.punctuation.halfWidth')}>
                  {t('settings.ime.punctuation.halfWidth')}
                </ListBoxItem>
              </Select>
            </div>
          </SettingsRow>
          {android && (
            <>
              <SettingsRow label={t('settings.ime.hapticFeedback')} description={t('settings.ime.hapticFeedbackHint')}>
                <Switch
                  isSelected={config.haptic_feedback}
                  onChange={(selected) => setConfig({ ...config, haptic_feedback: selected })}
                />
              </SettingsRow>
              <SettingsRow label={t('settings.ime.keyPreview')} description={t('settings.ime.keyPreviewHint')}>
                <Switch
                  isSelected={config.key_preview}
                  onChange={(selected) => setConfig({ ...config, key_preview: selected })}
                />
              </SettingsRow>
              <SettingsRow label={t('settings.ime.keyboardHeight')}>
                <div className="m-ime__select">
                  <Select
                    selectedKey={String(
                      KEYBOARD_HEIGHT_OPTIONS.includes(
                        String(config.keyboard_height_percent) as (typeof KEYBOARD_HEIGHT_OPTIONS)[number],
                      )
                        ? config.keyboard_height_percent
                        : 100,
                    )}
                    onSelectionChange={(key) =>
                      typeof key === 'string' && setConfig({ ...config, keyboard_height_percent: Number(key) })
                    }
                  >
                    <ListBoxItem id="90" textValue={t('settings.ime.keyboardHeight.compact')}>
                      {t('settings.ime.keyboardHeight.compact')}
                    </ListBoxItem>
                    <ListBoxItem id="100" textValue={t('settings.ime.keyboardHeight.standard')}>
                      {t('settings.ime.keyboardHeight.standard')}
                    </ListBoxItem>
                    <ListBoxItem id="112" textValue={t('settings.ime.keyboardHeight.tall')}>
                      {t('settings.ime.keyboardHeight.tall')}
                    </ListBoxItem>
                  </Select>
                </div>
              </SettingsRow>
              <SettingsRow label={t('settings.ime.longPressDelay')}>
                <div className="m-ime__select">
                  <Select
                    selectedKey={String(
                      LONG_PRESS_OPTIONS.includes(String(config.long_press_ms) as (typeof LONG_PRESS_OPTIONS)[number])
                        ? config.long_press_ms
                        : 300,
                    )}
                    onSelectionChange={(key) =>
                      typeof key === 'string' && setConfig({ ...config, long_press_ms: Number(key) })
                    }
                  >
                    {LONG_PRESS_OPTIONS.map((v) => (
                      <ListBoxItem key={v} id={v} textValue={`${v} ms`}>
                        {`${v} ms`}
                      </ListBoxItem>
                    ))}
                  </Select>
                </div>
              </SettingsRow>
            </>
          )}
        </SettingsGroup>
      </div>

      <div data-slot="ime-learning">
        <SettingsGroup>
          <SettingsRow
            label={t('settings.ime.learning')}
            description={<span data-slot="ime-learning-hint">{t('settings.ime.learningHint')}</span>}
          >
            <Switch
              isSelected={config.learning}
              onChange={(selected) => setConfig({ ...config, learning: selected })}
            />
          </SettingsRow>
        </SettingsGroup>
      </div>

      <ImeLearningSection />

      <SettingsGroup>
        <div data-slot="ime-prediction" className="m-ime__group-rows">
          <SettingsRow
            label={t('settings.ime.prediction')}
            description={
              <span data-slot="ime-prediction-hint">
                {t(android ? 'settings.ime.predictionHintAndroid' : 'settings.ime.predictionHint')}
              </span>
            }
          >
            <Switch
              isSelected={config.prediction}
              onChange={(selected) => setConfig({ ...config, prediction: selected })}
            />
          </SettingsRow>
        </div>

        <SettingsRow
          layout="stacked"
          label={t(android ? 'settings.ime.privateAppsAndroid' : 'settings.ime.privateApps')}
          description={t(android ? 'settings.ime.privateAppsHintAndroid' : 'settings.ime.privateAppsHint')}
        >
          <TextArea
            name="imePrivateApps"
            rows={3}
            value={privateAppsInput}
            onChange={setPrivateAppsInput}
            placeholder={android ? 'com.kunzisoft.keepass.free\ncom.x8bit.bitwarden' : 'KeePass.exe\n1Password.exe'}
          />
        </SettingsRow>

        <SettingsRow
          layout="stacked"
          label={t('settings.ime.contextApps')}
          description={t(android ? 'settings.ime.contextAppsHintAndroid' : 'settings.ime.contextAppsHint')}
        >
          <TextArea
            name="imeContextApps"
            rows={2}
            value={contextAppsInput}
            onChange={setContextAppsInput}
            placeholder={android ? 'com.android.notes' : 'Notepad.exe'}
          />
        </SettingsRow>

        <SettingsRow label={t('settings.ime.debugLog')}>
          <Switch
            isSelected={config.debug_log}
            onChange={(selected) => setConfig({ ...config, debug_log: selected })}
          />
        </SettingsRow>
      </SettingsGroup>

      {error && (
        <Alert data-slot="ime-error" tone="danger" shouldAnnounce>
          {error}
        </Alert>
      )}

      <div data-slot="ime-save" className="m-ime__save">
        <Button variant="secondary" onPress={handleSave} isDisabled={saving || !dirty}>
          {saved ? t('common.saved') : t('common.save')}
        </Button>
        {saved && (
          <span data-slot="ime-saved" role="status" className="m-ime__saved">
            {t('common.saved')}
          </span>
        )}
      </div>

      <div data-slot="ime-dictionaries" className="m-ime__stack">
        <div data-slot="ime-dictionaries-head" className="m-ime__dict-head">
          <p data-slot="ime-dictionaries-label" className="m-ime__label">
            {t('settings.ime.dictionaries')}
          </p>
          {can.importFromDisk && (
            <div data-slot="ime-dictionaries-actions" className="m-ime__actions">
              <Button
                size="sm"
                variant="secondary"
                onPress={handleDownload}
                isDisabled={importing || downloading}
                isPending={downloading}
              >
                {t('settings.ime.downloadRimeIce')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onPress={handleImport}
                isDisabled={importing || downloading}
                isPending={importing}
              >
                {t('settings.ime.importDictionary')}
              </Button>
            </div>
          )}
        </div>
        {downloading && (
          <div data-slot="ime-downloading" role="status" className="m-ime__busy">
            <span aria-hidden>
              <Spinner size="sm" />
            </span>
            {t('settings.ime.downloading')}
          </div>
        )}
        {staged && (
          <div className="m-ime__staged">
            <CheckboxGroup
              label={t('settings.ime.chooseRoots', { count: staged.roots.length })}
              value={chosen}
              onChange={setChosen}
            >
              {staged.roots.map((root) => (
                <Checkbox key={root.path} value={root.path}>
                  <span className="m-ime__root">
                    {root.name ?? root.path}
                    <span className="m-ime__root-path">
                      {' · '}
                      {root.path}
                      {root.imports > 0 && ` · ${t('settings.ime.rootImports', { count: root.imports })}`}
                    </span>
                  </span>
                </Checkbox>
              ))}
            </CheckboxGroup>
            <div className="m-ime__actions">
              <Button
                size="sm"
                variant="primary"
                onPress={handleImportChosen}
                isDisabled={chosen.length === 0 || importing}
                isPending={importing}
              >
                {t('settings.ime.importChosen')}
              </Button>
              <Button size="sm" variant="secondary" onPress={handleCancelStaged} isDisabled={importing}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}
        {importing && (
          <div data-slot="ime-importing" role="status" className="m-ime__busy">
            <span aria-hidden>
              <Spinner size="sm" />
            </span>
            {t('settings.ime.importing')}
          </div>
        )}
        {reports.map((report) => (
          <Alert
            shouldAnnounce
            key={report.file}
            tone={report.accepted > 0 ? 'success' : 'warning'}
            heading={
              <>
                {report.cache_hit
                  ? t('settings.ime.importCached', { name: report.name })
                  : t('settings.ime.importDone', { name: report.name, count: report.accepted })}
              </>
            }
          >
            {report.notes.map((note, index) => (
              // One note per line. Notes may repeat and are never reordered, so the index is the key.
              <p key={index}>{note}</p>
            ))}
          </Alert>
        ))}
        {dictionaries.length === 0 ? (
          <p data-slot="ime-dictionaries-empty" className="m-ime__hint">
            {t('settings.ime.dictionariesEmpty')}
          </p>
        ) : (
          <SettingsGroup>
            {dictionaries.map((dict) => (
              <SettingsRow
                key={dict.file}
                label={
                  <span className="m-ime__dict-name" onPointerEnter={titleIfTruncated}>
                    {dict.name}
                  </span>
                }
                description={
                  <span className="m-ime__dict-meta">
                    <span>
                      {t('settings.ime.dictionaryDetail', {
                        count: dict.entries,
                        size:
                          dict.size_bytes === null
                            ? t('settings.ime.dictionarySizeUnknown')
                            : formatBytes(dict.size_bytes),
                        license: dict.license,
                      })}
                    </span>
                    <DictionaryStateLine state={dict.state} />
                  </span>
                }
              >
                <span className="m-ime__dict-actions">
                  <Switch
                    aria-label={t('settings.ime.dictionaryEnabled', { name: dict.name })}
                    isSelected={dict.enabled}
                    onChange={(selected) => handleToggleDictionary(dict.file, selected)}
                  />
                  <TooltipTrigger>
                    <Button
                      icon={<Bin />}
                      size="sm"
                      variant="ghost"
                      aria-label={t('settings.ime.removeDictionary', { name: dict.name })}
                      onPress={() => handleRemoveDictionary(dict)}
                    />
                    <Tooltip>{t('settings.ime.removeDictionary', { name: dict.name })}</Tooltip>
                  </TooltipTrigger>
                </span>
              </SettingsRow>
            ))}
          </SettingsGroup>
        )}
        <p data-slot="ime-dictionaries-hint" className="m-ime__hint">
          {t('settings.ime.dictionariesHint')}
        </p>
      </div>

      <ImeLmSection canImport={!android} />

      <p data-slot="ime-limitations" className="m-ime__hint">
        {t(android ? 'settings.ime.limitationsAndroid' : 'settings.ime.limitations')}
      </p>

      {confirmDialog}
    </SettingsPane>
  )
}

/**
 * Why the keyboard cannot use a dictionary, when it cannot. Nothing for one it
 * can. The reader's own error text appears only for a damaged file — for the
 * others the reason is the state itself, said in words.
 */
function DictionaryStateLine({ state }: { state: ImeDictionaryState }) {
  const { t } = useTranslation()
  if (state.kind === 'ready') return null
  if (state.kind === 'upgrading') {
    return (
      <div data-slot="ime-dictionary-state" role="status" className="m-ime__busy">
        <span aria-hidden>
          <Spinner size="sm" />
        </span>
        {t('settings.ime.dictionaryUpgrading')}
      </div>
    )
  }
  const message =
    state.kind === 'needs_upgrade'
      ? t('settings.ime.dictionaryNeedsUpgrade')
      : state.kind === 'too_new'
        ? t('settings.ime.dictionaryTooNew')
        : t('settings.ime.dictionaryUnreadable', { error: state.error })
  return (
    <p data-slot="ime-dictionary-state" role="alert" className="m-ime__danger">
      {message}
    </p>
  )
}
