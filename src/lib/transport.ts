import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event'
import { parseAppEventPayload, type AppEventChannel, type AppEventPayloadMap } from '@/lib/app-event'
import { assertInvokeResponse } from '@/lib/invoke-response-schema'

/**
 * How the frontend reaches a backend, wherever that backend is.
 *
 * Everything above this file was written against Tauri's `invoke` and `listen`
 * and does not need to know there is now a second answer. `api.ts` imports
 * these two names instead of the ones from `@tauri-apps`, and all methods
 * below it are untouched.
 *
 * The signatures deliberately match Tauri's, including `listen` handing the
 * handler an object with a `payload` rather than the payload itself. Matching a
 * shape nobody likes is worth more than improving it here: the alternative is
 * touching every call site, and every call site touched is a chance to change
 * behaviour while claiming to change transport.
 */
export interface Transport {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>
  listen<T>(channel: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn>
}

/**
 * Commands that always run on the device the user is holding, even when
 * everything else is being answered by a desktop across the room.
 *
 * These are about *this* hardware: the keyboard inset, the storage grant, the
 * camera, the fonts this WebView can paint, and where this device keeps its
 * own secrets. Sending them to the host would answer a question nobody asked —
 * the host's keyboard is not up, the host's camera is not the one being
 * pointed at a receipt, and a Windows family name is useless on a phone.
 *
 * The server refuses them too (`local` in the command table), so this is not a
 * security boundary; it is the difference between "refused" and "answered by
 * the right machine".
 */
const LOCAL_COMMANDS = new Set([
  'get_platform',
  'get_window_insets',
  'list_system_fonts',
  'get_manage_storage_status',
  'open_manage_storage_settings',
  'get_android_permissions',
  'open_android_permission_settings',
  'start_media_projection',
  'stop_media_projection',
  'start_shizuku_authorization',
  'test_root_access',
  'set_phone_use_config',
  'select_saf_directory',
  'list_saf_roots',
  'delete_saf_root',
  'select_camera_photo',
  'select_gallery_image',
  'resolve_file_name',
  'stop_voice_prewarm',
  'start_voice_recording',
  'stop_voice_recording',
  'cancel_voice_recording',
  // This device's own keychain. The remote token itself is in there, so
  // sending these away would be circular as well as wrong.
  'get_secret',
  'set_secret',
  'delete_secret',
  // This device's own encrypted SQLCipher vault & lock screen (#57).
  'get_vault_status',
  'read_vault_recovery_key',
  'complete_vault_recovery_backup',
  'export_vault_database',
  'close_vault_session',
  'open_vault_with_passphrase',
  'open_vault_with_biometric',
  'set_vault_passphrase',
  'update_vault_passphrase',
  'delete_vault_passphrase',
  'set_vault_biometric',
  'delete_vault_biometric',
  'update_vault_lock_policy',
  'restore_vault_with_recovery_key',
  'test_vault_database',
  'export_vault_database_with_recovery_key',
])

/** Channels emitted by this device rather than by whatever it is connected to. */
const LOCAL_CHANNELS = new Set([
  'insets-changed',
  'emoji-embedder-updated',
  'acp-terminal-auth',
  'voice-peak',
  'vault-state-changed',
])

/** Every channel the current desktop protocol can put on the remote socket. */
const REMOTE_CHANNELS = new Set([
  'acp-auth-required',
  'background-tasks-updated',
  'chat-stream',
  'compact-done',
  'compact-start',
  'conversation-updated',
  'plan-review-requested',
  'plan-review-updated',
  'queue-updated',
  'user-command',
  'voice-model-download',
  'voice-model-download-done',
])

/** Where the remote token lives on the client. */
const TOKEN_SECRET = 'REMOTE_TOKEN'

export const tauriTransport: Transport = {
  invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    const value: unknown = args === undefined ? await tauriInvoke<unknown>(cmd) : await tauriInvoke<unknown>(cmd, args)
    assertInvokeResponse<T>(cmd, args, value)
    return value
  },
  listen: (channel, handler) => tauriListen(channel, handler),
}

/** Where a remote client is pointed, and whether it is pointed anywhere. */
export interface RemoteConfig {
  host: string
  port: number
}

const CONFIG_KEY = 'meridian.remote'

