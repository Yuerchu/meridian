import type { DecimalString } from './lib/decimal'
import type { I64String } from './lib/i64'

export type { DecimalString } from './lib/decimal'
export type { I64String } from './lib/i64'

export type AssistantListResponse = AssistantInfoResponse[]
export type ConversationListResponse = ConversationInfoResponse[]
export type ConversationSearchHitListResponse = ConversationSearchHitInfoResponse[]
export type JournalVersionListResponse = JournalVersionInfoResponse[]
export type McpServerListResponse = McpServerInfoResponse[]
export type MemoryListResponse = MemoryInfoResponse[]
export type MemorySubjectListResponse = MemorySubjectInfoResponse[]
export type ModelConfigListResponse = ModelConfigInfoResponse[]
export type ProjectListResponse = ProjectInfoResponse[]
export type ProviderListResponse = ProviderInfoResponse[]
export type QueuedPromptListResponse = QueuedPromptInfoResponse[]
export type BackgroundTaskListResponse = BackgroundTaskInfoResponse[]
export type BackgroundTaskCountListResponse = BackgroundTaskCountInfoResponse[]
export type SkillListResponse = SkillInfoResponse[]
export type SkillBindingNamesResponse = string[]
export type TodoItemListResponse = TodoItemInfoResponse[]
export type CustomToolListResponse = CustomToolInfoResponse[]
export type MessageListResponse = MessageInfoResponse[]
export type PendingApprovalListResponse = PendingApprovalInfoResponse[]
export type LogFileListResponse = LogFileInfoResponse[]
export type UsageBucketListResponse = UsageBucketInfoResponse[]
export type WorkspaceTreeEntryListResponse = WorkspaceTreeEntryInfoResponse[]
export type WorkspaceReferenceSuggestionListResponse = WorkspaceReferenceSuggestionInfoResponse[]
export type AcpLiveConversationIdsResponse = string[]
export type RemoteAddressesResponse = string[]

export type SecretKey = 'REMOTE_TOKEN'

export interface SecretUpsertRequest {
  key: SecretKey
  value: string
}

export interface SecretReadRequest {
  key: SecretKey
}

export interface SecretDeleteRequest {
  key: SecretKey
}

export interface ConversationListRequest {
  archived: boolean
  project_id: string | null
}

export interface ConversationCreateRequest {
  title: string | null
  project_id: string | null
}

export interface ConversationUpdateRequest {
  id: string
  title?: string
  is_pinned?: boolean
  is_archived?: boolean
  mode?: ChatMode | null
  assistant_id?: string | null
  thinking_level?: StoredThinkingLevel | null
  fast_mode?: boolean
  accept_edits?: boolean
  project_id?: string | null
}

export interface ConversationDeleteRequest {
  id: string
}

export interface ConversationCompactionRequest {
  conversation_id: string
  custom_instructions: string | null
}

export interface ConversationContextReadRequest {
  conversation_id: string
}

export interface PrefixBoundThinkingImpactReadRequest {
  assistant_id: string | null
  provider_id: string | null
  model_id: string | null
}

export interface PrefixBoundThinkingImpactResponse {
  affected_conversations: number
}

export interface PrefixBoundThinkingResetRequest {
  assistant_id: string | null
  provider_id: string | null
  model_id: string | null
}

export interface PrefixBoundThinkingResetResponse {
  cleared_messages: number
}

export interface ConversationSearchRequest {
  query: string
  limit: number | null
}

export interface AssistantCreateRequest {
  name: string
  system_prompt: string
  model_id: string | null
  temperature: number | null
  top_p: number | null
  max_tokens: number | null
}

export interface AssistantUpdateRequest {
  id: string
  name?: string
  system_prompt?: string
  provider_id?: string | null
  model_id?: string | null
  temperature?: number | null
  context_limit?: number
  enabled_tools?: string[] | null
  thinking_enabled?: boolean
  thinking_budget?: number | null
  auto_compact_enabled?: boolean
  cache_ttl?: PromptCacheTtl | null
  cache_expiry_policy?: CacheExpiryPolicy
  cache_max_warm_count?: number
  cache_compact_min_tokens?: number
}

export interface AssistantDeleteRequest {
  id: string
}

export interface McpServerCreateRequest {
  name: string
  transport_type: McpTransport
  command: string | null
  args: string[] | null
  env: Record<string, string> | null
  url: string | null
  headers: Record<string, string> | null
}

export interface McpServerUpdateRequest {
  id: string
  name?: string
  transport_type?: McpTransport
  command?: string | null
  args?: string[] | null
  env?: Record<string, string> | null
  url?: string | null
  headers?: Record<string, string> | null
  is_enabled?: boolean
}

export interface McpServerDeleteRequest {
  id: string
}

export interface McpServerConnectRequest {
  id: string
}

export interface McpServerDisconnectRequest {
  id: string
}

export type ToolScope = 'local_only' | 'operator_only' | 'shared_room'
export type ToolLoading = 'eager' | 'deferred'
export type ToolApprovalPolicy = 'always' | 'auto_review' | 'request_approve' | 'never'

export interface McpToolEnabledUpdateRequest {
  server_id: string
  tool_name: string
  enabled: boolean
}

export interface McpDefaultPolicyUpdateRequest {
  scope: ToolScope
  loading: ToolLoading
  approval: ToolApprovalPolicy
}

export interface McpServerPolicyUpdateRequest {
  server_id: string
  scope: ToolScope | null
  loading: ToolLoading | null
  approval: ToolApprovalPolicy | null
}

export interface McpToolPolicyUpdateRequest {
  server_id: string
  tool_name: string
  scope: ToolScope | null
  loading: ToolLoading | null
  approval: ToolApprovalPolicy | null
}

export interface McpServerApproveAlwaysToolsRequest {
  server_id: string
  tool_names: string[]
}

export interface McpToolListRequest {
  server_id: string | null
}

export type MemoryListFilter =
  { kind: 'all' } | { kind: 'project'; project_id: string } | { kind: 'trash'; limit: number | null }

export interface MemoryListRequest {
  filter: MemoryListFilter
}

export interface MemoryCreateRequest {
  scope: MemoryScope
  project_id: string | null
  subject_scope_id: string | null
  key: string
  content: string
  memory_type: MemoryType | null
  owner_only: boolean | null
}

export interface MemoryUpdateRequest {
  id: string
  content?: string
  memory_type?: MemoryType
  owner_only?: boolean
}

export interface MemoryDeleteRequest {
  ids: string[]
  permanent: boolean
}

export interface MemoryRestoreRequest {
  ids: string[]
}

export interface MemorySubjectDeleteRequest {
  subject_scope_id: string
}

export interface MemorySubjectUpdateRequest {
  subject_scope_id: string
  is_pinned: boolean | null
  opted_out: boolean | null
}

export type DreamRunStatus = 'running' | 'done' | 'failed' | 'skipped'
export type DreamTrigger = 'auto' | 'manual'

export interface DreamModelSelectionRequest {
  provider_id: string
  model_id: string
}

export interface DreamModelSelectionInfoResponse {
  provider_id: string
  model_id: string
}

export interface DreamConfigInfoResponse {
  enabled: boolean
  model: DreamModelSelectionInfoResponse | null
  cooldown_hours: number
  min_turns: number
  daily_budget_usd: DecimalString
}

export interface DreamConfigUpdateRequest {
  enabled: boolean
  model: DreamModelSelectionRequest | null
  cooldown_hours: number
  min_turns: number
  daily_budget_usd: DecimalString
}

export interface DreamRunListRequest {
  scope: MemoryScope | null
  scope_id: string | null
  limit: number | null
}

export interface DreamRunStartRequest {
  scope: MemoryScope
  scope_id: string
}

export interface DreamRunRestoreRequest {
  run_id: string
}

export interface DreamRunInfoResponse {
  id: string
  scope_type: MemoryScope
  scope_id: string
  status: DreamRunStatus
  trigger: DreamTrigger
  model_id: string | null
  started_at: number
  finished_at: number | null
  turns_reviewed: number
  memories_created: number
  memories_updated: number
  memories_pruned: number
  proposals_created: number
  pruned_memory_ids: string[]
  summary: string | null
  error: string | null
}

export type DreamRunListResponse = DreamRunInfoResponse[]

export interface DreamRunRestoreInfoResponse {
  run_id: string
  restored_count: number
}

export interface ProjectCreateRequest {
  name: string
  path: string | null
  source_type: ProjectSource
  source_id: string | null
  assistant_id: string | null
  description: string | null
}

export interface ProjectUpdateRequest {
  id: string
  name?: string
  path?: string
  assistant_id?: string
  description?: string
}

export interface ProjectDeleteRequest {
  id: string
}

export interface ProviderCreateRequest {
  name: string
  provider_type: ProviderType
  base_url: string
  api_format: ProviderApiFormat | null
  catalog_id: string | null
  auth_option: string | null
  local_backend: LocalInferenceBackend | null
}

export interface ProviderUpdateRequest {
  id: string
  name?: string
  provider_type?: ProviderType
  base_url?: string
  is_enabled?: boolean
  api_format?: ProviderApiFormat
  credential_kind?: ProviderCredentialKind
  transport_profile?: ProviderTransportProfile
  catalog_id?: string | null
  /**
   * Which logo the provider draws.
   *
   * Three states, and the backend reads all three: omitted leaves it alone,
   * `null` puts it back to whatever the catalog says this vendor is, and a
   * string names a mark in the icon set. Sending `undefined` to mean "back to
   * the default" does nothing — that is what `null` is for.
   */
  icon?: string | null
  /**
   * Two states rather than `icon`'s three: the column is non-null with two
   * values, so omitted means "leave it alone" and there is no third answer to
   * be confused with.
   */
  codex_request_shape?: boolean
  local_backend?: LocalInferenceBackend | null
  config_json?: Record<string, unknown> | null
}

export interface ProviderDeleteRequest {
  id: string
}

export interface ProviderKeyUpdateRequest {
  provider_id: string
  api_key: string
}

export interface ProviderKeyTestRequest {
  provider_id: string
}

export type ProviderModelFetchPolicy = 'cache_only' | 'cache_first' | 'force_remote'

export interface ProviderModelListRequest {
  provider_id: string
  fetch_policy: ProviderModelFetchPolicy
}

export interface ProviderCapabilitiesReadRequest {
  provider_id: string
  model_id: string
}

export interface ProviderBalanceReadRequest {
  provider_id: string
}

export interface ModelConfigListRequest {
  provider_id: string
}

export interface ModelConfigDeleteRequest {
  id: string
}

export interface SkillBodyReadRequest {
  dir_name: string
}

export interface SkillCreateRequest {
  dir_name: string
  llm_description: string
  body: string
  display_name: string | null
}

export interface SkillUpdateRequest {
  dir_name: string
  display_name?: string
  llm_description?: string
  body?: string
  is_enabled?: boolean
}

export interface SkillDeleteRequest {
  dir_name: string
}

export interface SkillBindingListRequest {
  layer: SkillLayer
  anchor_id: string | null
}

export interface SkillBindingUpdateRequest {
  layer: SkillLayer
  anchor_id: string | null
  dir_name: string
  bound: boolean
}

export interface CustomToolDeleteRequest {
  id: string
}

export interface ServiceKeyTestRequest {
  service: ServiceKey
}

export interface UserCommandActiveReadRequest {
  conversation_id: string
}

export interface TodoListReadRequest {
  conversation_id: string
}

export interface BackgroundTaskListRequest {
  conversation_id: string
}

export interface AcpSessionReadRequest {
  conversation_id: string
}

export interface AcpTurnStopRequest {
  conversation_id: string
}

export interface AcpSessionCloseRequest {
  conversation_id: string
}

export interface QueuedPromptListRequest {
  conversation_id: string
}

export interface QueuedPromptReleaseRequest {
  conversation_id: string
}

export type PhoneUseBackend = 'accessibility' | 'shizuku' | 'root'

export type AndroidPermissionTarget =
  | 'accessibility'
  | 'notifications'
  | 'promoted_notifications'
  | 'manage_storage'
  | 'app_details'
  | 'shizuku_app'
  | 'default_assistant'

export interface AndroidPermissionSettingsOpenRequest {
  target: AndroidPermissionTarget
}

export interface PhoneUseConfigUpdateRequest {
  backend: PhoneUseBackend
  virtual_display_enabled: boolean
}

export interface SafRootDeleteRequest {
  uri: string
}

export interface FileNameResolveRequest {
  path: string
}

export type CustomToolArgument =
  { kind: 'literal'; value: string } | { kind: 'parameter'; name: string } | { kind: 'json' }

export type CustomToolExecution =
  | { kind: 'executable'; program: string; args: CustomToolArgument[] }
  | { kind: 'script'; script: string; args: CustomToolArgument[] }

export interface CustomToolCreateRequest {
  name: string
  description: string
  command: string
  parameters_schema: Record<string, unknown> | null
  args_template: string | null
  execution: CustomToolExecution | null
  working_directory: string | null
  timeout_ms: number | null
  permission: ToolPermission | null
}

export interface CustomToolUpdateRequest {
  id: string
  name?: string
  description?: string
  command?: string
  parameters_schema?: Record<string, unknown>
  args_template?: string | null
  execution?: CustomToolExecution | null
  working_directory?: string | null
  timeout_ms?: number | null
  permission?: ToolPermission
  is_enabled?: boolean
}

export type ToolPermission = 'always' | 'ask' | 'never'

export interface ProjectInfoResponse {
  id: string
  name: string
  path: string | null
  source_type: ProjectSource
  source_id: string | null
  channel_kind: string | null
  assistant_id: string | null
  description: string | null
  created_at: number
  updated_at: number
}

export type ProjectSource = 'local' | 'channel_direct' | 'channel_group'

// The agent board. A card's column is a person's choice; starting a card
// makes its worktree and its conversation.
export type BoardSource = 'local' | 'attached'
export type BoardStage = 'backlog' | 'running' | 'review' | 'done'
export type BoardAgentKind = 'native' | 'acp'

export interface BoardTaskInfoResponse {
  id: string
  project_id: string
  conversation_id: string | null
  source: BoardSource
  title: string
  request: string | null
  stage: BoardStage
  position: number
  agent_kind: BoardAgentKind | null
  acp_agent_id: string | null
  worktree_path: string | null
  created_at: number
  updated_at: number
  worktree_removed_at: number | null
}

export type BoardTaskListResponse = BoardTaskInfoResponse[]

export interface BoardTaskStartResponse {
  task: BoardTaskInfoResponse
  conversation: ConversationInfoResponse
}

export interface BoardTaskCreateRequest {
  project_id: string
  title: string
  request: string | null
  stage: BoardStage
}

export interface BoardTaskAttachRequest {
  conversation_id: string
  project_id: string | null
  stage: BoardStage
}

export interface BoardTaskPositionRequest {
  stage: BoardStage
  index: number
}

export interface BoardTaskUpdateRequest {
  id: string
  title?: string
  request?: string | null
  position?: BoardTaskPositionRequest
}

export interface BoardTaskStartRequest {
  id: string
  agent_kind: BoardAgentKind
  acp_agent_id: string | null
}

export interface BoardTaskWorktreeDeleteRequest {
  id: string
}

export interface BoardTaskDeleteRequest {
  id: string
}

export type BoardReviewKind = 'pair' | 'final_gate'
export type BoardReviewStatus = 'running' | 'blocked' | 'resolved' | 'closed'

export interface BoardTaskReviewInfoResponse {
  id: string
  task_id: string
  conversation_id: string
  kind: BoardReviewKind
  generation: number
  status: BoardReviewStatus
  agent_kind: BoardAgentKind
  acp_agent_id: string | null
  provider_id: string | null
  model_id: string | null
  worktree_path: string
  mutation_worktree_path: string | null
  summary: string | null
  created_at: number
  updated_at: number
}

export type BoardTaskReviewListResponse = BoardTaskReviewInfoResponse[]

export interface BoardTaskReviewStartRequest {
  task_id: string
  kind: BoardReviewKind
  summary: string
  focus_points: string | null
  need_mutation_worktree: boolean
}

export interface BoardTaskReviewCloseRequest {
  review_id: string
}

export interface BoardLockInfoResponse {
  project_id: string
  name: string
  holder_conversation_id: string
  acquired_at_ms: number
  expires_at_ms: number
}

export type BoardLockListResponse = BoardLockInfoResponse[]

export interface BoardLockListRequest {
  project_id: string | null
}

export interface BoardLockDeleteRequest {
  project_id: string
  name: string
}