function exactObject(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const object = value as Record<string, unknown>
  const actual = Object.keys(object).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} must contain exactly: ${expected.join(', ')}`)
  }
  return object
}

/**
 * Read the connection settings.
 *
 * `localStorage` rather than the preferences table, and this is not an
 * oversight: in remote mode the preferences table is on the *other* machine, so
 * anything needed in order to connect cannot live there.
 */
export function readRemoteConfig(): RemoteConfig | null {
  const raw = localStorage.getItem(CONFIG_KEY)
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw Object.assign(new Error(`invalid ${CONFIG_KEY} JSON: ${String(error)}`), { cause: error })
  }
  const object = exactObject(parsed, ['host', 'port'], CONFIG_KEY)
  if (typeof object.host !== 'string' || object.host.length === 0 || object.host.trim() !== object.host) {
    throw new Error(`${CONFIG_KEY}.host must be a non-empty string without surrounding whitespace`)
  }
  if (!Number.isInteger(object.port) || (object.port as number) < 1 || (object.port as number) > 65_535) {
    throw new Error(`${CONFIG_KEY}.port must be an integer from 1 through 65535`)
  }
  return { host: object.host, port: object.port as number }
}

export function writeRemoteConfig(config: RemoteConfig | null): void {
  if (config) {
    if (config.host.length === 0 || config.host.trim() !== config.host) {
      throw new Error(`${CONFIG_KEY}.host must be a non-empty string without surrounding whitespace`)
    }
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65_535) {
      throw new Error(`${CONFIG_KEY}.port must be an integer from 1 through 65535`)
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config))
  } else localStorage.removeItem(CONFIG_KEY)
}

/**
 * The wire revision this build speaks.
 *
 * Mirrors `API_REV` in `src-tauri/src/remote/http.rs` and is bumped for the
 * same reason: a change one side would misread, never an addition the other can
 * ignore. Kept here rather than in the settings panel because it is a fact
 * about this file's protocol.
 */
export const CLIENT_API_REV = 11

/**
 * What `/healthz` said, reduced to the decision the user is waiting on.
 *
 * A version mismatch is called out as one. Left as a bare failure it reads as
 * a wrong address or a firewall, and the user retypes an address that was
 * always right — the two remedies (upgrade one side) have nothing in common
 * with each other.
 */
export type ProbeResult =
  | { ok: true; version: string; apiRev: number }
  /** Nothing answered, or what answered was not this app. */
  | { ok: false; reason: 'unreachable' | 'malformed' }
  | { ok: false; reason: 'client-too-old' | 'server-too-old'; apiRev: number; minClientRev: number }

/**
 * Ask an address whether it is a Meridian this device can talk to.
 *
 * Unauthenticated, because the route is: a client that cannot tell "nothing is
 * there" from "the token is wrong" cannot help the user with either. So this
 * answers the first question only, and a bad token surfaces later as a refusal
 * with a message of its own.
 */
export async function probeRemote(host: string, port: number, signal?: AbortSignal): Promise<ProbeResult> {
  let body: unknown
  try {
    const response = await fetch(`http://${host}:${port}/healthz`, { signal })
    body = await response.json()
  } catch {
    return { ok: false, reason: 'unreachable' }
  }

  let health: Record<string, unknown>
  try {
    health = exactObject(body, ['app', 'version', 'apiRev', 'minClientRev'], 'remote health response')
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (
    health.app !== 'meridian' ||
    typeof health.version !== 'string' ||
    !Number.isInteger(health.apiRev) ||
    !Number.isInteger(health.minClientRev)
  )
    return { ok: false, reason: 'malformed' }

  const apiRev = health.apiRev as number
  const minClientRev = health.minClientRev as number
  if (apiRev > CLIENT_API_REV || minClientRev > CLIENT_API_REV) {
    return { ok: false, reason: 'client-too-old', apiRev, minClientRev }
  }
  if (apiRev < CLIENT_API_REV) return { ok: false, reason: 'server-too-old', apiRev, minClientRev }
  if (minClientRev !== CLIENT_API_REV) return { ok: false, reason: 'malformed' }
  return { ok: true, version: health.version as string, apiRev }
}

/** What the connection is doing, for the one indicator that shows it. */
export type ConnectionState = 'connecting' | 'connected' | 'offline'

type StateListener = (state: ConnectionState) => void

class RemoteTransport implements Transport {
  private readonly base: string
  private readonly wsUrl: string
  /** Resolved once, then reused. Every request waits on it. */
  private readonly token: Promise<string>
  private socket: WebSocket | null = null
  private handlers = new Map<string, Set<(event: { payload: unknown }) => void>>()
  private state: ConnectionState = 'connecting'
  private stateListeners = new Set<StateListener>()
  private attempt = 0
  private closed = false
  /** Handed out by the server on every connect; see the `/assets` route. */
  private assetTicket: string | null = null

  constructor(config: RemoteConfig) {
    this.base = `http://${config.host}:${config.port}`
    this.wsUrl = `ws://${config.host}:${config.port}/events`
    this.token = tauriTransport
      .invoke<string | null>('get_secret', { request: { key: TOKEN_SECRET } })
      .then((token) => token ?? '')
    this.connect()
  }

  async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    if (LOCAL_COMMANDS.has(cmd)) return tauriTransport.invoke<T>(cmd, args)

    const token = await this.token
    let response: Response
    try {
      response = await fetch(`${this.base}/rpc/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ cmd, args: args ?? {} }),
      })
    } catch {
      // A dead connection is not a command that failed, but the caller only has
      // one error path and this is what it will show.
      throw new Error('Meridian is not reachable')
    }

    let rawBody: unknown
    try {
      rawBody = await response.json()
    } catch (error) {
      throw Object.assign(new Error(`unreadable response (${response.status})`), { cause: error })
    }
    try {
      const body = exactObject(rawBody, ['ok'], 'remote invoke response')
      const value = body.ok
      assertInvokeResponse<T>(cmd, args, value)
      return value
    } catch (okError) {
      let errorBody: Record<string, unknown>
      try {
        errorBody = exactObject(rawBody, ['err'], 'remote invoke response')
      } catch {
        throw Object.assign(new Error(`malformed response (${response.status}): ${String(okError)}`), {
          cause: okError,
        })
      }
      if (typeof errorBody.err !== 'string') {
        throw Object.assign(new Error('remote invoke err must be a string'), { cause: okError })
      }
      // Rejected with a string, which is what Tauri's `invoke` does for an
      // `Err(String)` — every existing `catch (err) { String(err) }` keeps working.
      throw errorBody.err
    }
  }

  listen<T>(channel: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn> {
    if (LOCAL_CHANNELS.has(channel)) return tauriTransport.listen(channel, handler)

    const set = this.handlers.get(channel) ?? new Set()
    set.add(handler as (event: { payload: unknown }) => void)
    this.handlers.set(channel, set)
    return Promise.resolve(() => {
      set.delete(handler as (event: { payload: unknown }) => void)
    })
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  getState(): ConnectionState {
    return this.state
  }

  ticket(): string | null {
    return this.assetTicket
  }

  assetUrl(uri: string): string | undefined {
    if (!this.assetTicket) return undefined
    return `${this.base}/assets?uri=${encodeURIComponent(uri)}&ticket=${encodeURIComponent(this.assetTicket)}`
  }

  uploadUrl(): string {
    return `${this.base}/upload`
  }

  authHeader(): Promise<string> {
    return this.token.then((t) => `Bearer ${t}`)
  }

  private setState(next: ConnectionState) {
    if (this.state === next) return
    this.state = next
    for (const listener of this.stateListeners) listener(next)
  }

  private async connect() {
    if (this.closed) return
    this.setState(this.attempt === 0 ? 'connecting' : this.state)

    const token = await this.token
    const socket = new WebSocket(this.wsUrl)
    this.socket = socket

    socket.onopen = () => {
      // The token goes in the first frame, not a header: a browser cannot set
      // one on a `WebSocket`, and a query string ends up in logs.
      socket.send(JSON.stringify({ token }))
    }

    socket.onmessage = (event) => {
      let frame: Record<string, unknown>
      try {
        frame = exactObject(JSON.parse(String(event.data)), ['channel', 'payload'], 'remote event frame')
        if (typeof frame.channel !== 'string' || frame.channel.length === 0) {
          throw new Error('remote event frame.channel must be a non-empty string')
        }
      } catch (error) {
        console.warn(`remote: rejected malformed event frame: ${String(error)}`)
        socket.close()
        return
      }

      if (frame.channel === 'remote-ready') {
        let payload: Record<string, unknown>
        try {
          payload = exactObject(frame.payload, ['apiRev', 'assetTicket'], 'remote-ready payload')
          if (!Number.isInteger(payload.apiRev) || typeof payload.assetTicket !== 'string' || !payload.assetTicket) {
            throw new Error('remote-ready payload has invalid field types')
          }
        } catch (error) {
          console.warn(`remote: rejected malformed ready frame: ${String(error)}`)
          socket.close()
          return
        }
        // The socket carries the revision too, and this is the only place it
        // gets re-read. `probeRemote` checks it once, at the moment somebody
        // types an address; a reconnect days later can land on a desktop that
        // has since been downgraded — and it gets the same answer here that the
        // probe would give: below the band is a refusal, not a `connected` that
        // then fails one command at a time with nothing naming which half is
        // old. The retry loop keeps running on its ordinary backoff, because
        // the thing that fixes this — upgrading the desktop — looks exactly
        // like a reconnect from here.
        if (payload.apiRev !== CLIENT_API_REV) {
          console.warn(
            `remote: this desktop speaks api rev ${payload.apiRev}, this client expects ${CLIENT_API_REV}; ` +
              'staying offline until it is updated',
          )
          socket.close()
          return
        }
        this.assetTicket = payload.assetTicket as string
        const reconnected = this.attempt > 0
        this.attempt = 0
        this.setState('connected')
        // Anything that happened while the socket was down is simply gone --
        // events are not replayed, because a transcript with a hole in it is
        // worse than one that reloads. Whoever is listening refetches.
        if (reconnected) this.dispatch('remote-resync', {})
        return
      }

      if (!REMOTE_CHANNELS.has(frame.channel)) {
        console.warn(`remote: rejected unknown event channel ${frame.channel}`)
        socket.close()
        return
      }

      let payload: unknown
      try {
        payload = parseAppEventPayload(frame.channel, frame.payload)
      } catch (error) {
        console.warn(`remote: rejected malformed ${frame.channel} payload: ${String(error)}`)
        socket.close()
        return
      }
      this.dispatch(frame.channel, payload)
    }

    socket.onclose = () => {
      this.socket = null
      this.assetTicket = null
      if (this.closed) return
      this.setState('offline')
      this.attempt += 1
      // 1s doubling to 30s, with jitter so several devices waking together do
      // not retry in lockstep.
      const backoff = Math.min(30_000, 1000 * 2 ** (this.attempt - 1))
      setTimeout(() => this.connect(), backoff * (0.5 + Math.random()))
    }

    socket.onerror = () => socket.close()
  }

  private dispatch(channel: string, payload: unknown) {
    const set = this.handlers.get(channel)
    if (!set) return
    for (const handler of set) handler({ payload })
  }

  close() {
    this.closed = true
    this.socket?.close()
  }
}

/**
 * The transport this session uses, decided once.
 *
 * Deliberately not switchable at runtime. Every store, every open conversation
 * and every in-flight turn is holding state that belongs to one backend, and
 * moving all of it is a much harder problem than reloading — which the settings
 * page does after writing the new configuration.
 */
const remoteConfig = typeof localStorage === 'undefined' ? null : readRemoteConfig()
const remote = remoteConfig ? new RemoteTransport(remoteConfig) : null

/**
 * A backend made of fixtures, for `pnpm dev` in a plain browser.
 *
 * Three conditions and each is load-bearing. `DEV` is a literal `false` in a
 * release build, so this whole expression folds away and the dynamic import
 * below is never emitted — the fixtures cannot ship. No `__TAURI_INTERNALS__`
 * means there is no shell to answer; under `pnpm tauri dev` the real backend
 * is always the one asked. And `test` mode is excluded because every suite
 * mocks Tauri's `invoke` and would otherwise be answered by fixtures instead.
 * A remote configuration and the playground (whose frames want `invoke` to
 * fail loudly) are left exactly as they were.
 */
const demo =
  import.meta.env.DEV &&
  import.meta.env.MODE !== 'test' &&
  typeof window !== 'undefined' &&
  !('__TAURI_INTERNALS__' in window) &&
  !window.location.hash.startsWith('#playground') &&
  remote === null
    ? lazyDemoTransport()
    : null

function lazyDemoTransport(): Transport {
  const loaded = import('@/dev/demo').then(({ createDemoTransport }) => createDemoTransport())
  return {
    invoke: <T>(cmd: string, args?: Record<string, unknown>) => loaded.then((t) => t.invoke<T>(cmd, args)),
    listen: (channel, handler) => loaded.then((t) => t.listen(channel, handler)),
  }
}

export const transport: Transport = remote ?? demo ?? tauriTransport

/** Whether this session is talking to another machine. */
export const isRemote = remote !== null

/** Whether this session is answered by the dev-only fixture backend. Always
 *  `false` in a release build and under Tauri. */
export const isDemo = demo !== null

/** `null` on the desktop, where there is no connection to have a state. */
export const remoteConnection = remote

/**
 * Forwards without adding an argument.
 *
 * `invoke(cmd)` and `invoke(cmd, undefined)` mean the same thing to Tauri, but
 * they are not the same call — and `api.test.ts` asserts the shape of what
 * `api.ts` passes down. Inserting a layer should not change that: what the api
 * layer sends is its contract, not this file's.
 */
export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return args === undefined ? transport.invoke<T>(cmd) : transport.invoke<T>(cmd, args)
}

export function listen<C extends AppEventChannel>(
  channel: C,
  handler: (event: { payload: AppEventPayloadMap[C] }) => void,
): Promise<UnlistenFn> {
  return transport.listen<unknown>(channel, (event) => {
    let payload: AppEventPayloadMap[C]
    try {
      payload = parseAppEventPayload(channel, event.payload)
    } catch (err) {
      console.error(`[listen] failed to parse ${channel} event:`, err, event.payload)
      return
    }
    handler({ payload })
  })
}