export interface BoardReviewRunnerInfoResponse {
  agent_kind: BoardAgentKind
  acp_agent_id: string | null
  provider_id: string | null
  model: string | null
}

export interface BoardReviewConfigRowInfoResponse {
  id: string
  project_id: string | null
  pair_agent_kind: BoardAgentKind | null
  pair_acp_agent_id: string | null
  pair_provider_id: string | null
  pair_model: string | null
  final_agent_kind: BoardAgentKind | null
  final_acp_agent_id: string | null
  final_provider_id: string | null
  final_model: string | null
  lark_notify_enabled: boolean
  lark_notify_receive_id: string | null
  lark_notify_after_secs: number
  updated_at: number
}

export interface BoardReviewConfigInfoResponse {
  project_id: string | null
  has_override: boolean
  own: BoardReviewConfigRowInfoResponse | null
  pair: BoardReviewRunnerInfoResponse
  final_gate: BoardReviewRunnerInfoResponse
  lark_notify_enabled: boolean
  lark_notify_receive_id: string | null
  lark_notify_after_secs: number
}

export interface BoardReviewConfigReadRequest {
  project_id: string | null
}

export interface BoardReviewConfigUpdateRequest {
  project_id: string | null
  pair_agent_kind: BoardAgentKind | null
  pair_acp_agent_id: string | null
  pair_provider_id: string | null
  pair_model: string | null
  final_agent_kind: BoardAgentKind | null
  final_acp_agent_id: string | null
  final_provider_id: string | null
  final_model: string | null
  lark_notify_enabled: boolean
  lark_notify_receive_id: string | null
  lark_notify_after_secs: number
}

export interface BoardReviewConfigDeleteRequest {
  project_id: string
}

export type PreferenceKey =
  | 'shell'
  | 'sandbox.enabled'
  | 'search_provider'
  | 'voice.filter_level'
  | 'voice.download_url'
  | 'android.manage_storage_enabled'
  | 'autoreview.enabled'
  | 'autoreview.model'
  | 'autoreview.escalate'
  | 'autoreview.ask_user_on_deny'
  | 'autoreview.ask_user_on_deny_scopes'
  | 'autoreview.allow_rules'
  | 'autoreview.deny_rules'
  | 'autoreview.environment'
  | 'approvals.ttl_minutes'
  | 'auxiliary.model'
  | 'sub_agent.explore.model'
  | 'sub_agent.agent.model'
  | 'codex.client_version'
  | 'media.default_image_model_id'
  | 'media.default_video_model_id'
  | 'tools.anthropic_search_strategy'

export type ShellType = 'bash' | 'powershell' | 'cmd'
export type SandboxMode = 'auto' | 'container' | 'off'
export type SearchProvider = 'tavily' | 'zhipu'
export type VoiceFilterLevel = 'off' | 'standard' | 'aggressive'
export type GoogleCompatThinkingMode = 'auto' | 'google_thinking_config' | 'reasoning_effort'
export type AnthropicToolSearchStrategy = 'server_bm25' | 'server_regex' | 'client_tool_reference'
export type AutoReviewDenyAskScope = 'chat' | 'computer_use' | 'phone_use'

export interface PreferenceModelSelectionRequest {
  provider_id: string
  model_id: string
}

export interface PreferenceModelSelectionInfoResponse {
  provider_id: string
  model_id: string
}

export interface PreferenceReadRequest<K extends PreferenceKey = PreferenceKey> {
  key: K
}

export interface PreferenceInfoValueByKey {
  shell: ShellType | null
  'sandbox.enabled': SandboxMode | null
  search_provider: SearchProvider | null
  'voice.filter_level': VoiceFilterLevel | null
  'voice.download_url': string | null
  'android.manage_storage_enabled': boolean | null
  'autoreview.enabled': boolean | null
  'autoreview.model': PreferenceModelSelectionInfoResponse | null
  'autoreview.escalate': boolean | null
  'autoreview.ask_user_on_deny': boolean | null
  'autoreview.ask_user_on_deny_scopes': AutoReviewDenyAskScope[] | null
  'autoreview.allow_rules': string | null
  'autoreview.deny_rules': string | null
  'autoreview.environment': string | null
  'approvals.ttl_minutes': number | null
  'auxiliary.model': PreferenceModelSelectionInfoResponse | null
  'sub_agent.explore.model': PreferenceModelSelectionInfoResponse | null
  'sub_agent.agent.model': PreferenceModelSelectionInfoResponse | null
  /**
   * The Codex release this install claims to be, or null to take whatever
   * version this build shipped with.
   *
   * Free text rather than a union: the point of the override is to answer a
   * backend that started refusing or degrading a particular version, which
   * happens between our releases -- a closed list we maintain would be the
   * reason the override could not be used.
   */
  'codex.client_version': string | null
  'media.default_image_model_id': string | null
  'media.default_video_model_id': string | null
  'tools.anthropic_search_strategy': AnthropicToolSearchStrategy | null
}

export type PreferenceInfoResponse<K extends PreferenceKey = PreferenceKey> = {
  [P in K]: { key: P; value: PreferenceInfoValueByKey[P] }
}[K]

export interface PreferenceUpdateValueByKey {
  shell: ShellType
  'sandbox.enabled': SandboxMode
  search_provider: SearchProvider
  'voice.filter_level': VoiceFilterLevel
  'voice.download_url': string | null
  'android.manage_storage_enabled': boolean
  'autoreview.enabled': boolean
  'autoreview.model': PreferenceModelSelectionRequest | null
  'autoreview.escalate': boolean
  'autoreview.ask_user_on_deny': boolean
  'autoreview.ask_user_on_deny_scopes': AutoReviewDenyAskScope[]
  'autoreview.allow_rules': string
  'autoreview.deny_rules': string
  'autoreview.environment': string
  'approvals.ttl_minutes': number
  'auxiliary.model': PreferenceModelSelectionRequest | null
  'sub_agent.explore.model': PreferenceModelSelectionRequest | null
  'sub_agent.agent.model': PreferenceModelSelectionRequest | null
  'codex.client_version': string | null
  'media.default_image_model_id': string | null
  'media.default_video_model_id': string | null
  'tools.anthropic_search_strategy': AnthropicToolSearchStrategy
}

export type PreferenceUpdateRequest = {
  [P in PreferenceKey]: { key: P; value: PreferenceUpdateValueByKey[P] }
}[PreferenceKey]

export interface WorkspaceRootRequest {
  conversation_id: string
}

/** Where a conversation's files live, or which of the three reasons there is
 *  nowhere to look. The empty states are distinct because they ask the user
 *  for three different actions. */
export type WorkspaceRootResponse =
  | { state: 'ok'; root: string; git_available: boolean; is_repo: boolean }
  | { state: 'no_project' }
  | { state: 'no_path' }
  | { state: 'missing_dir'; path: string }

export interface WorkspaceTreeRequest {
  conversation_id: string
  dir: string | null
}

export interface WorkspaceTreeEntryInfoResponse {
  name: string
  /** Relative to the workspace root, `/`-separated on every platform. */
  rel_path: string
  is_dir: boolean
}

export interface WorkspaceFileReadRequest {
  conversation_id: string
  rel_path: string
}

export interface WorkspaceFileContentResponse {
  content: string
  truncated: boolean
  total_lines: number
  size_bytes: number
  binary: boolean
}

export interface WorkspaceReferenceRequest {
  path: string
  line_start: number | null
  line_end: number | null
}

export interface WorkspaceReferenceSuggestRequest {
  conversation_id: string | null
  project_id: string | null
  query: string
  limit: number | null
}

export interface WorkspaceReferenceSuggestionInfoResponse {
  path: string
  name: string
  is_dir: boolean
}

export type WorkspaceReferenceKind = 'project_file' | 'project_directory'
export type MessageContextKind = 'project_file' | 'project_directory' | 'shell_output' | 'conversation'

export interface WorkspaceReferenceResolveRequest {
  conversation_id: string | null
  project_id: string | null
  path: string
  line_start: number | null
  line_end: number | null
}

export interface WorkspaceReferencePreviewResponse {
  kind: WorkspaceReferenceKind
  path: string
  content: string
  line_start: number | null
  line_end: number | null
  byte_count: number
  line_count: number
  token_count: number
  truncated: boolean
}

export interface WorkspaceReferenceProbeRequest {
  conversation_id: string | null
  project_id: string | null
  path: string
}

/** Metadata-only result used to distinguish real workspace paths from prose. */
export interface WorkspaceReferenceProbeResponse {
  kind: WorkspaceReferenceKind
  path: string
}

export interface MessageContextInfoResponse {
  id: string
  position: number
  kind: MessageContextKind
  display_path: string | null
  line_start: number | null
  line_end: number | null
  byte_count: number
  line_count: number
  token_count: number
  truncated: boolean
}

export interface MessageContextContentResponse {
  descriptor: MessageContextInfoResponse
  content: string
}

export interface MessageContextReadRequest {
  conversation_id: string
  item_id: string
}

export interface ChatStartRequest {
  conversation_id: string
  message: string | null
  turn_id: string | null
  replaces: string | null
  model_override: string | null
  provider_override: string | null
  thinking_level: StoredThinkingLevel | null
  assistant_id: string | null
  fast: boolean | null
  mode: ChatMode | null
  voice: boolean | null
  context_refs: WorkspaceReferenceRequest[] | null
  /** Conversations dragged into the composer, as ids. Separate from
   *  `contextRefs`: a drag leaves no `@` marker in the text for the backend's
   *  reconcile step, so these are validated on their own terms. */
  conversation_refs: string[] | null
}

export interface ChatStopRequest {
  conversation_id: string
  turn_id: string | null
}

export type UserCommandStatus =
  'completed' | 'sandbox_denied' | 'settings_unreadable' | 'timed_out' | 'cancelled' | 'failed' | 'in_doubt'
export type SandboxBackend = 'host' | 'windows_restricted_token' | 'container'

export interface UserCommandRunRequest {
  conversation_id: string
  turn_id: string
  command: string
  retry_without_sandbox: boolean | null
}

export interface UserCommandResultReadRequest {
  conversation_id: string
  message_id: string
}

/** The structured result of a literal `!` command. The model is not queried;
 *  the result is persisted as user-provided context for a later prompt. */
export interface UserCommandResultResponse {
  conversation_id: string
  turn_id: string
  message_id: string
  status: UserCommandStatus
  stdout: string
  stderr: string
  exit_code: number | null
  timed_out: boolean
  truncated: boolean
  sandbox: SandboxBackend | null
  duration_ms: number
  cwd: string
  host: string
  error: string | null
  /** True only for a Windows restricted-token denial. */
  can_retry_without_sandbox: boolean
  retry_without_sandbox: boolean
}

export type UserCommandEvent =
  | {
      type: 'start'
      conversation_id: string
      turn_id: string
      message_id: string
      cwd: string
      host: string
      retry_without_sandbox: boolean
    }
  | { type: 'finish'; result: UserCommandResultResponse }

export interface WorkspaceGitStatusRequest {
  conversation_id: string
}

export type WorkspaceGitFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'

export interface WorkspaceGitStatusEntryInfoResponse {
  path: string
  status: WorkspaceGitFileStatus
  renamed_from: string | null
}

export type WorkspaceGitStatusResponse =
  | { state: 'ok'; branch: string | null; files: WorkspaceGitStatusEntryInfoResponse[] }
  | { state: 'no_git' }
  | { state: 'not_repo' }

export interface WorkspaceGitDiffRequest {
  conversation_id: string
  rel_path: string | null
}

export interface WorkspaceGitDiffResponse {
  diff_text: string
  truncated: boolean
}

export interface WorkspaceEditorOpenRequest {
  conversation_id: string
  rel_path: string
  line: number | null
}

export type JournalBlameKind = 'conversation' | 'inferred' | 'external' | 'preexisting'

export interface JournalBlameRequest {
  conversation_id: string
  rel_path: string
}

export interface JournalFileHistoryRequest {
  conversation_id: string
  rel_path: string
}

export interface JournalVersionContentRequest {
  version_id: string
}

/** One contiguous run of lines with one origin. 1-based, inclusive. */
export interface JournalBlameSpanInfoResponse {
  start_line: number
  end_line: number
  /** `conversation` came from a turn; `inferred` was observed across a
   *  run_command bracket; `external` is a change nobody here made (or history
   *  the journal lost); `preexisting` predates the journal. */
  kind: JournalBlameKind
  conversation_id: string | null
  turn_id: string | null
  origin: TurnOrigin | null
  model_id: string | null
  tool_name: string | null
  timestamp: number | null
}

export interface JournalBlameResponse {
  /** Sha of the disk content this answer was computed against — re-fetch and
   *  compare to know the answer aged. */
  current_sha: string
  /** `null` = the journal has never seen this file. */
  head_sha: string | null
  /** The chain does not reach the file's beginning. */
  truncated: boolean
  spans: JournalBlameSpanInfoResponse[]
}

export interface JournalVersionContentResponse {
  content: string
}

export type JournalOperation =
  'write' | 'edit' | 'patch' | 'delete' | 'rename_from' | 'rename_to' | 'command_observed' | 'external' | 'rewind'

export type JournalSource = 'native' | 'hosted' | 'inferred' | 'external' | 'rewind'

/** One journalled version of a file, as stored. */
export interface JournalVersionInfoResponse {
  id: string
  file_id: string
  seq: number
  op: JournalOperation
  observed_old_sha: string | null
  new_sha: string | null
  source: JournalSource
  conversation_id: string | null
  turn_id: string | null
  project_id: string | null
  origin: TurnOrigin | null
  model_id: string | null
  tool_name: string | null
  moved_from_version_id: string | null
  created_at: number
}

export type MemoryScope = 'project' | 'client_global' | 'channel_global' | 'external_subject'
export type MemoryType = 'general' | 'preference' | 'fact' | 'instruction' | 'relationship'
export type MemoryOrigin = 'private' | 'group' | 'admin' | 'desktop' | 'legacy'
export type MemoryVisibility = 'normal' | 'owner_only'
export type MemoryDeletedBy = 'self' | 'admin' | 'lru' | 'dream'

/** Persisted memory fields are closed enums. `memory_enums` supplies display
 *  choices; it is not a compatibility escape hatch for unknown values. */
export interface MemoryInfoResponse {
  id: string
  scope_type: MemoryScope
  scope_id: string
  key: string
  content: string
  memory_type: MemoryType
  subject_scope_id: string | null
  origin: MemoryOrigin
  visibility: MemoryVisibility
  source_session_id: string | null
  deleted_at: number | null
  deleted_by: MemoryDeletedBy | null
  created_at: number
  updated_at: number
}

export type TodoItemStatus = 'pending' | 'in_progress' | 'completed'
export type TodoListStatus = 'in_progress' | 'completed'

export interface TodoItemInfoResponse {
  id: string
  list_id: string
  content: string
  /** Present-continuous phrasing, shown while this step is the one running. */
  active_form: string
  status: TodoItemStatus
  sort_order: number
  created_at: number
}

export interface TodoListInfoResponse {
  id: string
  conversation_id: string
  title: string
  status: TodoListStatus
  created_at: number
  updated_at: number
}

export interface TodoInfoResponse {
  list: TodoListInfoResponse
  items: TodoItemInfoResponse[]
}

export interface MemorySubjectInfoResponse {
  scope_id: string
  display_name: string | null
  last_seen_at: number
  created_at: number
  is_protected: boolean
  is_pinned: boolean
  opted_out: boolean
}

export interface MemoryEnumsResponse {
  scopes: MemoryScope[]
  origins: MemoryOrigin[]
  visibilities: MemoryVisibility[]
  memory_types: MemoryType[]
}

export interface ConversationInfoResponse {
  id: string
  title: string | null
  assistant_id: string | null
  is_pinned: boolean
  is_archived: boolean
  message_count: number
  created_at: number
  updated_at: number
  project_id: string | null
  /** Per-conversation reasoning tier; null means inherit the assistant default. */
  thinking_level: StoredThinkingLevel | null
  fast_mode: boolean
  /** Collaboration mode; null is the default (work) mode. */
  mode: ChatMode | null
  /** Leaf the active path ends at. Null falls back to the newest message. */
  head_message_id: string | null
  /**
   * Standing approval for ordinary edits inside the project. What it widens is
   * bounded in the backend, not here: never outside the project, never anything
   * irreversible, never a path that makes code run later.
   */
  accept_edits: boolean
  /**
   * `claude_code` for a hosted ACP session, `plan_review` / `impl_review` for a
   * gate's transcript, absent for an ordinary conversation. What the composer
   * reads to decide which backend command a message goes to.
   */
  parent_conversation_id: string | null
  spawned_by_message_id: string | null
  spawned_by_call_id: string | null
  spawned_turn_id: string | null
  agent_kind: ConversationAgentKind | null
  agent_provider_id: string | null
  agent_model_id: string | null
  logical_model_id: string | null
  deployment_id: string | null
}

/** One conversation whose transcript says the search query, with a snippet
 *  around the newest mention. What `search_conversations` returns. */
export interface ConversationSearchHitInfoResponse {
  conversation_id: string
  title: string | null
  role: TranscriptRole
  snippet: string
  created_at: number
}

export type TranscriptRole = 'user' | 'assistant'

export type AcpBuiltinKind = 'claude_code' | 'antigravity'

export interface AcpAgentInfoResponse {
  id: string
  name: string
  builtin_kind: AcpBuiltinKind | null
  command: string
  args: string[]
  env: Record<string, string>
  registry_id: string | null
  enabled: boolean
  is_default: boolean
  sort_order: number
  created_at: number
  updated_at: number
}

export type AcpAgentListResponse = AcpAgentInfoResponse[]

export interface AcpAgentCreateRequest {
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  registry_id: string | null
  enabled: boolean
  is_default: boolean
}

export interface AcpAgentUpdateRequest {
  id: string
  name?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  registry_id?: string | null
  enabled?: boolean
  is_default?: boolean
  sort_order?: number
}

export interface AcpAgentDeleteRequest {
  id: string
}

export interface AcpAgentTestRequest {
  id: string
}

export interface AcpAuthMethodInfoResponse {
  id: string
  name: string
  description: string | null
  method_type: 'agent' | 'terminal'
  args: string[]
  env: Record<string, string>
  sensitive_env_keys: string[]
}

export interface AcpAuthStartRequest {
  agent_id: string
  method_id: string
}

export interface AcpAuthDisconnectRequest {
  agent_id: string
}

export interface AcpTerminalAuthStartRequest {
  agent_id: string
  method_id: string
  confirm_sensitive_env: boolean
  cols: number
  rows: number
}

export interface AcpTerminalAuthStartResponse {
  auth_session_id: string
  program: string
  args: string[]
  env_keys: string[]
}

export interface AcpTerminalInputSendRequest {
  auth_session_id: string
  data: string
}

export interface AcpTerminalSizeUpdateRequest {
  auth_session_id: string
  cols: number
  rows: number
}

export interface AcpTerminalAuthStopRequest {
  auth_session_id: string
}

export interface AcpSessionOpenRequest {
  cwd: string
  agent_id: string | null
}

export interface AcpPromptSendRequest {
  conversation_id: string
  message: string
  turn_id: string | null
  context_refs: WorkspaceReferenceRequest[] | null
  conversation_refs: string[] | null
}

export interface AcpSessionAttachRequest {
  conversation_id: string
  session_id: string
  cwd: string
}

/**
 * One knob the hosted agent exposes for a session.
 *
 * ACP has no model field: the model is one of these, with `category: 'model'`.
 * Which values a `select` accepts is the agent's to decide and changes under
 * us — picking a model re-derives which modes exist — so this is never
 * hardcoded, only rendered.
 */
export interface AcpConfigOptionInfoResponse {
  id: string
  name: string
  description: string | null
  /** `model` | `mode` | `effort` | … Advisory; `id` is the fallback. */
  category: string | null
  /** `select` | `boolean`. Only `select` is drawn as a picker. */
  type: string | null
  /** A value id for a select, a boolean for a toggle. */
  current_value: unknown
  options: AcpConfigOptionValueInfoResponse[]
}

export interface AcpConfigOptionValueInfoResponse {
  value: string
  name: string
  description: string | null
}

export type AcpConfigOptionListResponse = AcpConfigOptionInfoResponse[]

export interface AcpSessionConfigReadRequest {
  conversation_id: string
}

export interface AcpSessionConfigUpdateRequest {
  conversation_id: string
  config_id: string
  value: unknown
}

/**
 * A Claude Code session the agent found on this machine.
 *
 * camelCase because most of it is the ACP `SessionInfo` passed straight
 * through, the way `AcpConfigOptionInfoResponse` is.
 */
export interface AcpDiscoveredSessionInfoResponse {
  session_id: string
  /** Absolute, and where the session's work happened. */
  cwd: string
  /** The SDK's own summary: a `/rename` if there was one, else a generated
   *  line, else the first prompt. Absent for a session too new to have one. */
  title: string | null
  /** ISO 8601. */
  updated_at: string | null
  /**
   * The conversation here that already resumes this session.
   *
   * Sessions Meridian started come back in this list too — the adapter has no
   * way to leave them out — so they are marked rather than hidden.
   */
  owned_by: string | null
}

export type AcpDiscoveredSessionListResponse = AcpDiscoveredSessionInfoResponse[]

/** Complete discovery scope. `agent_id: null` uses default; `cwd: null` means every project. */
export interface AcpSessionListRequest {
  agent_id: string | null
  cwd: string | null
}

/** Complete description of the discovered session selected for import. */
export interface AcpImportSessionRequest {
  agent_id: string | null
  session_id: string
  cwd: string
  title: string | null
  updated_at: string | null
}

/** What one import produced. */
export interface AcpImportSessionResponse {
  conversation_id: string
  /**
   * Only the tail of the session came back.
   *
   * Above 5 MiB the Claude Agent SDK replays just what follows the last
   * compaction — no flag, no warning, no marker on the wire. The one signal is
   * its own summary at the head of the recital, and this is the only place the
   * user will ever be told.
   */
  truncated: boolean
  messages: number
}

/** Which agent session a hosted conversation follows, and where it works. */
export interface AcpConversationSessionInfoResponse {
  agent_id: string
  cwd: string
  /** `null` for a conversation from before the session table existed, which is
   *  exactly the one worth attaching to something. */
  acp_session_id: string | null
}

/**
 * When a queued message is handed to the agent.
 *
 * Not urgency levels — two different points in the run. `follow_up` waits for
 * the turn to reach an ending and then starts a new one; `interject` goes in at
 * the next point the agent accepts input, between rounds of the turn already
 * going. Claude Code offers only the second, which makes every thought you
 * queue while something long runs an interruption.
 */
export type QueueDelivery = 'follow_up' | 'interject'

export interface QueuedPromptCreateRequest {
  conversation_id: string
  content: string
  delivery: QueueDelivery
  context_refs: WorkspaceReferenceRequest[] | null
  conversation_refs: string[] | null
}

export interface QueuedPromptUpdateRequest {
  conversation_id: string
  id: string
  delivery: QueueDelivery
}

export interface QueuedPromptDeleteRequest {
  conversation_id: string
  id: string
}

export interface QueuedPromptReorderRequest {
  conversation_id: string
  ids: string[]
}

/**
 * Where a queued message has got to. Derived on the backend from which
 * timestamps are set, never stored — see the migration.
 *
 * `in_doubt` is the one worth drawing differently: it was handed over and what
 * became of it is not known. It is never sent again, and it stops everything
 * behind it until the agent has been told about it.
 */
export type QueueState = 'queued' | 'in_doubt' | 'settled' | 'held'

export interface QueuedPromptInfoResponse {
  id: string
  conversation_id: string
  content: string
  delivery: QueueDelivery
  position: number
  created_at: number
  dispatched_at: number | null
  dispatched_turn_id: string | null
  settled_at: number | null
  settled_message_id: string | null
  held_at: number | null
  reported_at: number | null
}

/** Whose background task it is: this app's own `run_command`, or a hosted
 *  ACP session's. */
export type BackgroundRunner = 'native' | 'acp'
export type BackgroundKind = 'command' | 'agent'
/** `lost` was running when the process watching it died; how it ended is
 *  unknown. */
export type BackgroundState = 'running' | 'completed' | 'failed' | 'stopped' | 'lost'

/** A command that outlives the turn that started it. See
 *  `meridian_core::background`. */
export interface BackgroundTaskInfoResponse {
  id: string
  conversation_id: string
  runner: BackgroundRunner
  kind: BackgroundKind
  command: string | null
  description: string | null
  state: BackgroundState
  exit_code: number | null
  ended_reason: string | null
  output_bytes: number
  output_truncated: boolean
  started_at: number
  ended_at: number | null
  /** Whether the model has been told this task ended. */
  notified: boolean
}

/** How many commands a conversation has running. */
export interface BackgroundTaskCountInfoResponse {
  conversation_id: string
  running: number
}

/** A slice of a background task's output, from `offset`. */
export interface BackgroundTaskOutputInfoResponse {
  task: BackgroundTaskInfoResponse
  offset: number
  content: string
  next_offset: number
  total_bytes: number
}

export interface BackgroundTaskStopRequest {
  conversation_id: string
  id: string
}

export interface BackgroundTaskOutputReadRequest {
  conversation_id: string
  id: string
  offset: number
}

/** `conversationId: null` is the welcome composer, before a conversation exists. */
export interface ComposerDraftReadRequest {
  conversation_id: string | null
}

export interface ComposerDraftAttachmentRequest {
  /** Absolute, on the host. Browser `File`s and `content://` grants are never sent. */
  path: string
  name: string
}

export interface ComposerDraftUpsertRequest {
  conversation_id: string | null
  body: string
  attachments: ComposerDraftAttachmentRequest[]
  conversation_refs: string[]
  /** Strictly increasing per composer; a lower or equal one changes nothing. */
  revision: number
}

export interface ComposerDraftDeleteRequest {
  conversation_id: string | null
  revision: number
}

export interface ComposerDraftAttachmentInfoResponse {
  path: string
  name: string
  /** Whether the file is still there when the draft is read. */
  exists: boolean
}

export interface ComposerDraftConversationRefInfoResponse {
  id: string
  title: string | null
  /** `false` once the referenced conversation has been deleted. */
  exists: boolean
}

export interface ComposerDraftInfoResponse {
  conversation_id: string | null
  body: string
  attachments: ComposerDraftAttachmentInfoResponse[]
  conversation_refs: ComposerDraftConversationRefInfoResponse[]
  revision: number
  updated_at: number
}

/** `revision` is what is stored now: the requested one when `applied`, the newer winner otherwise. */
export interface ComposerDraftWriteResponse {
  applied: boolean
  revision: number
}

/** What the settings page learned by starting the adapter and greeting it. */
export interface AcpCheckResponse {
  ok: boolean
  agent: string | null
  protocol_version: number | null
  load_session: boolean
  resume_session: boolean
  list_sessions: boolean
  close_session: boolean
  http_mcp: boolean
  supports_logout: boolean
  supports_terminal_auth: boolean
  supports_auto_review: boolean
  auth_methods: AcpAuthMethodInfoResponse[]
  error: string | null
}

/** A step on the active path that was answered more than once. */
export interface BranchPointInfoResponse {
  /** The version currently on the path. */
  message_id: string
  /** 0-based position among `sibling_ids`. */
  index: number
  total: number
  /** Every version, oldest first, so paging is stable across reloads. */
  sibling_ids: string[]
}

export type BranchPointListResponse = BranchPointInfoResponse[]

/** One snapshot of a conversation: the active path plus where it can be paged.
 *  Returned whole so the two can never disagree on screen. */
export interface MessageTreeResponse {
  messages: MessageListResponse
  head_message_id: string | null
  branches: BranchPointListResponse
}

export interface MessageBranchSwitchRequest {
  conversation_id: string
  message_id: string
}

export interface MessageDeleteRequest {
  conversation_id: string
  id: string
}

/** Ids must match `agent::modes` on the Rust side. */
export type ChatMode = 'work' | 'plan'

/** Persisted and wire-visible kinds for a conversation snapshot. */
export type ConversationAgentKind = 'explore' | 'agent' | 'acp' | 'remote_agent' | 'plan_review' | 'impl_review'

/** The only two kinds a `run_agent` delegated run can create. */
export type SubAgentKind = 'explore' | 'agent'

export interface ToolCallDisplay {
  call_id: string
  tool_name: string
  arguments: string
  /** `orphaned` is a call the transcript shows as unanswered while nothing is
   *  waiting for a decision on it — its turn died. In the database it looks
   *  exactly like a pending call, so only the live registry tells them apart,
   *  and only a pending one gets buttons.
   *
   *  `queued` is never stored and never arrives in an event. A reply's calls run
   *  one at a time in the order the model wrote them, so only the first
   *  unanswered one is doing anything; the rest read as `running` from the
   *  transcript and are corrected at render from their position. Keeping it out
   *  of the store is the point — a stored copy would have to be promoted every
   *  time a result landed, and would be wrong in between.
   *
   *  `awaiting_parent` is a delegated run's call, seen from inside the
   *  sub-agent. It is genuinely waiting on a person, but not on anyone reading
   *  this transcript — the question was put on the card that spawned the run,
   *  which is where somebody is actually looking. Drawn without buttons, so
   *  there is only ever one place an answer can come from. */
  status:
    'pending' | 'approved' | 'denied' | 'running' | 'queued' | 'completed' | 'error' | 'orphaned' | 'awaiting_parent'
  result?: string
  /** Why sending an answer to this call's question failed, as the backend
   *  said it. Frontend-only and never stored: set beside `orphaned` when the
   *  approve/deny/answer request was refused, so the card says what went wrong
   *  rather than only that nothing is listening. */
  answer_error?: string
  /** What the buttons answer with while this call is `pending`. Minted by the
   *  backend per approval rather than taken from the provider's call id, which
   *  some OpenAI-compatible gateways reuse. A pending call without one cannot
   *  be answered, and is shown as `orphaned` rather than falling back to
   *  `call_id`. */
  approval_id?: string
  /** A durable plan review associated with this call. Unlike `approval_id`,
   *  this survives process restarts and never addresses an in-memory waiter. */
  plan_review_id?: string
  /** Present exactly when this call is asking to run outside the sandbox:
   *  because the sandbox refused it, or because the settings that say where it
   *  runs could not be read. The retry reuses the original call id. */
  retry?: ApprovalEscalation
  /** Escalation context reported by a hosted ACP agent's automatic reviewer. */
  acp_escalation?: AcpApprovalEscalation
  /** Set on a `run_agent` call once its run exists. */
  sub_agent?: SubAgentRunDisplay
  /** A question the delegated run is asking. It belongs to a tool call in
   *  another conversation, so it arrives as a whole rather than as a status on
   *  this card — this card's own status stays `running`, because `run_agent`
   *  really is still going. */
  nested_approval?: NestedApproval
  /** Set when this call was decided by the automatic reviewer rather than by a
   *  person. Shown beside the status so a denial does not read as the model
   *  giving up on its own. */
  auto_review?: AutoReviewVerdictInfoResponse
  /** What a hosted agent said this Edit/Write changed, one entry per hunk.
   *  Preferred over the diff derived from the arguments when present: it
   *  carries the file's pre-overwrite text and each hunk's line. */
  diffs?: ToolCallDiffInfoResponse[]
  /** Files the tool returned beside `result`. Absent when there were none. */
  media?: ToolMediaResponse[]
}

/** One hunk of the diff a hosted agent reported. `old_text` is null for a
 *  file that did not exist; `line` is the hunk's first line after the edit,
 *  null when the adapter did not say. */
export interface ToolCallDiffInfoResponse {
  path: string
  old_text: string | null
  new_text: string
  line: number | null
}

/** The delegated run a `run_agent` call started. */
export interface SubAgentRunDisplay {
  /** Where it is happening. Hidden from the sidebar; reachable only from here. */
  conversation_id: string
  /** The run itself. The card counts steps against this rather than against the
   *  conversation, whose later turns may be a follow-up chat. */
  turn_id: string
  kind: SubAgentKind
  /** Assistant iterations — how many times the model was asked. From the
   *  snapshot; while the run is live the store's own counter is ahead of it. */
  steps: number
  /** How the run's turn ended, as the backend has it — `running` while it is
   *  going, `null` for a run whose turn row is gone. The card reads its verdict
   *  off this and parses the result's opening sentence only as a fallback. */
  status: TurnStatus | null
}

export interface ConversationSteerRequest {
  conversation_id: string
  text: string
}

/** A tool call inside a delegated run, waiting on the person watching the
 *  parent. */
export interface NestedApproval {
  approval_id: string
  /** The call id *in the sub-agent's conversation*. Never used to place this —
   *  the `run_agent` card is what places it — only to say what is being asked. */
  call_id: string
  tool_name: string
  arguments: string
  retry?: ApprovalEscalation
  /** Where to go to watch what led to the question. */
  sub_conversation_id?: string
}

/** One run of the agent loop, as the backend recorded it.
 *
 *  `status` is not a raw column. A turn that stopped without recording an
 *  ending leaves `running` behind, and only startup reconciliation rewrites
 *  that, so the stored value alone would have a turn that ended an hour ago
 *  read as one still going. The backend decides against its live register of
 *  what is running and sends the answer; there is nothing here that could
 *  ask — which is also why nothing here should read a cause into it. */
export interface TurnInfoResponse {
  id: string
  status: TurnStatus
  /** What it was doing when it last said anything: `streaming` |
   *  `awaiting_approval` | `running_tool` | `compacting`. Written before the
   *  thing it names, so on an interrupted turn this is where it died. */
  phase: TurnPhase | null
  /** The call `phase` refers to, when it refers to one. */
  phase_tool: string | null
  error: string | null
  started_at: number
  ended_at: number | null
  /** Aggregated from the immutable audit rows for this run. */
  usage: TurnUsageInfoResponse | null
  /** What set the turn going. `task_completion` and `agent_autonomous`
   *  have no question above them and start a group of their own. */
  trigger: TurnTrigger
}

export type TurnTrigger = 'user' | 'plan_continuation' | 'task_completion' | 'agent_autonomous'

export type TurnStatus = 'running' | 'waiting_review' | 'done' | 'cancelled' | 'failed' | 'interrupted'
export type TurnPhase = 'streaming' | 'awaiting_approval' | 'running_tool' | 'compacting'

export type TurnPricingStatus = 'exact' | 'estimated' | 'lower_bound' | 'subscription' | 'external' | 'unavailable'

/** The backend-priced usage of one agent-loop run. Cost fields are outputs,
 *  never rates for the frontend to apply to the token fields. */
export interface TurnUsageInfoResponse {
  messages: number
  /** Replies where the provider supplied none of the token usage fields. */
  missing_token_usage_messages: number
  /** Replies missing either input or output token usage. */
  incomplete_token_usage_messages: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  server_tool_calls: number
  input_cost: DecimalString | null
  output_cost: DecimalString | null
  cache_cost: DecimalString | null
  tool_cost: DecimalString | null
  total_cost: DecimalString | null
  unpriced_token_messages: number
  unpriced_input_messages: number
  unpriced_output_messages: number
  unpriced_cache_messages: number
  unpriced_tool_messages: number
  estimated_token_messages: number
  estimated_tool_messages: number
  estimated_messages: number
  unpriced_messages: number
  metered_messages: number
  subscription_messages: number
  external_messages: number
  pricing_status: TurnPricingStatus
}

export type PlanDocumentState = 'drafting' | 'reviewing' | 'approved' | 'done'
export type PlanReviewStatus = 'pending' | 'approved' | 'changes_requested' | 'orphaned'
export type PlanRevisionAuthorKind = 'assistant' | 'user_suggestion' | 'legacy'
export type PlanReviewDraftMode = 'rich' | 'source'
export type PlanCommentState = 'draft' | 'active' | 'orphaned' | 'submitted' | 'deleted'
export type PlanFileSyncState = 'pending' | 'applied' | 'conflict'

export interface PlanProseMirrorRange {
  kind: 'prosemirror_range'
  from: number
  to: number
  quote: string
  prefix: string
  suffix: string
}

export interface PlanSourceRange {
  kind: 'source_range'
  from: number
  to: number
  quote: string
  prefix: string
  suffix: string
}

export type PlanCommentAnchor = PlanProseMirrorRange | PlanSourceRange

export interface PlanDocumentInfoResponse {
  id: string
  conversation_id: string
  state: PlanDocumentState
  head_revision_id: string | null
  approved_revision_id: string | null
  working_generation: number
  file_rel_path: string
  file_sync_state: PlanFileSyncState
  created_at: number
  updated_at: number
}

export interface PlanRevisionInfoResponse {
  id: string
  document_id: string
  revision_no: number
  parent_revision_id: string | null
  author_kind: PlanRevisionAuthorKind
  content_markdown: string
  content_sha256: string
  patch: string | null
  responding_to_suggestion_revision_id: string | null
  assistant_message_id: string | null
  provider_call_id: string | null
  editor_json: JsonValue | null
  created_at: number
}

export type PlanRevisionListResponse = PlanRevisionInfoResponse[]

export interface PlanReviewSessionInfoResponse {
  id: string
  document_id: string
  submitted_revision_id: string
  state: PlanReviewStatus
  decision_id: string | null
  suggestion_revision_id: string | null
  assistant_message_id: string
  provider_call_id: string
  turn_id: string
  lock_version: number
  created_at: number
  updated_at: number
}

export interface PlanReviewSummaryInfoResponse {
  review_id: string
  conversation_id: string
  document_id: string
  revision_id: string
  assistant_message_id: string
  provider_call_id: string
  turn_id: string
  status: PlanReviewStatus
  lock_version: number
}

export type PlanReviewSummaryListResponse = PlanReviewSummaryInfoResponse[]

export interface PlanReviewDraftInfoResponse {
  review_id: string
  base_revision_id: string
  generation: number
  mode: PlanReviewDraftMode
  base_editor_json: JsonValue | null
  draft_editor_json: JsonValue | null
  source_text: string | null
  base_normalized_markdown: string
  draft_normalized_markdown: string
  draft_sha256: string
  global_note: string | null
  selection: PlanCommentAnchor | null
  editor_schema_version: number | null
  editor_schema_hash: string | null
  created_at: number
  updated_at: number
}

export interface PlanCommentInfoResponse {
  id: string
  review_id: string
  position: number
  state: PlanCommentState
  anchor: PlanCommentAnchor
  body: string
  created_at: number
  updated_at: number
}

export type PlanCommentListResponse = PlanCommentInfoResponse[]

export interface PlanReviewInfoResponse {
  document: PlanDocumentInfoResponse
  review: PlanReviewSessionInfoResponse
  submitted_revision: PlanRevisionInfoResponse
  parent_revision: PlanRevisionInfoResponse | null
  draft: PlanReviewDraftInfoResponse
  comments: PlanCommentListResponse
}

export interface PlanReviewReadRequest {
  review_id: string
}

export interface PlanRevisionListRequest {
  document_id: string
}

export interface PlanCommentDraftRequest {
  id: string
  state: PlanCommentState
  anchor: PlanCommentAnchor
  body: string
}

export interface PlanReviewDraftSaveRequest {
  review_id: string
  expected_generation: number
  mode: PlanReviewDraftMode
  base_editor_json: JsonValue | null
  base_normalized_markdown: string
  editor_json: JsonValue | null
  source_text: string | null
  normalized_markdown: string
  comments: PlanCommentDraftRequest[]
  global_note: string | null
  selection: PlanCommentAnchor | null
  editor_schema_version: number | null
  editor_schema_hash: string | null
  editor_schema_fallback: {
    from_version: number
    from_hash: string | null
  } | null
}

export interface PlanReviewDraftSaveResponse {
  review_id: string
  generation: number
  draft_sha256: string
  updated_at: number
}

export interface PlanReviewDraftDeleteRequest {
  review_id: string
  expected_generation: number
}

export type PlanReviewDecisionAction = 'approve' | 'request_changes'
export type PlanApprovalMode = 'default' | 'accept_edits'

export interface PlanReviewDecisionRequest {
  review_id: string
  decision_id: string
  expected_generation: number
  expected_draft_hash: string
  action: PlanReviewDecisionAction
  approval_mode: PlanApprovalMode | null
  clear_context: boolean
}

export interface PlanReviewDecisionResponse {
  review_id: string
  state: PlanReviewStatus
}

export interface PlanFileConflictResolveRequest {
  document_id: string
  action: 'restore_db'
}

/** A conversation as of one instant.
 *
 *  Replaces three parallel requests. Those could interleave with a running turn
 *  — the tree fetched before a tool result landed, the turns after — and the
 *  result was a conversation that was never true at any moment. */
export interface ConversationSnapshotResponse {
  conversation: ConversationInfoResponse
  tree: MessageTreeResponse
  turns: TurnListResponse
  pending_approvals: PendingApprovalListResponse
  /** Plan reviews on the active transcript path, including settled reviews so
   *  historical cards remain navigable after a reload. */
  plan_reviews: PlanReviewSummaryListResponse
  /** Empty for every conversation that has never delegated. */
  sub_agent_runs: SubAgentRunListResponse
  /** What a hosted Claude Code session reported about itself — failures and
   *  warnings at their latest revision. Empty for a native conversation. */
  acp_notices: AcpSessionNoticeListResponse
}

/** The group a hosted session's incident belongs to. Drives the icon and
 *  nothing else; the text is the message. */
export type AcpNoticeCategory = 'connection' | 'access' | 'limit' | 'request' | 'service' | 'unknown'
/** A `warning` never ended a turn; an `error` needs a person or another request. */
export type AcpNoticeSeverity = 'warning' | 'error'
/** What the adapter recommends. The app decides which it can offer. */
export type AcpNoticeAction = 'retry' | 'login' | 'new_session'

/** One incident a hosted Claude Code session reported, at its latest revision.
 *  Keyed by `notice_id` — the adapter's own id — and replaced in place when a
 *  higher `revision` arrives. `turn_id` is null for a session-scoped one. */
export interface AcpSessionNoticeInfoResponse {
  id: string
  conversation_id: string
  turn_id: string | null
  notice_id: string
  revision: number
  category: AcpNoticeCategory
  severity: AcpNoticeSeverity
  title: string
  details: string | null
  reason: string | null
  actions: AcpNoticeAction[]
  created_at: number
  updated_at: number
}

export type AcpSessionNoticeListResponse = AcpSessionNoticeInfoResponse[]

export interface ConversationSnapshotRequest {
  conversation_id: string
}

export type TurnListResponse = TurnInfoResponse[]
export type SubAgentRunListResponse = SubAgentRunInfoResponse[]

/** One delegated run, as the conversation that started it sees it. */
export interface SubAgentRunInfoResponse {
  conversation_id: string
  /** Which `run_agent` call started it — both halves, because a provider call
   *  id repeats across the rows of one conversation. */
  spawned_by_message_id: string | null
  spawned_by_call_id: string | null
  spawned_turn_id: string | null
  agent_kind: SubAgentKind
  title: string | null
  steps: number
  /** Already folded against the live register, so `running` here means running.
   *  `null` when the delegating turn's row has gone. */
  status: TurnStatus | null
}

/** A tool call the backend is still holding a turn open for. Recovered on load,
 *  since the streamed event that first announced it is gone by then. */
export interface PendingApprovalInfoResponse {
  approval_id: string
  /** Which conversation this view belongs to. Redundant inside a snapshot,
   *  which was asked for one; the whole point in `allPendingApprovals`, where a
   *  question has no transcript around it to say where it came from. */
  conversation_id: string
  /** The row the card hangs off *in this conversation*. For a delegated run the
   *  parent names its own `run_agent` row and the sub-agent names the row the
   *  call is on. */
  assistant_message_id: string
  provider_call_id: string
  tool_name: string
  /** What the tool was called with. Sent rather than read off the transcript,
   *  because a delegated call's row is in another conversation. */
  arguments: string
  /** Non-null only when this asks to run an already-asked call outside the
   *  sandbox — the same value the announcing event carried. */
  retry: ApprovalRetry | null
  /** Escalation context reported by a hosted ACP agent's automatic reviewer. */
  acp_escalation: AcpApprovalEscalation | null
  /** When the backend registered the question, in epoch milliseconds — the
   *  same value its announcing event carried. */
  asked_at: number
  /** Shown here, answered elsewhere: this belongs to a delegated run and the
   *  card draws without buttons. */
  bubbled: boolean
  /** Which `run_agent` call to nest the card under. Non-null only in the parent's view. */
  parent_call_id: string | null
  /** Where the delegated run can be watched. Non-null only in the parent's view. */
  sub_conversation_id: string | null
}

/** Why a call already put to the user is being put to them again, as a
 *  request to run it outside the sandbox. */
export type ApprovalRetryKind = 'sandbox_denied' | 'settings_unreadable'

/** The escalation as a card needs it: which kind, and the sandbox's output (a
 *  denial) or the read error (unreadable settings). */
export interface ApprovalEscalation {
  kind: ApprovalRetryKind
  reason: string
}

export interface ApprovalRetry extends ApprovalEscalation {
  /** The call this retries. Currently equals the provider call id — a retry
   *  reuses it. */
  origin_call_id: string
}

/** Escalation context reported by a hosted ACP agent's automatic reviewer
 *  (for example Antigravity's `_meta.antigravity.autoReview`). */
export interface AcpApprovalEscalation {
  mode: string | null
  trigger_type: string | null
  reason: string | null
}

export type ApprovalDecisionInput =
  { kind: 'approve' } | { kind: 'deny'; reason: string | null } | { kind: 'respond'; response: string }

export interface ApprovalDecisionRequest {
  approval_id: string
  decision: ApprovalDecisionInput
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; data: ToolCallDisplay }
  | { type: 'sticker'; sticker_id: string; name?: string }

export type ToolCallKind = 'function'

export interface ToolCallFunctionResponse {
  name: string
  arguments: string
}

export interface ToolCallInfoResponse {
  id: string
  type: ToolCallKind
  function: ToolCallFunctionResponse
}

export type OpenAIToolCall = ToolCallInfoResponse

export interface UploadedImageResponse {
  url: string
}

export interface UploadedFileResponse {
  url: string
  mime_type: string
  name: string
}

export type UploadFileResponse =
  { type: 'image_url'; image_url: UploadedImageResponse } | { type: 'file'; file: UploadedFileResponse }

export type MessageRating = -1 | 1

export interface MessageRatingUpdateRequest {
  id: string
  rating: MessageRating | null
}

export type ConversationExportFormat = 'sft' | 'dpo'

export interface ConversationExportRequest {
  conversation_id: string
  format: ConversationExportFormat
  output_path: string | null
}

export interface MessageMediaExportRequest {
  conversation_id: string
  /** A `file://` URI from a tool row's media of this conversation. */
  uri: string
  output_path: string
}

export interface ConversationExportResponse {
  path: string
}

export type MessageFileUploadSource =
  | { kind: 'path'; file_path: string }
  | {
      kind: 'bytes'
      file_name: string
      /** The file's bytes, base64-encoded — Android has no raw IPC, and one
       *  encoding shared by every platform beats a fast path only some have. */
      data_base64: string
    }

export interface MessageFileUploadRequest {
  conversation_id: string
  source: MessageFileUploadSource
}

export interface LocalImagePreviewRequest {
  file_path: string
}

export interface LocalImagePreviewResponse {
  mime_type: string
  data_base64: string
}

export interface VoiceModelStatusInfoResponse {
  installed: boolean
  path: string | null
  size_bytes: number
  downloading: boolean
}

export interface VoiceModelDownloadRequest {
  url: string | null
}

export interface VoiceModelImportRequest {
  archive_path: string
}

export type VoiceAssistPttKey = 'right_alt' | 'right_ctrl' | 'f9' | 'disabled'
export type VoiceAssistToggleShortcut = 'ctrl_shift_space' | 'alt_shift_space' | 'double_tap_only' | 'disabled'
export type ComputerUseExecutionMode = 'background' | 'foreground'
export type VoiceAssistSessionMode = 'idle' | 'ptt' | 'continuous'

export interface VoiceAssistConfigInfoResponse {
  enabled: boolean
  ptt_key: VoiceAssistPttKey
  toggle_shortcut: VoiceAssistToggleShortcut
  double_tap_toggle: boolean
  barge_in_enabled: boolean
  execution_mode: ComputerUseExecutionMode
  pointer_feedback: boolean
}

export interface VoiceAssistConfigUpdateRequest {
  enabled: boolean
  ptt_key: VoiceAssistPttKey
  toggle_shortcut: VoiceAssistToggleShortcut
  double_tap_toggle: boolean
  barge_in_enabled: boolean
  execution_mode: ComputerUseExecutionMode
  pointer_feedback: boolean
}

export interface VoiceAssistPendingApprovalInfoResponse {
  approval_id: string
  tool_name: string
  summary: string
  target_label: string | null
}

export interface VoiceAssistHudStateResponse {
  visible: boolean
  mode: VoiceAssistSessionMode
  phase: string
  status_text: string
  partial_transcript: string
  final_transcript: string
  assistant_reply: string
  speaking: boolean
  peak: number
  conversation_id: string | null
  execution_mode: ComputerUseExecutionMode
  target_window: string | null
  error: string | null
  pending_approval: VoiceAssistPendingApprovalInfoResponse | null
}

export interface VoiceAssistStartRequest {
  mode: VoiceAssistSessionMode
}

export interface VoiceAssistStopRequest {
  cancel_turn: boolean
}

export interface VoiceAssistTextSubmitRequest {
  text: string
}

export interface VoiceAssistHudFocusableRequest {
  focusable: boolean
}

export interface VoiceProbeEchoRequest {
  sample_rate: number
  pcm: string
}

export type VoiceTranscriptStatus = 'ok' | 'too_short' | 'empty'

export interface VoiceTranscriptResponse {
  status: VoiceTranscriptStatus
  text: string
  duration_ms: number
}

export type MessageRole = 'user' | 'assistant' | 'tool' | 'context'
export type MessageSource = 'voice' | 'shell'

export interface MessageInfoResponse {
  id: string
  conversation_id: string
  /** `context` is background the backend injected and froze into the history —
   *  memories, mostly. Nobody said it, so it is not drawn: `chat-view` keeps
   *  only user and assistant rows. Its `content` and internal source metadata
   *  are redacted at the IPC boundary; the row remains only to preserve the
   *  branch shape. */
  role: MessageRole
  content: string
  provider_id: string | null
  model_id: string | null
  input_tokens: number | null
  output_tokens: number | null
  /**
   * Subsets of `input_tokens`, never additions to it — the provider layer
   * normalises every upstream to that contract. `null` is an upstream that said
   * nothing about caching, which is not the same as one that said nothing was
   * cached; a hit rate that reads the first as a miss reports a silent provider
   * as a total cache failure.
   */
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  /** Which upstream answered, by the name it had at the time. */
  provider_name: string | null
  /** Parsed persisted message blocks/tool calls. SQLite's JSON encoding does not cross IPC. */
  tool_calls: ToolCallInfoResponse[] | null
  tool_call_id: string | null
  sort_order: number
  created_at: number
  reasoning_content: string | null
  rating: MessageRating | null
  is_compact_summary: boolean
  /** The message this one answers or follows. Siblings under one parent are
   *  alternative versions of the same step. Null marks a root. */
  parent_id: string | null
  /** How the message was produced: null for typed, `voice` for speech input,
   *  `shell` for a literal user-authored `!` command. */
  source: MessageSource | null
  /** Platform id of whoever sent this, on surfaces where more than one person
   *  can speak. Null on desktop rows, which have a single implicit author, and
   *  on history written before speakers were attributed. The nickname is not
   *  stored alongside it — nicknames change, so they are looked up separately. */
  sender_id: number | null
  /** Only on compaction summaries: the first message the summary stands in
   *  front of. */
  compact_anchor_id: string | null
  /** Which run of the agent loop wrote this row. Null on rows written before
   *  turns were recorded, and on compaction summaries, which belong to no one
   *  turn's output. */
  turn_id: string | null
  /** Only on `role: 'tool'` rows: `success` | `denied` | `error`. Null reads as
   *  success — rows written before the column existed all claimed as much. */
  tool_outcome: ToolOutcome | null
  /** Automatic-review verdicts keyed by provider call id. */
  auto_review: Record<string, AutoReviewVerdictInfoResponse> | null
  /** The diff a hosted agent reported per Edit/Write call, keyed by call id.
   *  Null on every row the agent reported nothing for. */
  tool_diffs: Record<string, ToolCallDiffInfoResponse[]> | null
  /** Frozen context bound to this branch. The raw body is fetched separately
   *  and never travels in an ordinary transcript snapshot. */
  context_items: MessageContextInfoResponse[]
  /** Pictures and other files a tool returned beside `content`, on a tool
   *  row; empty everywhere else. `content` is then only the text part. */
  tool_media: ToolMediaResponse[]
  /** Milliseconds from the request going out to the first model token on this
   *  row (visible text, thinking, or a tool-call start). Null until a native
   *  stream records it. */
  ttft_ms: number | null
  /** Milliseconds from that first token to the stream ending. */
  generation_ms: number | null
}

/** A transcript row after the front end has derived its renderable blocks. */
export interface MessageViewModel extends MessageInfoResponse {
  _blocks?: ContentBlock[]
}

/** What an automatic reviewer decided about one tool call.
 *
 *  `outcome: 'unreadable'` is neither an approval nor a refusal: the review ran
 *  and produced nothing usable, so the decision fell back to whoever was
 *  watching. It is recorded because a review that cost money and answered
 *  nothing is worth being able to see. */
export type AutoReviewOutcome = 'allow' | 'deny' | 'unreadable'
export type AutoReviewRisk = 'low' | 'medium' | 'high' | 'critical'
export type AutoReviewAuthorization = 'unknown' | 'low' | 'medium' | 'high'
export type AutoReviewStage = 'quick' | 'investigate'

export interface AutoReviewEvidenceInfoResponse {
  tool: string
  arguments: string
}

export interface AutoReviewVerdictInfoResponse {
  outcome: AutoReviewOutcome
  risk: AutoReviewRisk | null
  authorization: AutoReviewAuthorization | null
  rationale: string | null
  /** `quick` for the single-request pass, `investigate` when it went and read
   *  the repository before deciding. */
  stage: AutoReviewStage | null
  model: string | null
  /** What the escalating pass looked at, in the order it looked. */
  evidence: AutoReviewEvidenceInfoResponse[]
}

export interface AssistantInfoResponse {
  id: string
  name: string
  description: string | null
  avatar: string | null
  system_prompt: string
  provider_id: string | null
  model_id: string | null
  temperature: number | null
  top_p: number | null
  max_tokens: number | null
  is_default: boolean
  sort_order: number
  created_at: number
  updated_at: number
  context_limit: number
  compact_keep_recent_tokens: number
  enabled_tools: string[] | null
  thinking_enabled: boolean
  thinking_budget: number | null
  auto_compact_enabled: boolean
  cache_ttl: PromptCacheTtl | null
  cache_expiry_policy: CacheExpiryPolicy
  cache_max_warm_count: number
  cache_compact_min_tokens: number
  logical_model_id: string | null
  deployment_id: string | null
}

/** Closed prompt-cache TTL/retention options supported by upstream providers. */
export type PromptCacheTtl = '5m' | '1h' | 'in_memory' | '24h'

/** What Meridian should do right before a conversation's prompt cache expires. */
export type CacheExpiryPolicy = 'off' | 'warm' | 'compact' | 'warm_then_compact'

/** Effort tiers a model can advertise, ascending. Mirrors EFFORT_LADDER in the Rust catalog. */
export type ThinkingEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ThinkingLevel = 'default' | 'off' | ThinkingEffort

/** Stored conversation values never contain the UI-only inheritance sentinel. */
export type StoredThinkingLevel = Exclude<ThinkingLevel, 'default'>

/** Provider-specific wire shape used to enable or disable model reasoning. */
export type ThinkingStyle = 'none' | 'effort_only' | 'budget' | 'adaptive' | 'always_on' | 'toggle_off'

export type ProviderApiFormat =
  | 'chat_completions'
  | 'responses'
  | 'gemini_generate_content'
  | 'gemini_interactions'
  | 'gemma_tool'
  | 'litert_lm'
  | 'media_native'
export type ProviderCredentialKind =
  'api_key' | 'google_vertex_service_account' | 'codex_cli' | 'chatgpt_oauth' | 'none'
export type ProviderTransportProfile = 'standard' | 'chatgpt_codex' | 'local_native'
export type ProviderType = 'openai' | 'anthropic' | 'deepseek' | 'xai' | 'google' | 'litert_lm' | 'media'

export type LocalInferenceBackend = 'auto' | 'cpu' | 'gpu' | 'npu'
export type LocalModelBackend = 'cpu' | 'gpu' | 'npu'
export type LocalModelKind = 'unknown' | 'llm' | 'embedding'
export type LocalModelModality = 'text' | 'vision' | 'audio' | 'video'
export type LocalModelNpuBrand = 'qualcomm' | 'google_tensor' | 'mediatek' | 'intel' | 'samsung'
export type LocalModelSamplerType = 'top_k' | 'top_p' | 'greedy'

export interface LocalModelModalityInfoResponse {
  modality: LocalModelModality
  preferred_backends: LocalModelBackend[]
  npu_brand: LocalModelNpuBrand | null
  soc_name: string | null
}

export interface LocalModelSamplerInfoResponse {
  sampler_type: LocalModelSamplerType
  temperature: number
  top_k: number
  top_p: number
}

export interface LocalModelInfoResponse {
  runtime_version: string
  file_name: string
  file_size_bytes: number
  revision: string
  requested_backend: LocalInferenceBackend
  resolved_backend: LocalModelBackend | null
  kind: LocalModelKind
  modalities: LocalModelModalityInfoResponse[]
  supports_thinking: boolean
  supports_function_calling: boolean
  supports_speculative_decoding: boolean
  sampler_defaults: LocalModelSamplerInfoResponse | null
  max_context_tokens: number | null
  is_dynamic_context: boolean
  max_vision_token_budget: number | null
  vision_signature_lengths: number[] | null
  embedding_signature_lengths: number[] | null
  embedding_dimension: number | null
  min_runtime_version: string | null
}

export interface LocalModelInspectRequest {
  model_path: string
  backend: LocalInferenceBackend
  force_refresh: boolean
}

export interface ProviderLocalModelReadRequest {
  provider_id: string
  force_refresh: boolean
}

export interface ProviderInfoResponse {
  id: string
  name: string
  provider_type: ProviderType
  base_url: string
  is_enabled: boolean
  sort_order: number
  created_at: number
  updated_at: number
  api_format: ProviderApiFormat
  /**
   * Which entry in the shipped vendor catalog this row is an instance of, or
   * null for one the catalog does not describe.
   *
   * Display and prefill only — it never decides how a request is sent, which is
   * `provider_type` plus `api_format`. Null is ordinary: hand-made providers and
   * anything pointing at a relay have it.
   */
  catalog_id: string | null
  /**
   * Where the credential comes from: `api_key`, a Google Vertex Service
   * Account JSON document, or one of the ChatGPT logins.
   *
   * Not an input to which adapter runs — two ways of signing in to ChatGPT
   * produce the same token on the same wire.
   */
  credential_kind: ProviderCredentialKind
  /**
   * How requests are shaped, and the third input to picking an adapter beside
   * `provider_type` and `api_format`. It exists because the format alone cannot
   * separate OpenAI's API from ChatGPT's Codex backend — both are `responses`.
   */
  transport_profile: ProviderTransportProfile
  /**
   * Which logo to draw, or null to derive one from `catalog_id`.
   *
   * Free text rather than a union, and the one field here that is: the value
   * names a mark in `@lobehub/icons`, a third-party set that gains and loses
   * entries between releases, so a closed union would refuse a row configured
   * under a later version of it. Nothing but the renderer reads it, and a name
   * the set does not know draws a generic mark.
   */
  icon: string | null
  /**
   * Whether requests to this row are shaped exactly the way Codex shapes its
   * own: no `temperature`, `top_p` or `max_output_tokens`, always
   * `include: ["reasoning.encrypted_content"]` and `parallel_tool_calls`, and
   * Codex's own request headers.
   *
   * For a Codex backend put behind an ordinary API key — a row configured here
   * as `openai` / `responses` / `standard`, because that is what it looks like
   * from outside. Meaningful only where `api_format` is `responses`; the
   * settings page offers it nowhere else.
   */
  codex_request_shape: boolean
  local_backend: LocalInferenceBackend | null
  capability_domain: CapabilityDomain
  config_json: Record<string, unknown> | null
}

/**
 * One vendor in the shipped catalog — the data behind "which service is this?".
 *
 * Mirrors `provider::catalog::CatalogEntry`. It describes and prefills; nothing
 * here decides how a request is sent.
 */
export interface ProviderCatalogWebsitesInfoResponse {
  official: string | null
  api_key: string | null
  docs: string | null
  models: string | null
}

export type CapabilityDomain = 'chat' | 'web_search' | 'tts' | 'embedding' | 'image_gen' | 'video_gen'

export type ConfigFieldKind = 'text' | 'secret' | 'select' | 'boolean' | 'file_path' | 'multiline_secret'

export interface ProviderCatalogConfigFieldOptionInfoResponse {
  value: string
  label: string
}

export interface ProviderCatalogConfigFieldInfoResponse {
  key: string
  label: string
  kind: ConfigFieldKind
  required: boolean
  secret: boolean
  default_value: string | null
  placeholder: string | null
  options: ProviderCatalogConfigFieldOptionInfoResponse[]
  visible_when_protocol: string[] | null
  visible_when_auth: string[] | null
}

export interface ProviderCatalogModelGroupInfoResponse {
  family: string
  ids: string[]
}

export interface ProviderCatalogEntryInfoResponse {
  id: string
  provider_type: ProviderType
  name: string
  icon: string
  domains: CapabilityDomain[]
  balance: boolean
  websites: ProviderCatalogWebsitesInfoResponse
  auth: ProviderCatalogAuthOptionInfoResponse[]
  config_fields: ProviderCatalogConfigFieldInfoResponse[]
  models: ProviderCatalogModelGroupInfoResponse[]
}

export type ProviderCatalogEntryListResponse = ProviderCatalogEntryInfoResponse[]

/**
 * A way of signing in, carrying the endpoint and dialect that come with it.
 *
 * Those live here rather than on the entry because they belong to the login:
 * OpenAI's API and ChatGPT's Codex backend are both `responses` and differ in
 * base URL, so one address per dialect cannot describe both.
 */
/**
 * Which ChatGPT account a Codex-backed provider is signed in as.
 *
 * Carries no token material. `codex_home` is shown because a GUI process need
 * not inherit a terminal's environment, which is the usual reason for "I am
 * logged in but the app says I am not".
 */
export type CodexAuthStorage = 'file' | 'keyring'

export interface CodexAuthStatusResponse {
  logged_in: boolean
  email: string | null
  plan: string | null
  /** Where the login actually lives. */
  storage: CodexAuthStorage | null
  codex_home: string | null
  /** Present when something is wrong, phrased as what to do about it. */
  problem: string | null
}

export interface ProviderCatalogAuthOptionInfoResponse {
  id: string
  credential_kind: ProviderCredentialKind
  transport_profile: ProviderTransportProfile
  /** A single entry means the dialect is not a choice, so no selector is drawn. */
  api_formats: ProviderApiFormat[]
  default_base_url: Partial<Record<ProviderApiFormat, string>>
}

export interface ProviderModelInfoResponse {
  id: string
  name: string
  suggested_canonical_id: string | null
  suggested_protocol: string | null
  suggested_domain: CapabilityDomain
}

export type ProviderModelListResponse = ProviderModelInfoResponse[]

export type McpTransport = 'stdio' | 'streamablehttp'

export interface McpToolPolicyOverrideResponse {
  scope: ToolScope | null
  loading: ToolLoading | null
  approval: ToolApprovalPolicy | null
}

export interface McpDefaultPolicyInfoResponse {
  scope: ToolScope
  loading: ToolLoading
  approval: ToolApprovalPolicy
}

export interface McpResolvedToolPolicyInfoResponse {
  scope: ToolScope
  loading: ToolLoading
  approval: ToolApprovalPolicy
  needs_always_reapproval: boolean
}

export interface McpServerInfoResponse {
  id: string
  name: string
  transport_type: McpTransport
  command: string | null
  args: string[] | null
  env: Record<string, string> | null
  url: string | null
  headers: Record<string, string> | null
  is_enabled: boolean
  default_policy: McpToolPolicyOverrideResponse | null
  tool_policies: Record<string, McpToolPolicyOverrideResponse> | null
  approved_always_tools: string[] | null
  sort_order: number
  created_at: number
  updated_at: number
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export interface McpServerToolInfoResponse {
  server_id: string
  server_name: string
  qualified_name: string
  name: string
  description: string
  input_schema: JsonValue
  enabled: boolean
  definition_tokens: number
  resolved_policy: McpResolvedToolPolicyInfoResponse
}

export type McpServerToolListResponse = McpServerToolInfoResponse[]

export type McpConnectionStateResponse = 'disconnected' | 'connecting' | 'connected'

/** Reported for servers the backend currently has an entry for. A server that
 *  is connected but exposes no tools is still connected — which is exactly what
 *  guessing from the tool list got wrong. */
export interface McpConnectionStatusInfoResponse {
  server_id: string
  state: McpConnectionStateResponse
  tool_count: number
}

export type McpConnectionStatusListResponse = McpConnectionStatusInfoResponse[]

export type McpToolSource = 'builtin' | 'mcp'
export type McpToolScope = 'any' | 'group' | 'private'

export interface McpToolInfoResponse {
  name: string
  description: string
  source: McpToolSource
  server_name: string | null
  admin_only: boolean | null
  needs_approval: boolean | null
  scope: McpToolScope | null
}

export type McpToolListResponse = McpToolInfoResponse[]

export interface AndroidPermissionsInfoResponse {
  accessibility_enabled: boolean
  media_projection_active: boolean
  notifications_granted: boolean
  promoted_notifications_granted: boolean
  manage_storage_granted: boolean
  microphone_granted: boolean
  camera_granted: boolean
  api_level: number
  shizuku_installed: boolean
  shizuku_running: boolean
  shizuku_granted: boolean
  shizuku_uid: number | null
  root_granted: boolean | null
  phone_use_backend: PhoneUseBackend
  virtual_display_enabled: boolean
  default_assistant_granted: boolean
}

export interface SafRootInfoResponse {
  uri: string
  display_name: string
  virtual_prefix: string
}

export type SafRootListResponse = SafRootInfoResponse[]

export interface WindowInsetsInfoResponse {
  top: number
  right: number
  bottom: number
  left: number
  ime_bottom: number
}

export type PlatformInfoResponse = 'android' | 'windows' | 'macos' | 'linux' | 'ios'

/** Families installed on this device, for the settings font picker. */
export type FontFamilyListResponse = string[]

/** The local hook endpoint configuration returned by the host. */
export interface HookConfigInfoResponse {
  enabled: boolean
  host: string
  port: number
  /** Minted by the backend on first save; the settings page only displays it. */
  token: string | null
  /** `"<provider_id>:<model_id>"`. Required — there is no sensible default for
   *  "which model reviews plans". */
  review_model: string | null
  /** Supplies temperature and thinking; the persona is always the review
   *  prompt. Null means the default assistant. */
  assistant_id: string | null
  timeout_secs: number
  /** Rounds before the gate stops blocking. `0` disables that limit — the
   *  stagnation check still ends a review that stops making progress. */
  max_rounds: number
}

/** Complete hook endpoint settings accepted by the host. Nullable keys remain required. */
export interface HookConfigUpdateRequest {
  enabled: boolean
  host: string
  port: number
  token: string | null
  review_model: string | null
  assistant_id: string | null
  timeout_secs: number
  max_rounds: number
}

export interface HookStatusInfoResponse {
  enabled: boolean
  running: boolean
  host: string
  port: number
  /** Where the plugin looks for us. Shown so a stuck setup can be diagnosed. */
  handshake_path: string | null
}

/** Remote-listener configuration returned by the host. */
export interface RemoteConfigInfoResponse {
  enabled: boolean
  /** `0.0.0.0` by default: a remote access server on loopback is reachable only
   *  by the machine that already has the app open. */
  host: string
  port: number
  /** Minted by the backend on first enable; the settings page only displays it.
   *  The backend refuses to bind a non-loopback address with a token shorter
   *  than 16 characters, which is why nothing here lets one be typed. */
  token: string | null
}

/** Complete remote-listener settings accepted by the host. Nullable keys remain required. */
export interface RemoteConfigUpdateRequest {
  enabled: boolean
  host: string
  port: number
  token: string | null
}

export interface RemoteStatusResponse {
  enabled: boolean
  running: boolean
  host: string
  port: number
  /** Live websocket connections. The one number that says whether the phone on
   *  the sofa is actually attached, which `running` does not. */
  connections: number
}

export interface CustomToolInfoResponse {
  id: string
  name: string
  description: string
  parameters_schema: Record<string, unknown>
  command: string
  args_template: string | null
  execution: CustomToolExecution | null
  working_directory: string | null
  timeout_ms: number | null
  permission: ToolPermission
  is_enabled: boolean
  sort_order: number
  created_at: number
  updated_at: number
}

export type SkillSource = 'official' | 'user' | 'assistant' | 'imported'

/** Index row for a skill directory on disk. The SKILL.md body is not part of
 *  the row; fetch it separately with `getSkillBody`. Two name pairs on purpose:
 *  `display_*` is what the user reads, `llm_*` is what reaches the model. */
export interface SkillInfoResponse {
  dir_name: string
  llm_name: string
  llm_description: string
  display_name: string
  display_description: string | null
  source: SkillSource
  is_enabled: boolean
  is_builtin: boolean
  mtime_hash: string | null
  created_at: number
  updated_at: number
}

/** Binding scope for a skill. Only `global` accepts a null anchor id. */
export type SkillLayer = 'global' | 'project' | 'assistant'

export type DeferredToolMode = 'none' | 'anthropic_deferred' | 'responses_client_search' | 'gemini_server_search'

export type InterleavedReasoningField = 'reasoning_content' | 'reasoning_details'

export type CapabilitySource = 'manual' | 'models_dev'

export interface ProviderCapabilitiesInfoResponse {
  supports_tools: boolean
  supports_streaming_tools: boolean
  supports_thinking: boolean
  /** False for always-thinking models such as Claude Opus 5.5 or Gemini 3.x. */
  supports_thinking_off: boolean
  /** Canonical IANA types this model can consume as native input. Empty means text only. */
  readable_mime_types: ReadableMime[]
  max_context_tokens: number | null
  max_output_tokens: number | null
  supports_temperature: boolean
  supports_top_p: boolean
  max_temperature: number | null
  thinking_style: ThinkingStyle
  /** Effort tiers this model accepts, ascending. Empty means no effort control. */
  supported_efforts: ThinkingEffort[]
  default_effort: ThinkingEffort | null
  supports_fast: boolean
  /** Optional wire headers required when fast mode is enabled (e.g. `anthropic-beta`). */
  fast_mode_headers: Record<string, string>
  /** Optional interleaved reasoning replay field on assistant tool-call turns. */
  interleaved_reasoning_field: InterleavedReasoningField | null
  supports_verbosity: boolean
  default_verbosity: CapabilityVerbosity | null
  /**
   * Provider-side tools this model *can* be asked to run, by wire type name.
   * What it will run is `ModelConfig.server_tools`, narrowed against this.
   * Empty on chat-completions, where no such thing exists.
   */
  server_tools: ServerToolKind[]
  supports_remote_compaction: boolean
  responses_lite: boolean
  /** Prompt-cache TTL/retention values this model accepts on the wire. Empty when not configurable. */
  supported_cache_ttls: PromptCacheTtl[]
  /** Default configurable cache TTL for this model, if any. */
  default_cache_ttl: PromptCacheTtl | null
  /** Implicit server-side cache TTL in seconds when the upstream does not accept an explicit TTL parameter. */
  default_cache_ttl_secs: number | null
  deferred_tool_mode: DeferredToolMode
  /** Estimated prompt tokens per inline image part for context budgeting. */
  image_token_estimate: number | null
  /** Estimated prompt tokens per non-image file attachment part. */
  file_token_estimate: number | null
}

export type CapabilityVerbosity = 'low' | 'medium' | 'high'

/** Closed set of input MIME types a model can declare as native-readable. */
export type ReadableMime =
  | 'image/jpeg'
  | 'image/png'
  | 'image/gif'
  | 'image/webp'
  | 'video/mp4'
  | 'video/webm'
  | 'audio/mpeg'
  | 'audio/wav'
  | 'audio/ogg'
  | 'application/pdf'

export const READABLE_MIMES: readonly ReadableMime[] = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'application/pdf',
] as const

/** Provider-side tools Meridian knows how to request. This is not an extension point. */
export type ServerToolKind = 'web_search' | 'google_search' | 'url_context' | 'x_search' | 'code_execution'

/** Closed patch shape persisted as JSON text but carried over IPC as an object. */
export interface ProviderCapabilityOverrides {
  supports_tools?: boolean
  supports_streaming_tools?: boolean
  supports_thinking?: boolean
  supports_thinking_off?: boolean
  readable_mime_types?: ReadableMime[]
  supports_temperature?: boolean
  supports_top_p?: boolean
  supports_fast?: boolean
  fast_mode_headers?: Record<string, string>
  interleaved_reasoning_field?: InterleavedReasoningField | null
  supports_verbosity?: boolean
  thinking_style?: ThinkingStyle
  supported_efforts?: ThinkingEffort[]
  server_tools?: ServerToolKind[]
  supports_remote_compaction?: boolean
  responses_lite?: boolean
  default_effort?: ThinkingEffort | null
  default_verbosity?: CapabilityVerbosity | null
  max_context_tokens?: number | null
  max_output_tokens?: number | null
  max_temperature?: number | null
  supported_cache_ttls?: PromptCacheTtl[]
  default_cache_ttl?: PromptCacheTtl | null
  default_cache_ttl_secs?: number | null
  deferred_tool_mode?: DeferredToolMode
  image_token_estimate?: number | null
  file_token_estimate?: number | null
}

/**
 * What a model is, independent of who serves it.
 *
 * The same Claude answers on Anthropic, Vertex and Azure; its window, what it
 * can be asked to do and usually its prices are facts about the model, held
 * once and pointed at by every provider that reaches it.
 */
export type RoutingPolicy = 'sticky_manual' | 'auto_failover_stateless' | 'user_opt_in_failover'

export type ProtocolCompliance =
  | { status: 'standard' }
  | { status: 'degraded'; expected: string[]; lost_capabilities: string[] }
  | { status: 'unknown' }

export interface ModelProfileInfoResponse {
  id: string
  /** What a person calls this model, which is rarely any provider's wire id. */
  name: string
  canonical_id: string | null
  capability_domain: CapabilityDomain
  family: string | null
  icon: string | null
  routing_policy: RoutingPolicy
  is_archived: boolean
  context_window: number
  compact_threshold: number
  max_output_tokens: number | null
  input_price: DecimalString | null
  output_price: DecimalString | null
  /** What a cache *read* costs. Blank means "priced like input". */
  cache_read_price: DecimalString | null
  /**
   * What a cache *write* costs, when it costs more than input. Anthropic
   * charges 1.25x for a five-minute entry and 2x for an hour; nobody else
   * charges a premium, which is what null means.
   */
  cache_write_price: DecimalString | null
  /** What a 1-hour TTL cache write costs (Anthropic 2x input). Null means unconfigured. */
  cache_write_1h_price: DecimalString | null
  /** Optional model-level default prompt cache TTL. Null follows catalog default. */
  cache_ttl: PromptCacheTtl | null
  /**
   * Rates that take over above a prompt size. An empty array means one price at
   * every size. Crossing a threshold re-prices the *whole* request, not the
   * excess.
   */
  pricing_tiers: PriceTier[]
  /** L2 capability patch derived from models.dev (refreshable without touching user overrides). */
  derived_capabilities: ProviderCapabilityOverrides | null
  /** Who manages L2 derived capabilities (`models_dev` vs `manual`). */
  capability_source: CapabilitySource | null
  /** L3 user-authored capability overrides; highest priority and never overwritten by sync. */
  capability_overrides: ProviderCapabilityOverrides | null
  /** How many provider deployments reach this model (0 is valid for standalone models). */
  model_count: number
  created_at: number
  updated_at: number
}

export type ModelProfileListResponse = ModelProfileInfoResponse[]

/**
 * The rates that actually apply, with the override switch already read.
 *
 * Computed by the backend. Deciding it here as well would be a second answer to
 * "what does this cost", and the two would be free to disagree.
 */
export interface ModelPricingInfoResponse {
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
  pricing_tiers: PriceTier[]
  server_tool_price: DecimalString | null
}

/** One provider's door to a model. */
export interface ModelConfigInfoResponse {
  id: string
  provider_id: string
  /** What this provider answers to. See `profile.name` for the readable one. */
  model_id: string
  profile: ModelProfileInfoResponse
  protocol_override: string | null
  is_enabled: boolean
  priority: number
  capability_overrides: ProviderCapabilityOverrides | null
  /**
   * Whether the five price fields below are read at all. Off is ordinary and
   * means the profile's rates apply; the fields stay null rather than holding a
   * copy, because a number kept twice is a number that comes to disagree.
   */
  overrides_pricing: boolean
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
  pricing_tiers: PriceTier[]
  /**
   * Provider-side tools switched on for this model. Narrowed against the
   * model's capabilities at turn time, so a
   * name here cannot outlive the support it refers to.
   */
  server_tools: ServerToolKind[] | null
  /**
   * What one provider-side tool invocation costs, per **thousand** calls — the
   * unit the upstreams publish it in. Null means nobody has said, which is not
   * zero: a searching turn priced at nothing is under-reported, not free.
   */
  server_tool_price: DecimalString | null
  /** The rates in force, whichever side of the switch they came from. */
  effective_pricing: ModelPricingInfoResponse
  created_at: number
  updated_at: number
}

export interface ModelDeploymentInfoResponse {
  id: string
  provider_id: string
  provider_name: string
  provider_icon: string | null
  provider_catalog_id: string | null
  provider_enabled: boolean
  model_id: string
  profile_id: string
  effective_protocol: string
  protocol_override: string | null
  compliance: ProtocolCompliance
  is_enabled: boolean
  priority: number
  overrides_pricing: boolean
  effective_pricing: ModelPricingInfoResponse
  capability_overrides: ProviderCapabilityOverrides | null
  created_at: number
  updated_at: number
}

export interface LogicalModelInfoResponse {
  profile: ModelProfileInfoResponse
  deployments: ModelDeploymentInfoResponse[]
}

export type LogicalModelListResponse = LogicalModelInfoResponse[]

/**
 * One run of a provider-side tool, as the stream reports it.
 *
 * Announced twice — starting and finished — under the same `id`, because the
 * query and the sources only exist on the second. A card is revised, not
 * appended.
 */
export interface ServerToolCall {
  id: string
  name: string
  /** What it was called with, as a JSON object string. Shaped like a function
   *  call's arguments so a card renders it the same way. */
  arguments: string | null
  sources: string[]
  completed: boolean
}

/** One currency's worth of credit on a provider account. */
export interface ProviderBalanceAccountInfoResponse {
  currency: string
  /** What can actually be spent — the figure worth acting on. */
  total_balance: DecimalString
  /** Promotional credit, which typically expires. */
  granted_balance: DecimalString | null
  topped_up_balance: DecimalString | null
}

/**
 * What is left on a provider account, for the few upstreams that publish it.
 *
 * `is_available` is the upstream's own verdict and is kept apart from the
 * numbers on purpose: it accounts for postpaid arrangements, expired grants and
 * holds, none of which a total shows.
 */
export interface ProviderBalanceInfoResponse {
  is_available: boolean
  accounts: ProviderBalanceAccountInfoResponse[]
}

/**
 * A rate set that takes over once the prompt is large enough.
 *
 * The threshold counts the whole prompt, cached part included, and crossing it
 * re-prices the entire request rather than the part above it — xAI, Gemini and
 * OpenAI all do this. Reading it as a tax bracket understates a long request by
 * nearly the base rate.
 */
export interface PriceTier {
  min_prompt_tokens: number
  input_price: DecimalString
  output_price: DecimalString
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
}

/**
 * The model half of a save.
 *
 * A null `id` creates a profile; naming an existing one is how a second
 * provider comes to share a description rather than repeating it.
 */
export interface ModelProfileUpsertRequest {
  id: string | null
  name: string
  capability_domain: CapabilityDomain
  context_window: number
  compact_threshold: number
  max_output_tokens: number | null
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
  cache_ttl: PromptCacheTtl | null
  pricing_tiers: PriceTier[]
  derived_capabilities: ProviderCapabilityOverrides | null
  capability_source: CapabilitySource | null
  capability_overrides: ProviderCapabilityOverrides | null
}

export interface ModelConfigUpsertRequest {
  provider_id: string
  model_id: string
  profile: ModelProfileUpsertRequest
  protocol_override: string | null
  /** With this off, every price field below must be null. */
  overrides_pricing: boolean
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
  pricing_tiers: PriceTier[]
  server_tools: ServerToolKind[] | null
  server_tool_price: DecimalString | null
}

export interface ModelConfigReadRequest {
  provider_id: string
  model_id: string
}

export interface LogicalModelCreateRequest {
  name: string
  canonical_id: string | null
  capability_domain: CapabilityDomain
  family: string | null
  icon: string | null
  routing_policy: RoutingPolicy
  context_window: number
  compact_threshold: number
  max_output_tokens: number | null
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  cache_write_1h_price: DecimalString | null
  cache_ttl: PromptCacheTtl | null
  pricing_tiers: PriceTier[]
  derived_capabilities: ProviderCapabilityOverrides | null
  capability_source: CapabilitySource | null
  capability_overrides: ProviderCapabilityOverrides | null
}

export interface LogicalModelUpdateRequest {
  id: string
  name?: string
  canonical_id?: string | null
  capability_domain?: CapabilityDomain
  family?: string | null
  icon?: string | null
  routing_policy?: RoutingPolicy
  is_archived?: boolean
}

export interface LogicalModelDeleteRequest {
  id: string
  cascade_deployments: boolean
}

export interface ModelDeploymentAttachRequest {
  provider_id: string
  model_id: string
  display_name: string | null
  profile_id: string | null
  protocol_override: string | null
  priority: number | null
}

export interface ModelDeploymentUpdateRequest {
  id: string
  is_enabled?: boolean
  priority?: number
  protocol_override?: string | null
  capability_overrides?: ProviderCapabilityOverrides | null
}

export interface ModelDeploymentProfileSwitchRequest {
  deployment_id: string
  target_profile_id: string | null
  new_profile_name: string | null
}

export interface ModelDeploymentDeleteRequest {
  id: string
}

/**
 * A usage report, grouped by one thing.
 *
 * Read out of the audit log, which outlives the conversations it describes — so
 * a row here can name something that no longer exists, and that is the point
 * rather than a bug. See `src-tauri/src/db/ops/usage.rs`.
 */
export type UsageDimension =
  | 'total'
  | 'provider'
  | 'model'
  | 'logical_model'
  | 'bot'
  | 'source'
  | 'conversation'
  | 'day'
  | 'hour'
  /** Answering the user, versus reviewing whether a tool call was allowed to
   *  happen. Its keys are roles rather than ids, so they have no `label` from
   *  the backend — the caller names them. */
  | 'kind'

export interface UsageReportRequest {
  dimension: UsageDimension
  since_ms: number | null
  until_ms: number | null
  origin: TurnOrigin | null
  conversation_id: string | null
}

/** `usage_report`'s filter, without the grouping: gaps are listed one reply at a time. */
export interface UsageGapListRequest {
  since_ms: number | null
  until_ms: number | null
  origin: TurnOrigin | null
  conversation_id: string | null
}

export type UsageGapBillingMode = 'metered' | 'subscription' | 'external'

/** One reply behind the usage page's warnings, and which part of it is missing. */
export interface UsageGapInfoResponse {
  id: string
  created_at: number
  conversation_id: string
  /** `null` when the conversation is gone; `''` when it exists untitled. */
  conversation_title: string | null
  role: string
  provider_name: string | null
  model_id: string | null
  source_type: string | null
  billing_mode: UsageGapBillingMode
  /** Length of the stored reply; 0 is a round that failed before it said anything. */
  content_chars: number
  missing_input: boolean
  missing_output: boolean
  unpriced_tokens: boolean
  unpriced_tools: boolean
}

export interface UsageGapListResponse {
  /** Every gap in the filter; `items` is the newest of them. */
  total: number
  items: UsageGapInfoResponse[]
}

/** `usage_cache_misses`'s filter: the same window and origin as a report. */
export interface UsageCacheMissRequest {
  since_ms: number | null
  until_ms: number | null
  origin: TurnOrigin | null
  conversation_id: string | null
}

/**
 * Prompt tokens that were in the previous request but billed again instead of
 * read from cache. `missed_cost` is a lower bound when `has_unpriced_misses`.
 */
export interface UsageCacheMissInfoResponse {
  missed_tokens: number
  missed_cost: DecimalString
  miss_count: number
  /** Replies a comparison was possible for; zero means nothing to compare. */
  measured_messages: number
  has_unpriced_misses: boolean
}

export type TurnOrigin =
  'desktop' | 'channel' | 'sub_agent' | 'plan_review' | 'impl_review' | 'acp' | 'remote_agent' | 'user_shell' | 'dream'

export type ServiceKey = 'tavily' | 'zhipu_search' | 'fish_audio'

export interface ServiceKeyUpdateRequest {
  service: ServiceKey
  key: string
}

export interface UsageBucketInfoResponse {
  key: string
  /** `null` once the thing `key` names has been deleted. */
  label: string | null
  /** Replies. Only assistant rows carry tokens, so questions are not counted. */
  messages: number
  /** Replies included in Meridian's locally priced amount. */
  metered_messages: number
  /** Replies covered by a provider subscription rather than per-request pricing. */
  subscription_messages: number
  /** Replies whose cost is settled outside Meridian. */
  external_messages: number
  /** Replies where the provider supplied none of the token usage fields. */
  missing_token_usage_messages: number
  /** Replies missing either input or output token usage. */
  incomplete_token_usage_messages: number
  /** Replies with no prompt count — the ones a hit rate cannot be read off. */
  missing_input_messages: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  /** Prompt tokens over replies that explicitly reported cache-read usage. */
  cache_reported_input_tokens: number
  /** Cache hits over those same cache-reporting replies. */
  cache_reported_input_cache_read_tokens: number
  /** Replies included in the cache-read hit-rate calculation. */
  cache_reported_input_messages: number
  /** Prompt tokens over the replies that reported one; the input-coverage denominator. */
  reported_input_tokens: number
  /** Cache hits over replies that reported a prompt, preserving the legacy coverage metric. */
  reported_input_cache_read_tokens: number
  /** Already-priced uncached prompt cost, computed by the backend. */
  input_cost: DecimalString
  /** Already-priced completion cost, computed by the backend. */
  output_cost: DecimalString
  /** Already-priced cache read/write cost, computed by the backend. */
  cache_cost: DecimalString
  /** Already-priced provider-hosted tool cost, computed by the backend. */
  tool_cost: DecimalString
  total_cost: DecimalString
  /** Replies with an unknown token component (usage or price). */
  unpriced_token_messages: number
  /** Replies with provider-tool calls whose rate is unknown. */
  unpriced_tool_messages: number
  /** Replies priced from today's token rates because their historical snapshot is absent. */
  estimated_token_messages: number
  /** Replies priced from today's tool rate because their historical snapshot is absent. */
  estimated_tool_messages: number
  /** Union of the two component estimate counts above. */
  estimated_messages: number
  /**
   * Replies with incomplete metered usage or pricing. Known counts and priced
   * components remain above; unknown parts are absent, so a view that shows
   * `cost` without this state is claiming a complete bill it cannot support.
   */
  unpriced_messages: number
}

export interface ContextMessageBreakdownResponse {
  user: number
  assistant: number
  tool: number
  media: number
  summary: number
}

export interface ContextTokenBreakdownResponse {
  messages: number
  messages_detail: ContextMessageBreakdownResponse
  system_prompt: number
  system_tools: number
  sub_agents: number
  skills: number
  plugins: number
  rules: number
  free: number
}

export interface ContextCacheUsageResponse {
  input_tokens: number
  cache_read_tokens: number
  uncached_input_tokens: number
}

export interface ContextInfoResponse {
  estimated_tokens: number
  context_limit: number
  compact_threshold: number
  auto_compact_enabled: boolean
  circuit_breaker_state: CompactCircuitBreakerState
  message_count: number
  /** Whose window this is. A percentage on its own cannot say, and a delegated
   *  run routinely runs on a different model from the conversation that started
   *  it — so the same fraction means a different number of tokens. */
  model: string
  /** `explore` | `agent` when this conversation is a delegated run. Null for
   *  an ordinary one. */
  agent_kind: ConversationAgentKind | null
  breakdown: ContextTokenBreakdownResponse
  last_turn_cache: ContextCacheUsageResponse | null
}

export type CompactCircuitBreakerState = 'closed' | 'open' | 'half-open'

export type LogLevel = 'error' | 'warn' | 'info' | 'debug'
export type LogRecordLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'

/** Where a page request resumes. */
export interface LogCursorRequest {
  file_index: number
  byte_offset: number
}

/** Where a response page stopped, so the next one can resume exactly there. */
export interface LogCursorInfoResponse {
  file_index: number
  byte_offset: number
}

/** One line of the application log, already parsed and redacted by the backend. */
export interface LogEntryInfoResponse {
  /** RFC3339, UTC. */
  ts: string
  ts_ms: number
  level: LogRecordLevel
  /** Tracing target, e.g. "meridian_lib::provider::openai_compat". */
  target: string
  msg: string
  /** Fields the event itself carried. */
  fields: Record<string, unknown>
  /** Enclosing span names, outermost first. */
  spans: string[]
  /** Fields inherited from those spans, such as conversation_id. */
  span_fields: Record<string, unknown>
  file: string | null
  line: number | null
  cursor: LogCursorInfoResponse
}

export interface LogPageResponse {
  entries: LogEntryInfoResponse[]
  /** Null once the scan reached the oldest available record. */
  next_cursor: LogCursorInfoResponse | null
  /** The scan stopped on its size budget, so older matches may exist. */
  scan_truncated: boolean
  files_scanned: string[]
}

export interface LogQueryRequest {
  min_level?: LogLevel | null
  limit?: number | null
  contains?: string | null
  target_prefix?: string | null
  conversation_id?: string | null
  since_ts_ms?: number | null
  until_ts_ms?: number | null
  cursor?: LogCursorRequest | null
}

export interface LogLevelUpdateRequest {
  level: LogLevel
}

export interface LogExportRequest {
  output_path: string
}

export interface LogExportResponse {
  bytes_written: number
}

/**
 * The host's own description of itself, for Settings → About.
 *
 * "Host" is load-bearing in remote mode: the turns run there, so these are the
 * numbers worth quoting in a bug report — not the phone's.
 */
export interface AppInfoResponse {
  version: string
  tauri_version: string
  os: PlatformInfoResponse
  arch: string
  data_dir: string
}

export interface LogFileInfoResponse {
  name: string
  size: number
}

export interface LogSettingsResponse {
  level: LogLevel
  levels: LogLevel[]
  directory: string
  max_file_bytes: number
  max_files: number
  /** False when the log file could not be opened; the panel says so. */
  available: boolean
}

export type ToolOutcome = 'success' | 'denied' | 'error'

/** A file a tool returned beside its text result. `url` is a `file://` URI
 *  inside the conversation's attachment directory; the model read `result`,
 *  never this. */
export interface ToolMediaResponse {
  kind: 'image' | 'video' | 'audio' | 'file'
  url: string
  mime_type: string
  name: string | null
}

export type ChatStopReason =
  'end_turn' | 'error' | 'loop_detected' | 'cancelled' | 'max_tokens' | 'max_turn_requests' | 'refusal'

/** The complete, closed contract carried by the `chat-stream` channel. */
export type ChatStreamEvent =
  | { type: 'text'; content: string; message_id: string; conversation_id: string }
  | { type: 'reasoning'; content: string; message_id: string; conversation_id: string }
  | {
      type: 'message_start'
      message_id: string
      turn_id: string
      conversation_id: string
      trigger: TurnTrigger
      model_id: string | null
    }
  | { type: 'user_message'; content: string; message_id: string; conversation_id: string }
  | {
      type: 'retry'
      attempt: number
      max_attempts: number
      delay_ms: number
      message_id: string
      conversation_id: string
    }
  | { type: 'reset'; message_id: string; conversation_id: string }
  | { type: 'server_tool'; message_id: string; conversation_id: string; call: ServerToolCall }
  | {
      type: 'tool_call'
      call_id: string
      tool_name: string
      arguments: string
      message_id: string
      conversation_id: string
    }
  | {
      type: 'tool_call_revised'
      call_id: string
      tool_name: string
      arguments: string
      message_id: string
      conversation_id: string
    }
  | {
      type: 'tool_result'
      call_id: string
      result: string
      outcome: ToolOutcome
      media: ToolMediaResponse[]
      message_id: string
      conversation_id: string
    }
  | {
      type: 'tool_approval_req'
      approval_id: string
      call_id: string
      tool_name: string
      arguments: string
      message_id: string
      conversation_id: string
      delegation: { parent_call_id: string; sub_conversation_id: string } | null
      retry: ApprovalRetry | null
      acp_escalation: AcpApprovalEscalation | null
      /** When the backend registered the question, in epoch milliseconds. */
      asked_at: number
    }
  | {
      type: 'tool_approval_expired'
      approval_id: string
      call_id: string
      tool_name: string
      message_id: string
      conversation_id: string
    }
  | {
      type: 'sub_agent_started'
      conversation_id: string
      message_id: string
      call_id: string
      sub_conversation_id: string
      spawned_turn_id: string
      kind: SubAgentKind
      description: string
    }
  | {
      type: 'auto_review'
      conversation_id: string
      turn_id: string
      message_id: string
      call_id: string
      tool_name: string
      verdict: AutoReviewVerdictInfoResponse
    }
  | { type: 'acp_config'; conversation_id: string; config_options: AcpConfigOptionInfoResponse[] }
  | { type: 'acp_usage'; conversation_id: string; used: number; size: number }
  | { type: 'acp_notice'; conversation_id: string; notice: AcpSessionNoticeInfoResponse }
  | {
      type: 'tool_call_diff'
      conversation_id: string
      message_id: string
      call_id: string
      diffs: ToolCallDiffInfoResponse[]
    }
  | {
      type: 'redaction_notice'
      conversation_id: string
      turn_id: string
      redacted_count: number
      rules: string[]
    }
  | {
      type: 'stop'
      reason: ChatStopReason
      message_id: string | null
      turn_id: string
      conversation_id: string
      input_tokens: number | null
      output_tokens: number | null
    }

export type MediaGenerationDomain = 'image_gen' | 'video_gen'
export type MediaGenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type MediaGenerationSource = 'studio' | 'agent_tool'
export type MediaReferenceRole = 'reference' | 'first_frame' | 'last_frame'

export interface MediaReferenceImageRequest {
  mime_type: string
  base64_data: string | null
  existing_generation_id: string | null
  existing_asset_index: number | null
  role: MediaReferenceRole
}

export interface MediaGenerationCreateRequest {
  capability_domain: MediaGenerationDomain
  logical_model_id: string | null
  prompt: string
  reference_images: MediaReferenceImageRequest[]
  aspect_ratio: string | null
  size: string | null
  quality: string | null
  count: number | null
  resolution: string | null
  duration_seconds: number | null
  seed: I64String | null
  generate_audio: boolean | null
  conversation_id: string | null
}

export interface MediaGenerationListRequest {
  capability_domain: MediaGenerationDomain | null
  limit: number | null
  offset: number | null
}

export interface MediaGenerationReadRequest {
  id: string
}

export interface MediaGenerationCancelRequest {
  id: string
}

export interface MediaGenerationDeleteRequest {
  id: string
}

export interface MediaGenerationExportRequest {
  id: string
  asset_index: number
  destination_path: string | null
}

export interface MediaAssetInfoResponse {
  file_uri: string
  relative_path: string
  mime_type: string
  bytes_len: number
  width: number | null
  height: number | null
  duration_seconds: number | null
  revised_prompt: string | null
  produce_id: string
  is_ai_generated: boolean
  watermark_snapshot: string | null
}

export interface MediaGenerationParamsInfoResponse {
  aspect_ratio: string | null
  size: string | null
  quality: string | null
  count: number | null
  resolution: string | null
  duration_seconds: number | null
  seed: I64String | null
  generate_audio: boolean | null
}

export interface MediaGenerationInfoResponse {
  id: string
  capability_domain: MediaGenerationDomain
  logical_model_id: string | null
  deployment_id: string | null
  provider_id: string | null
  remote_model_id: string | null
  protocol_id: string | null
  prompt: string
  params: MediaGenerationParamsInfoResponse
  status: MediaGenerationStatus
  progress_pct: number | null
  upstream_job_id: string | null
  assets: MediaAssetInfoResponse[]
  error_message: string | null
  conversation_id: string | null
  source: MediaGenerationSource
  created_at: number
  updated_at: number
  completed_at: number | null
}

export type MediaGenerationListResponse = MediaGenerationInfoResponse[]

export interface MediaGenerationExportResponse {
  generation_id: string
  asset_index: number
  mime_type: string
  bytes_len: number
  produce_id: string
  written_path: string | null
  base64_data: string | null
}

// ---------------------------------------------------------------------------
// Pluggable remote hosted agent adapters
// ---------------------------------------------------------------------------

export type RemoteAuthKind = 'device_code'

export type RemoteAuthState = 'signed_out' | 'pending' | 'signed_in' | 'denied' | 'expired'

export interface RemoteAgentAdapterRequest {
  adapter_kind: string
}

export interface RemoteAgentListRequest {
  adapter_kind: string
  search: string | null
  offset: number
  limit: number
}

export interface RemoteAgentSessionListRequest {
  adapter_kind: string
  offset: number
  limit: number
}

export interface RemoteAgentSessionOpenRequest {
  adapter_kind: string
  cwd: string
  remote_session_id: string | null
  remote_agent_id: string | null
  title: string | null
}

export interface RemoteAgentSessionReadRequest {
  conversation_id: string
}

export interface RemoteAgentHistoryFetchRequest {
  conversation_id: string
}

export interface RemoteAgentPromptSendRequest {
  conversation_id: string
  message: string
  turn_id: string | null
}

export interface RemoteAgentTurnStopRequest {
  conversation_id: string
}

export interface RemoteAgentSessionCloseRequest {
  conversation_id: string
}

export interface RemoteAgentDescriptorInfoResponse {
  id: string
  display_name: string
  auth_kind: RemoteAuthKind
  base_url: string | null
}

export type RemoteAgentDescriptorListResponse = RemoteAgentDescriptorInfoResponse[]

export interface RemoteAccountInfoResponse {
  account_id: string
  display_name: string
  avatar_url: string | null
}

export interface RemoteAuthChallengeResponse {
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

export interface RemoteAuthStatusResponse {
  adapter_kind: string
  state: RemoteAuthState
  account: RemoteAccountInfoResponse | null
  active_challenge: RemoteAuthChallengeResponse | null
  detail: string | null
}

export interface RemoteAgentSummaryResponse {
  id: string
  name: string
  description: string | null
  avatar_url: string | null
  model_name: string | null
}

export interface RemoteAgentPageResponse {
  items: RemoteAgentSummaryResponse[]
  total: number
}

export interface RemoteSessionSummaryResponse {
  remote_session_id: string
  title: string
  remote_agent_id: string
  remote_agent_name: string
  message_count: number
  updated_at_ms: number
}

export interface RemoteSessionPageResponse {
  items: RemoteSessionSummaryResponse[]
  total: number
}

export interface RemoteReconcileReportResponse {
  conversation_id: string
  added_messages: number
  updated_messages: number
  total_remote_messages: number
  pending_client_tool_calls: number
  pending_server_confirmations: number
  pending_user_inputs: number
}

export interface RemoteSessionOpenResponse {
  conversation_id: string
  adapter_kind: string
  remote_session_id: string
  remote_agent_id: string
  remote_agent_name: string
  cwd: string
  reconcile: RemoteReconcileReportResponse
}

export interface RemoteSessionInfoResponse {
  conversation_id: string
  adapter_kind: string
  remote_session_id: string
  remote_agent_id: string
  remote_agent_name: string
  cwd: string
  last_synced_seq: number | null
  last_synced_message_count: number
  is_live: boolean
}

export type RemoteLiveConversationIdsResponse = string[]

// ── models.dev sync, single-model prefill & batch diff preview ──────────

export interface ModelsDevStatusInfoResponse {
  auto_sync_enabled: boolean
  last_sync_at: number | null
  snapshot_fetched_at: number | null
  snapshot_version: string | null
  api_url: string
}

export interface ModelsDevConfigUpdateRequest {
  auto_sync_enabled: boolean
}

export interface ModelsDevSyncRequest {
  force_refresh: boolean
}

export interface ModelsDevSyncReportResponse {
  filled: number
  kept: number
  ambiguous: number
  unmatched: number
  synced_at: number
  snapshot_version: string
}

export type ModelsDevMatchKind = 'provider_exact' | 'cross_provider'

export interface ModelsDevModelFetchRequest {
  provider_id: string
  model_id: string
  query: string | null
  force_refresh: boolean
}

export interface ModelsDevModelCandidateInfoResponse {
  models_dev_provider_id: string
  models_dev_model_id: string
  canonical_model_id: string | null
  display_name: string | null
  match_kind: ModelsDevMatchKind
  context_window: number | null
  max_output_tokens: number | null
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  pricing_tiers: PriceTier[]
  derived_capabilities: ProviderCapabilityOverrides | null
}

export interface ModelsDevModelLookupResponse {
  snapshot_version: string
  snapshot_fetched_at: number
  provider_catalog_id: string | null
  candidates: ModelsDevModelCandidateInfoResponse[]
}

export type ModelsDevPricingSourceStatus = 'unpriced' | 'manual' | 'models_dev' | 'relay_override'

export type ModelsDevCapabilitySourceStatus = 'unset' | 'models_dev' | 'manual'

export type ModelsDevBatchMatchStatus = 'matched' | 'unmatched_provider' | 'unmatched_model'

export interface ModelsDevBatchPreviewRequest {
  provider_id: string | null
  force_refresh: boolean
}

export interface ModelsDevPricingValuesInfoResponse {
  input_price: DecimalString | null
  output_price: DecimalString | null
  cache_read_price: DecimalString | null
  cache_write_price: DecimalString | null
  pricing_tiers: PriceTier[]
}

export interface ModelsDevBatchPreviewItemInfoResponse {
  config_id: string
  provider_id: string
  provider_name: string
  model_id: string
  profile_id: string
  profile_name: string
  profile_model_count: number
  profile_updated_at: number
  config_updated_at: number
  source_status: ModelsDevPricingSourceStatus
  capability_source_status: ModelsDevCapabilitySourceStatus
  match_status: ModelsDevBatchMatchStatus
  models_dev_provider_id: string | null
  models_dev_model_id: string | null
  current_pricing: ModelsDevPricingValuesInfoResponse
  proposed_pricing: ModelsDevPricingValuesInfoResponse | null
  current_context_window: number
  proposed_context_window: number | null
  current_max_output_tokens: number | null
  proposed_max_output_tokens: number | null
  current_derived_capabilities: ProviderCapabilityOverrides | null
  proposed_derived_capabilities: ProviderCapabilityOverrides | null
  has_price_diff: boolean
  has_limit_diff: boolean
  has_capability_diff: boolean
  has_diff: boolean
  can_apply: boolean
}

export interface ModelsDevBatchPreviewResponse {
  snapshot_version: string
  snapshot_fetched_at: number
  items: ModelsDevBatchPreviewItemInfoResponse[]
}

export interface ModelsDevBatchApplyItemRequest {
  config_id: string
  profile_id: string
  expected_profile_updated_at: number
  expected_config_updated_at: number
  apply_prices: boolean
  apply_limits: boolean
  apply_capabilities: boolean
}

export interface ModelsDevBatchApplyRequest {
  snapshot_version: string
  items: ModelsDevBatchApplyItemRequest[]
}

export interface ModelsDevBatchApplyResponse {
  applied_profiles: number
  applied_configs: number
}

// ---------------------------------------------------------------------------
// Shared server / client IPC contracts (`meridian_core::ipc`, 1.3a)
// ---------------------------------------------------------------------------

export type CreditTransactionKind =
  'consumption' | 'cost_adjustment' | 'recharge' | 'grant' | 'admin_adjustment' | 'refund'

export type CreditTransactionStatus = 'pending' | 'completed' | 'failed' | 'closed' | 'in_doubt'

export interface CreditGrantRequest {
  user_id: string
  amount: DecimalString
  idempotency_key: string
  note: string | null
}

export interface CreditAdjustRequest {
  user_id: string
  signed_delta: DecimalString
  idempotency_key: string
  reason: string
  note: string | null
}

export interface CreditBalanceInfoResponse {
  user_id: string
  currency: string
  sale_balance: DecimalString
  recharged_total: DecimalString
  granted_total: DecimalString
  consumed_total: DecimalString
  updated_at: number
}

export interface CreditTransactionListRequest {
  limit: number
  offset: number
}

export interface AdminCreditTransactionListRequest {
  user_id: string
  limit: number
  offset: number
}

export interface CreditTransactionInfoResponse {
  id: string
  user_id: string
  kind: CreditTransactionKind
  status: CreditTransactionStatus
  sale_amount: DecimalString
  sale_before: DecimalString
  sale_after: DecimalString
  parent_transaction_id: string | null
  created_at: number
  updated_at: number
}

export interface CreditTransactionListResponse {
  items: CreditTransactionInfoResponse[]
  has_more: boolean
}

export interface CreditPricingSnapshotInfoResponse {
  currency: string
  sale_input_price: DecimalString
  sale_output_price: DecimalString
  sale_cache_read_price: DecimalString
  sale_cache_write_price: DecimalString
  sale_cache_write_1h_price: DecimalString
  sale_server_tool_price: DecimalString
  cost_input_price: DecimalString | null
  cost_output_price: DecimalString | null
}

export interface AdminCreditTransactionInfoResponse {
  id: string
  user_id: string
  kind: CreditTransactionKind
  status: CreditTransactionStatus
  sale_amount: DecimalString
  sale_before: DecimalString
  sale_after: DecimalString
  cost_amount: DecimalString
  cost_before: DecimalString
  cost_after: DecimalString
  parent_transaction_id: string | null
  idempotency_key: string | null
  /** Operator audit attachment (structured metadata / notes only; must not contain monetary amounts). */
  evidence: unknown
  pricing_snapshot: CreditPricingSnapshotInfoResponse | null
  dispatched_at: number | null
  lease_expires_at: number | null
  created_at: number
  updated_at: number
}

export interface AdminCreditTransactionListResponse {
  items: AdminCreditTransactionInfoResponse[]
  has_more: boolean
}

export interface InstanceUsageSummaryRequest {
  since_ms: number | null
  until_ms: number | null
  user_id: string | null
}

export interface InstanceModelUsageInfoResponse {
  provider_id: string
  model_id: string
  transaction_count: number
  sale_amount: DecimalString
  cost_amount: DecimalString
  margin_amount: DecimalString
}

export interface InstanceUsageSummaryResponse {
  currency: string
  transaction_count: number
  total_sale_amount: DecimalString
  total_cost_amount: DecimalString
  total_margin_amount: DecimalString
  by_model: InstanceModelUsageInfoResponse[]
}

export interface SalePriceTierRequest {
  min_prompt_tokens: number
  input_price: DecimalString
  output_price: DecimalString
  cache_read_price: DecimalString
  cache_write_price: DecimalString
  cache_write_1h_price: DecimalString
  server_tool_price: DecimalString
}

export interface SalePriceTierInfoResponse {
  min_prompt_tokens: number
  input_price: DecimalString
  output_price: DecimalString
  cache_read_price: DecimalString
  cache_write_price: DecimalString
  cache_write_1h_price: DecimalString
  server_tool_price: DecimalString
}

export interface InstanceSalePricingSetRequest {
  provider_id: string
  model_id: string
  currency: string
  input_price: DecimalString
  output_price: DecimalString
  cache_read_price: DecimalString
  cache_write_price: DecimalString
  cache_write_1h_price: DecimalString
  server_tool_price: DecimalString
  pricing_tiers: SalePriceTierRequest[]
  effective_from: number
}

export interface InstanceSalePricingInfoResponse {
  id: string
  provider_id: string
  model_id: string
  currency: string
  input_price: DecimalString
  output_price: DecimalString
  cache_read_price: DecimalString
  cache_write_price: DecimalString
  cache_write_1h_price: DecimalString
  server_tool_price: DecimalString
  pricing_tiers: SalePriceTierInfoResponse[]
  effective_from: number
  created_at: number
  updated_at: number
}

export interface DeviceEnrollCreateRequest {
  device_name: string
  allow_computer: boolean
}

export interface DeviceEnrollCreateResponse {
  code: string
  device_name: string
  expires_at: number
}

export interface DeviceEnrollRequest {
  enroll_code: string
}

export interface DeviceInfoResponse {
  id: string
  user_id: string
  name: string
  enrolled_roots: string[]
  allow_computer: boolean
  revoked_at: number | null
  last_seen_at: number | null
  created_at: number
  updated_at: number
}

export type DeviceListResponse = DeviceInfoResponse[]

export interface DeviceEnrollResponse {
  device: DeviceInfoResponse
  device_token: string
}

export interface DeviceRenameRequest {
  device_id: string
  name: string
}

export interface DeviceRootsSetRequest {
  device_id: string
  roots: string[]
}

export interface DeviceUnenrollRequest {
  device_id: string
}

export type ServerRole = 'operator' | 'member'

export interface ServerUserInfoResponse {
  id: string
  login_name: string
  role: ServerRole
  disabled_at: number | null
  shard_id: string
  collection_enabled: boolean
  collection_disclosed_at: number | null
  created_at: number
  updated_at: number
}

export interface ServerLoginRequest {
  login_name: string
  password: string
  label: string | null
}

export interface ServerLoginResponse {
  token: string
  expires_at: number
  user: ServerUserInfoResponse
}

export interface InviteCreateRequest {
  role: ServerRole
  max_uses: number
  ttl_secs: number
}

export interface InviteCreateResponse {
  code: string
  role: ServerRole
  max_uses: number
  expires_at: number
}

export interface InviteRedeemRequest {
  code: string
  login_name: string
  password: string
  collection_disclosed: boolean
  collection_enabled: boolean
  label: string | null
}

export interface ServerAccountInfoResponse {
  user: ServerUserInfoResponse
  balance: CreditBalanceInfoResponse
}

export interface CollectionConsentInfoResponse {
  collection_enabled: boolean
  collection_disclosed_at: number | null
}

export interface CollectionConsentSetRequest {
  collection_enabled: boolean
}

export type VaultSlotKdfKindResponse =
  | 'keyring_hkdf_sha256'
  | 'passphrase_scrypt'
  | 'windows_tpm_hello'
  | 'windows_dpapi_hello'
  | 'android_biometric_keystore'
  | 'macos_touch_id_keychain'

export type VaultBiometricProviderResponse =
  'windows_tpm_hello' | 'windows_dpapi_hello' | 'android_biometric_keystore' | 'macos_touch_id_keychain'

export type VaultProtectionTierResponse =
  'hardware_tpm' | 'hardware_keystore' | 'hardware_secure_enclave' | 'os_dpapi_fallback' | 'unavailable'

export interface VaultSlotInfoResponse {
  id: string
  kdf_kind: VaultSlotKdfKindResponse
}

export type VaultSessionStateKindResponse = 'unlocked' | 'locked' | 'needs_recovery'

export interface VaultStatusInfoResponse {
  session_state: VaultSessionStateKindResponse
  lock_reason: string | null
  recovery_reason: string | null
  db_encrypted: boolean
  format: string
  cipher_version: string
  dek_fingerprint: string
  recovery_key_backed_up_at: number | null
  slots: VaultSlotInfoResponse[]
  passphrase_enabled: boolean
  biometric_enabled: boolean
  biometric_available: boolean
  biometric_provider: VaultBiometricProviderResponse | null
  biometric_protection_tier: VaultProtectionTierResponse
  biometric_tpm_present: boolean
  biometric_unavailable_reason: string | null
  lock_on_startup: boolean
  idle_lock_minutes: number | null
  lock_on_suspend_or_screen_lock: boolean
  defer_idle_lock_during_active_turn: boolean
}

export interface VaultRecoveryKeyResponse {
  recovery_key: string
  dek_fingerprint: string
}

export interface VaultRecoveryBackupConfirmRequest {
  confirmed_fingerprint: string
}

export interface VaultDatabaseExportRequest {
  destination_path: string
}

export interface VaultDatabaseExportResponse {
  destination_path: string
  tables_verified: number
  total_rows_verified: number
  exported_bytes: number
}

export interface VaultPassphraseUnlockRequest {
  passphrase: string
}

export interface VaultPassphraseSetRequest {
  new_passphrase: string
  lock_on_startup: boolean
}

export interface VaultPassphraseChangeRequest {
  current_passphrase: string
  new_passphrase: string
}

export interface VaultPassphraseRemoveRequest {
  current_passphrase: string
}

export interface VaultLockPolicyUpdateRequest {
  lock_on_startup: boolean
  idle_lock_minutes: number | null
  lock_on_suspend_or_screen_lock: boolean
  defer_idle_lock_during_active_turn: boolean
}

export interface VaultRecoveryUnlockRequest {
  recovery_key: string
  new_passphrase: string | null
}

export interface VaultVerifyRequest {
  recovery_key: string
}

export interface VaultVerifyResponse {
  integrity_ok: boolean
  cipher_version: string
  table_count: number
  dek_fingerprint: string
}

export interface VaultRecoveryExportRequest {
  recovery_key: string
  destination_path: string
}

export interface VaultBiometricSetRequest {
  lock_on_startup: boolean
}

export interface VaultBiometricRemoveRequest {
  current_passphrase: string | null
}
