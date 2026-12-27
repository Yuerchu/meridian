// Not `@tauri-apps/api/core`. Every method below is unchanged by that: the
// transport keeps Tauri's signature and answers locally unless this session was
// pointed at another machine. See `lib/transport.ts`.
import { invoke } from '@/lib/transport'
import type {
  AcpAgentCreateRequest,
  AcpAgentDeleteRequest,
  AcpAgentInfoResponse,
  AcpAgentListResponse,
  AcpAgentTestRequest,
  AcpAgentUpdateRequest,
  AcpAuthDisconnectRequest,
  AcpAuthStartRequest,
  AcpCheckResponse,
  AcpConfigOptionListResponse,
  AcpConversationSessionInfoResponse,
  AcpDiscoveredSessionListResponse,
  AcpImportSessionRequest,
  AcpImportSessionResponse,
  AcpLiveConversationIdsResponse,
  AcpPromptSendRequest,
  AcpSessionAttachRequest,
  AcpSessionCloseRequest,
  AcpSessionConfigReadRequest,
  AcpSessionConfigUpdateRequest,
  AcpSessionListRequest,
  AcpSessionOpenRequest,
  AcpSessionReadRequest,
  AcpTerminalAuthStartRequest,
  AcpTerminalAuthStartResponse,
  AcpTerminalAuthStopRequest,
  AcpTerminalInputSendRequest,
  AcpTerminalSizeUpdateRequest,
  AcpTurnStopRequest,
  AppInfoResponse,
  ApprovalDecisionRequest,
  AssistantCreateRequest,
  AssistantDeleteRequest,
  AssistantInfoResponse,
  AssistantListResponse,
  AssistantUpdateRequest,
  BackgroundTaskCountListResponse,
  BackgroundTaskInfoResponse,
  BackgroundTaskListRequest,
  BackgroundTaskListResponse,
  BackgroundTaskOutputInfoResponse,
  BackgroundTaskOutputReadRequest,
  BackgroundTaskStopRequest,
  BoardLockDeleteRequest,
  BoardLockListRequest,
  BoardLockListResponse,
  BoardReviewConfigDeleteRequest,
  BoardReviewConfigInfoResponse,
  BoardReviewConfigReadRequest,
  BoardReviewConfigUpdateRequest,
  BoardTaskAttachRequest,
  BoardTaskCreateRequest,
  BoardTaskDeleteRequest,
  BoardTaskInfoResponse,
  BoardTaskListResponse,
  BoardTaskReviewCloseRequest,
  BoardTaskReviewInfoResponse,
  BoardTaskReviewListResponse,
  BoardTaskReviewStartRequest,
  BoardTaskStartRequest,
  BoardTaskStartResponse,
  BoardTaskUpdateRequest,
  BoardTaskWorktreeDeleteRequest,
  ChatStartRequest,
  ChatStopRequest,
  CodexAuthStatusResponse,
  ComposerDraftDeleteRequest,
  ComposerDraftInfoResponse,
  ComposerDraftReadRequest,
  ComposerDraftUpsertRequest,
  ComposerDraftWriteResponse,
  ContextInfoResponse,
  ConversationCompactionRequest,
  ConversationContextReadRequest,
  ConversationCreateRequest,
  ConversationDeleteRequest,
  ConversationExportRequest,
  ConversationExportResponse,
  ConversationInfoResponse,
  ConversationListRequest,
  ConversationListResponse,
  ConversationSearchHitListResponse,
  ConversationSearchRequest,
  ConversationSnapshotRequest,
  ConversationSnapshotResponse,
  ConversationSteerRequest,
  ConversationUpdateRequest,
  CustomToolCreateRequest,
  CustomToolDeleteRequest,
  CustomToolInfoResponse,
  CustomToolListResponse,
  CustomToolUpdateRequest,
  DreamConfigInfoResponse,
  DreamConfigUpdateRequest,
  DreamRunInfoResponse,
  DreamRunListRequest,
  DreamRunListResponse,
  DreamRunRestoreInfoResponse,
  DreamRunRestoreRequest,
  DreamRunStartRequest,
  FileNameResolveRequest,
  FontFamilyListResponse,
  HookConfigInfoResponse,
  HookConfigUpdateRequest,
  HookStatusInfoResponse,
  JournalBlameRequest,
  JournalBlameResponse,
  JournalFileHistoryRequest,
  JournalVersionContentRequest,
  JournalVersionContentResponse,
  JournalVersionListResponse,
  LocalImagePreviewRequest,
  LocalImagePreviewResponse,
  LocalModelInfoResponse,
  LocalModelInspectRequest,
  LogExportRequest,
  LogExportResponse,
  LogFileListResponse,
  LogLevelUpdateRequest,
  LogPageResponse,
  LogQueryRequest,
  LogSettingsResponse,
  LogicalModelCreateRequest,
  LogicalModelDeleteRequest,
  LogicalModelListResponse,
  LogicalModelUpdateRequest,
  McpConnectionStatusListResponse,
  McpDefaultPolicyInfoResponse,
  McpDefaultPolicyUpdateRequest,
  McpServerApproveAlwaysToolsRequest,
  McpServerConnectRequest,
  McpServerCreateRequest,
  McpServerDeleteRequest,
  McpServerDisconnectRequest,
  McpServerInfoResponse,
  McpServerListResponse,
  McpServerPolicyUpdateRequest,
  McpServerToolListResponse,
  McpServerUpdateRequest,
  McpToolEnabledUpdateRequest,
  McpToolListRequest,
  McpToolListResponse,
  McpToolPolicyUpdateRequest,
  MediaGenerationCancelRequest,
  MediaGenerationCreateRequest,
  MediaGenerationDeleteRequest,
  MediaGenerationExportRequest,
  MediaGenerationExportResponse,
  MediaGenerationInfoResponse,
  MediaGenerationListRequest,
  MediaGenerationListResponse,
  MediaGenerationReadRequest,
  MemoryCreateRequest,
  MemoryDeleteRequest,
  MemoryEnumsResponse,
  PrefixBoundThinkingImpactReadRequest,
  PrefixBoundThinkingImpactResponse,
  PrefixBoundThinkingResetRequest,
  PrefixBoundThinkingResetResponse,
  MemoryInfoResponse,
  MemoryListRequest,
  MemoryListResponse,
  MemoryRestoreRequest,
  MemorySubjectDeleteRequest,
  MemorySubjectListResponse,
  MemorySubjectUpdateRequest,
  MemoryUpdateRequest,
  MessageBranchSwitchRequest,
  MessageContextContentResponse,
  MessageContextReadRequest,
  MessageDeleteRequest,
  MessageFileUploadRequest,
  MessageMediaExportRequest,
  MessageRatingUpdateRequest,
  ModelConfigDeleteRequest,
  ModelConfigInfoResponse,
  ModelConfigListRequest,
  ModelConfigListResponse,
  ModelConfigReadRequest,
  ModelConfigUpsertRequest,
  ModelDeploymentAttachRequest,
  ModelDeploymentDeleteRequest,
  ModelDeploymentProfileSwitchRequest,
  ModelDeploymentUpdateRequest,
  ModelProfileInfoResponse,
  ModelProfileListResponse,
  ModelsDevBatchApplyRequest,
  ModelsDevBatchApplyResponse,
  ModelsDevBatchPreviewRequest,
  ModelsDevBatchPreviewResponse,
  ModelsDevConfigUpdateRequest,
  ModelsDevModelFetchRequest,
  ModelsDevModelLookupResponse,
  ModelsDevStatusInfoResponse,
  ModelsDevSyncReportResponse,
  ModelsDevSyncRequest,
  PendingApprovalListResponse,
  PlanDocumentInfoResponse,
  PlanFileConflictResolveRequest,
  PlanReviewDecisionRequest,
  PlanReviewDecisionResponse,
  PlanReviewDraftDeleteRequest,
  PlanReviewDraftSaveRequest,
  PlanReviewDraftSaveResponse,
  PlanReviewInfoResponse,
  PlanReviewReadRequest,
  PlanRevisionListRequest,
  PlanRevisionListResponse,
  PlatformInfoResponse,
  PreferenceInfoResponse,
  PreferenceKey,
  PreferenceReadRequest,
  PreferenceUpdateRequest,
  ProjectCreateRequest,
  ProjectDeleteRequest,
  ProjectInfoResponse,
  ProjectListResponse,
  ProjectUpdateRequest,
  ProviderBalanceInfoResponse,
  ProviderBalanceReadRequest,
  ProviderCapabilitiesInfoResponse,
  ProviderCapabilitiesReadRequest,
  ProviderCatalogEntryListResponse,
  ProviderCreateRequest,
  ProviderDeleteRequest,
  ProviderInfoResponse,
  ProviderKeyTestRequest,
  ProviderKeyUpdateRequest,
  ProviderListResponse,
  ProviderLocalModelReadRequest,
  ProviderModelListRequest,
  ProviderModelListResponse,
  ProviderUpdateRequest,
  QueuedPromptCreateRequest,
  QueuedPromptDeleteRequest,
  QueuedPromptInfoResponse,
  QueuedPromptListRequest,
  QueuedPromptListResponse,
  QueuedPromptReleaseRequest,
  QueuedPromptReorderRequest,
  QueuedPromptUpdateRequest,
  RemoteAddressesResponse,
  RemoteAgentAdapterRequest,
  RemoteAgentDescriptorListResponse,
  RemoteAgentHistoryFetchRequest,
  RemoteAgentListRequest,
  RemoteAgentPageResponse,
  RemoteAgentPromptSendRequest,
  RemoteAgentSessionCloseRequest,
  RemoteAgentSessionListRequest,
  RemoteAgentSessionOpenRequest,
  RemoteAgentSessionReadRequest,
  RemoteAgentTurnStopRequest,
  RemoteAuthChallengeResponse,
  RemoteAuthStatusResponse,
  RemoteConfigInfoResponse,
  RemoteConfigUpdateRequest,
  RemoteLiveConversationIdsResponse,
  RemoteReconcileReportResponse,
  RemoteSessionInfoResponse,
  RemoteSessionOpenResponse,
  RemoteSessionPageResponse,
  RemoteStatusResponse,
  AndroidPermissionSettingsOpenRequest,
  AndroidPermissionsInfoResponse,
  PhoneUseConfigUpdateRequest,
  SafRootDeleteRequest,
  SafRootListResponse,
  SecretDeleteRequest,
  SecretReadRequest,
  SecretUpsertRequest,
  ServiceKeyTestRequest,
  ServiceKeyUpdateRequest,
  SkillBindingListRequest,
  SkillBindingNamesResponse,
  SkillBindingUpdateRequest,
  SkillBodyReadRequest,
  SkillCreateRequest,
  SkillDeleteRequest,
  SkillInfoResponse,
  SkillListResponse,
  SkillUpdateRequest,
  TodoInfoResponse,
  TodoListReadRequest,
  UploadFileResponse,
  UsageBucketListResponse,
  UsageCacheMissInfoResponse,
  UsageCacheMissRequest,
  UsageGapListRequest,
  UsageGapListResponse,
  UsageReportRequest,
  UserCommandActiveReadRequest,
  UserCommandResultReadRequest,
  UserCommandResultResponse,
  UserCommandRunRequest,
  VaultBiometricRemoveRequest,
  VaultBiometricSetRequest,
  VaultDatabaseExportRequest,
  VaultDatabaseExportResponse,
  VaultLockPolicyUpdateRequest,
  VaultPassphraseChangeRequest,
  VaultPassphraseRemoveRequest,
  VaultPassphraseSetRequest,
  VaultPassphraseUnlockRequest,
  VaultRecoveryBackupConfirmRequest,
  VaultRecoveryExportRequest,
  VaultRecoveryKeyResponse,
  VaultRecoveryUnlockRequest,
  VaultStatusInfoResponse,
  VaultVerifyRequest,
  VaultVerifyResponse,
  VoiceAssistConfigInfoResponse,
  VoiceAssistConfigUpdateRequest,
  VoiceAssistHudFocusableRequest,
  VoiceAssistHudStateResponse,
  VoiceAssistStartRequest,
  VoiceAssistStopRequest,
  VoiceAssistTextSubmitRequest,
  VoiceModelDownloadRequest,
  VoiceModelImportRequest,
  VoiceModelStatusInfoResponse,
  VoiceProbeEchoRequest,
  VoiceTranscriptResponse,
  WindowInsetsInfoResponse,
  WorkspaceEditorOpenRequest,
  WorkspaceFileContentResponse,
  WorkspaceFileReadRequest,
  WorkspaceGitDiffRequest,
  WorkspaceGitDiffResponse,
  WorkspaceGitStatusRequest,
  WorkspaceGitStatusResponse,
  WorkspaceReferencePreviewResponse,
  WorkspaceReferenceProbeRequest,
  WorkspaceReferenceProbeResponse,
  WorkspaceReferenceResolveRequest,
  WorkspaceReferenceSuggestRequest,
  WorkspaceReferenceSuggestionListResponse,
  WorkspaceRootRequest,
  WorkspaceRootResponse,
  WorkspaceTreeEntryListResponse,
  WorkspaceTreeRequest,
} from '@/types'

/**
 * First-party IPC client grouped by resource namespace (`.claude/rules/ipc.md`).
 *
 * Every parameterized command takes a single `snake_case` `request` object and
 * routes through `invoke<T>(cmd, { request })`, which is also the sole AST
 * entry point for `scripts/generate-invoke-response-schema.mjs`.
 */
export const api = {
  chat: {
    start: (request: ChatStartRequest) => invoke<void>('start_chat', { request }),
    stop: (request: ChatStopRequest) => invoke<void>('stop_chat', { request }),
  },

  conversations: {
    list: (request: ConversationListRequest) => invoke<ConversationListResponse>('list_conversations', { request }),
    create: (request: ConversationCreateRequest) =>
      invoke<ConversationInfoResponse>('create_conversation', { request }),
    update: (request: ConversationUpdateRequest) =>
      invoke<ConversationInfoResponse>('update_conversation', { request }),
    search: (request: ConversationSearchRequest) =>
      invoke<ConversationSearchHitListResponse>('search_conversations', { request }),
    delete: (request: ConversationDeleteRequest) => invoke<void>('delete_conversation', { request }),
    compact: (request: ConversationCompactionRequest) => invoke<void>('invoke_conversation_compaction', { request }),
    getContext: (request: ConversationContextReadRequest) =>
      invoke<ContextInfoResponse>('get_conversation_context', { request }),
    getPrefixBoundThinkingImpact: (request: PrefixBoundThinkingImpactReadRequest) =>
      invoke<PrefixBoundThinkingImpactResponse>('get_prefix_bound_thinking_impact', { request }),
    resetPrefixBoundThinking: (request: PrefixBoundThinkingResetRequest) =>
      invoke<PrefixBoundThinkingResetResponse>('reset_prefix_bound_thinking', { request }),
    getSnapshot: (request: ConversationSnapshotRequest) =>
      invoke<ConversationSnapshotResponse>('get_conversation_snapshot', { request }),
    export: (request: ConversationExportRequest) =>
      invoke<ConversationExportResponse>('export_conversation', { request }),
  },

  messages: {
    readContextItem: (request: MessageContextReadRequest) =>
      invoke<MessageContextContentResponse>('read_message_context_item', { request }),
    switchBranch: (request: MessageBranchSwitchRequest) => invoke<void>('switch_message_branch', { request }),
    delete: (request: MessageDeleteRequest) => invoke<void>('delete_message', { request }),
    updateRating: (request: MessageRatingUpdateRequest) => invoke<void>('update_message_rating', { request }),
    exportMedia: (request: MessageMediaExportRequest) => invoke<void>('export_message_media', { request }),
    uploadFile: (request: MessageFileUploadRequest) => invoke<UploadFileResponse>('upload_message_file', { request }),
    readLocalImagePreview: (request: LocalImagePreviewRequest) =>
      invoke<LocalImagePreviewResponse>('read_local_image_preview', { request }),
  },

  userCommands: {
    invoke: (request: UserCommandRunRequest) => invoke<UserCommandResultResponse>('invoke_user_command', { request }),
    getResult: (request: UserCommandResultReadRequest) =>
      invoke<UserCommandResultResponse | null>('get_user_command_result', { request }),
    getActive: (request: UserCommandActiveReadRequest) => invoke<string | null>('get_active_user_command', { request }),
  },

  planReview: {
    get: (request: PlanReviewReadRequest) => invoke<PlanReviewInfoResponse>('get_plan_review', { request }),
    listRevisions: (request: PlanRevisionListRequest) =>
      invoke<PlanRevisionListResponse>('list_plan_revisions', { request }),
    setDraft: (request: PlanReviewDraftSaveRequest) =>
      invoke<PlanReviewDraftSaveResponse>('set_plan_review_draft', { request }),
    deleteDraft: (request: PlanReviewDraftDeleteRequest) =>
      invoke<PlanReviewInfoResponse>('delete_plan_review_draft', { request }),
    submitDecision: (request: PlanReviewDecisionRequest) =>
      invoke<PlanReviewDecisionResponse>('submit_plan_review_decision', { request }),
    resolveConflict: (request: PlanFileConflictResolveRequest) =>
      invoke<PlanDocumentInfoResponse>('resolve_plan_file_conflict', { request }),
  },

  secrets: {
    set: (request: SecretUpsertRequest) => invoke<void>('set_secret', { request }),
    get: (request: SecretReadRequest) => invoke<string | null>('get_secret', { request }),
    delete: (request: SecretDeleteRequest) => invoke<boolean>('delete_secret', { request }),
  },

  assistants: {
    list: () => invoke<AssistantListResponse>('list_assistants'),
    create: (request: AssistantCreateRequest) => invoke<AssistantInfoResponse>('create_assistant', { request }),
    update: (request: AssistantUpdateRequest) => invoke<AssistantInfoResponse>('update_assistant', { request }),
    delete: (request: AssistantDeleteRequest) => invoke<void>('delete_assistant', { request }),
  },

  providers: {
    listCatalog: () => invoke<ProviderCatalogEntryListResponse>('list_provider_catalog'),
    getCodexAuthStatus: () => invoke<CodexAuthStatusResponse>('get_codex_auth_status'),
    list: () => invoke<ProviderListResponse>('list_providers'),
    create: (request: ProviderCreateRequest) => invoke<ProviderInfoResponse>('create_provider', { request }),
    update: (request: ProviderUpdateRequest) => invoke<ProviderInfoResponse>('update_provider', { request }),
    delete: (request: ProviderDeleteRequest) => invoke<void>('delete_provider', { request }),
    setKey: (request: ProviderKeyUpdateRequest) => invoke<void>('set_provider_key', { request }),
    testKey: (request: ProviderKeyTestRequest) => invoke<boolean>('test_provider_key', { request }),
    listModels: (request: ProviderModelListRequest) =>
      invoke<ProviderModelListResponse>('list_provider_models', { request }),
    getCapabilities: (request: ProviderCapabilitiesReadRequest) =>
      invoke<ProviderCapabilitiesInfoResponse>('get_provider_capabilities', { request }),
    getBalance: (request: ProviderBalanceReadRequest) =>
      invoke<ProviderBalanceInfoResponse | null>('get_provider_balance', { request }),
    testLocalModel: (request: LocalModelInspectRequest) =>
      invoke<LocalModelInfoResponse>('test_local_model', { request }),
    getLocalModel: (request: ProviderLocalModelReadRequest) =>
      invoke<LocalModelInfoResponse>('get_provider_local_model', { request }),
  },

  modelConfigs: {
    list: (request: ModelConfigListRequest) => invoke<ModelConfigListResponse>('list_model_configs', { request }),
    listProfiles: () => invoke<ModelProfileListResponse>('list_model_profiles'),
    get: (request: ModelConfigReadRequest) => invoke<ModelConfigInfoResponse | null>('get_model_config', { request }),
    set: (request: ModelConfigUpsertRequest) => invoke<ModelConfigInfoResponse>('set_model_config', { request }),
    delete: (request: ModelConfigDeleteRequest) => invoke<void>('delete_model_config', { request }),
  },

  logicalModels: {
    list: () => invoke<LogicalModelListResponse>('list_logical_models'),
    create: (request: LogicalModelCreateRequest) =>
      invoke<ModelProfileInfoResponse>('create_logical_model', { request }),
    update: (request: LogicalModelUpdateRequest) =>
      invoke<ModelProfileInfoResponse>('update_logical_model', { request }),
    delete: (request: LogicalModelDeleteRequest) => invoke<void>('delete_logical_model', { request }),
  },

  modelDeployments: {
    attach: (request: ModelDeploymentAttachRequest) =>
      invoke<ModelConfigInfoResponse>('attach_model_deployment', { request }),
    update: (request: ModelDeploymentUpdateRequest) =>
      invoke<ModelConfigInfoResponse>('update_model_deployment', { request }),
    switchProfile: (request: ModelDeploymentProfileSwitchRequest) =>
      invoke<ModelConfigInfoResponse>('switch_model_deployment_profile', { request }),
    delete: (request: ModelDeploymentDeleteRequest) => invoke<void>('delete_model_deployment', { request }),
  },

  modelsDev: {
    getStatus: () => invoke<ModelsDevStatusInfoResponse>('get_models_dev_status'),
    setConfig: (request: ModelsDevConfigUpdateRequest) =>
      invoke<ModelsDevStatusInfoResponse>('set_models_dev_config', { request }),
    sync: (request: ModelsDevSyncRequest) => invoke<ModelsDevSyncReportResponse>('invoke_models_dev_sync', { request }),
    fetchModel: (request: ModelsDevModelFetchRequest) =>
      invoke<ModelsDevModelLookupResponse>('fetch_models_dev_model', { request }),
    fetchBatchPreview: (request: ModelsDevBatchPreviewRequest) =>
      invoke<ModelsDevBatchPreviewResponse>('fetch_models_dev_batch_preview', { request }),
    applyBatchPrices: (request: ModelsDevBatchApplyRequest) =>
      invoke<ModelsDevBatchApplyResponse>('update_models_dev_batch_prices', { request }),
  },

  projects: {
    list: () => invoke<ProjectListResponse>('list_projects'),
    create: (request: ProjectCreateRequest) => invoke<ProjectInfoResponse>('create_project', { request }),
    update: (request: ProjectUpdateRequest) => invoke<ProjectInfoResponse>('update_project', { request }),
    delete: (request: ProjectDeleteRequest) => invoke<void>('delete_project', { request }),
  },

  workspace: {
    getRoot: (request: WorkspaceRootRequest) => invoke<WorkspaceRootResponse>('get_workspace_root', { request }),
    listEntries: (request: WorkspaceTreeRequest) =>
      invoke<WorkspaceTreeEntryListResponse>('list_workspace_entries', { request }),
    readFile: (request: WorkspaceFileReadRequest) =>
      invoke<WorkspaceFileContentResponse>('read_workspace_file', { request }),
    searchRefs: (request: WorkspaceReferenceSuggestRequest) =>
      invoke<WorkspaceReferenceSuggestionListResponse>('search_workspace_refs', { request }),
    resolveRef: (request: WorkspaceReferenceResolveRequest) =>
      invoke<WorkspaceReferencePreviewResponse>('resolve_workspace_ref', { request }),
    testRef: (request: WorkspaceReferenceProbeRequest) =>
      invoke<WorkspaceReferenceProbeResponse>('test_workspace_ref', { request }),
    getGitStatus: (request: WorkspaceGitStatusRequest) =>
      invoke<WorkspaceGitStatusResponse>('get_workspace_git_status', { request }),
    getGitDiff: (request: WorkspaceGitDiffRequest) =>
      invoke<WorkspaceGitDiffResponse>('get_workspace_git_diff', { request }),
    openEditor: (request: WorkspaceEditorOpenRequest) => invoke<void>('open_workspace_editor', { request }),
  },

  journal: {
    getBlame: (request: JournalBlameRequest) => invoke<JournalBlameResponse>('get_journal_blame', { request }),
    listVersions: (request: JournalFileHistoryRequest) =>
      invoke<JournalVersionListResponse>('list_journal_versions', { request }),
    readVersion: (request: JournalVersionContentRequest) =>
      invoke<JournalVersionContentResponse>('read_journal_version', { request }),
  },

  memories: {
    list: (request: MemoryListRequest) => invoke<MemoryListResponse>('list_memories', { request }),
    create: (request: MemoryCreateRequest) => invoke<MemoryInfoResponse>('create_memory', { request }),
    update: (request: MemoryUpdateRequest) => invoke<MemoryInfoResponse>('update_memory', { request }),
    delete: (request: MemoryDeleteRequest) => invoke<number>('delete_memories', { request }),
    restore: (request: MemoryRestoreRequest) => invoke<number>('restore_memories', { request }),
    listSubjects: () => invoke<MemorySubjectListResponse>('list_memory_subjects'),
    deleteSubject: (request: MemorySubjectDeleteRequest) => invoke<number>('delete_memory_subject', { request }),
    updateSubject: (request: MemorySubjectUpdateRequest) => invoke<void>('update_memory_subject', { request }),
    getEnums: () => invoke<MemoryEnumsResponse>('get_memory_enums'),
  },

  dream: {
    getConfig: () => invoke<DreamConfigInfoResponse>('get_dream_config'),
    setConfig: (request: DreamConfigUpdateRequest) => invoke<DreamConfigInfoResponse>('set_dream_config', { request }),
    listRuns: (request: DreamRunListRequest) => invoke<DreamRunListResponse>('list_dream_runs', { request }),
    startRun: (request: DreamRunStartRequest) => invoke<DreamRunInfoResponse>('start_dream_run', { request }),
    restoreRun: (request: DreamRunRestoreRequest) =>
      invoke<DreamRunRestoreInfoResponse>('restore_dream_run', { request }),
  },

  todos: {
    get: (request: TodoListReadRequest) => invoke<TodoInfoResponse | null>('get_todo_list', { request }),
  },

  usage: {
    getReport: (request: UsageReportRequest) => invoke<UsageBucketListResponse>('get_usage_report', { request }),
    listGaps: (request: UsageGapListRequest) => invoke<UsageGapListResponse>('list_usage_gaps', { request }),
    getCacheMisses: (request: UsageCacheMissRequest) =>
      invoke<UsageCacheMissInfoResponse>('get_usage_cache_misses', { request }),
  },

  preferences: {
    get: <K extends PreferenceKey>(request: PreferenceReadRequest<K>) =>
      invoke<PreferenceInfoResponse<K>>('get_preference', { request }),
    set: (request: PreferenceUpdateRequest) => invoke<void>('set_preference', { request }),
  },

  mcp: {
    listServers: () => invoke<McpServerListResponse>('list_mcp_servers'),
    createServer: (request: McpServerCreateRequest) => invoke<McpServerInfoResponse>('create_mcp_server', { request }),
    updateServer: (request: McpServerUpdateRequest) => invoke<McpServerInfoResponse>('update_mcp_server', { request }),
    deleteServer: (request: McpServerDeleteRequest) => invoke<void>('delete_mcp_server', { request }),
    connectServer: (request: McpServerConnectRequest) => invoke<void>('connect_mcp_server', { request }),
    disconnectServer: (request: McpServerDisconnectRequest) => invoke<void>('disconnect_mcp_server', { request }),
    setToolEnabled: (request: McpToolEnabledUpdateRequest) =>
      invoke<McpServerInfoResponse>('set_mcp_tool_enabled', { request }),
    getDefaultPolicy: () => invoke<McpDefaultPolicyInfoResponse>('get_mcp_default_policy'),
    setDefaultPolicy: (request: McpDefaultPolicyUpdateRequest) =>
      invoke<McpDefaultPolicyInfoResponse>('set_mcp_default_policy', { request }),
    setServerPolicy: (request: McpServerPolicyUpdateRequest) =>
      invoke<McpServerInfoResponse>('set_mcp_server_policy', { request }),
    setToolPolicy: (request: McpToolPolicyUpdateRequest) =>
      invoke<McpServerInfoResponse>('set_mcp_tool_policy', { request }),
    approveAlwaysTools: (request: McpServerApproveAlwaysToolsRequest) =>
      invoke<McpServerInfoResponse>('set_mcp_approved_always_tools', { request }),
    listServerTools: (request: McpToolListRequest) => invoke<McpServerToolListResponse>('list_mcp_tools', { request }),
    listConnectionStatuses: () => invoke<McpConnectionStatusListResponse>('list_mcp_connection_statuses'),
    listAllTools: () => invoke<McpToolListResponse>('list_tools'),
  },

  approvals: {
    listPending: () => invoke<PendingApprovalListResponse>('list_pending_approvals'),
    submitDecision: (request: ApprovalDecisionRequest) => invoke<void>('submit_approval_decision', { request }),
  },

  subAgents: {
    steer: (request: ConversationSteerRequest) => invoke<void>('send_conversation_steer', { request }),
  },

  platform: {
    getInfo: () => invoke<PlatformInfoResponse>('get_platform'),
    getWindowInsets: () => invoke<WindowInsetsInfoResponse>('get_window_insets'),
    listSystemFonts: () => invoke<FontFamilyListResponse>('list_system_fonts'),
    getManageStorageStatus: () => invoke<boolean>('get_manage_storage_status'),
    openManageStorageSettings: () => invoke<void>('open_manage_storage_settings'),
    getAndroidPermissions: () => invoke<AndroidPermissionsInfoResponse>('get_android_permissions'),
    openAndroidPermissionSettings: (request: AndroidPermissionSettingsOpenRequest) =>
      invoke<void>('open_android_permission_settings', { request }),
    startMediaProjection: () => invoke<boolean>('start_media_projection'),
    stopMediaProjection: () => invoke<void>('stop_media_projection'),
    startShizukuAuthorization: () => invoke<boolean>('start_shizuku_authorization'),
    testRootAccess: () => invoke<boolean>('test_root_access'),
    setPhoneUseConfig: (request: PhoneUseConfigUpdateRequest) =>
      invoke<AndroidPermissionsInfoResponse>('set_phone_use_config', { request }),
    selectSafDirectory: () => invoke<SafRootListResponse>('select_saf_directory'),
    listSafRoots: () => invoke<SafRootListResponse>('list_saf_roots'),
    deleteSafRoot: (request: SafRootDeleteRequest) => invoke<SafRootListResponse>('delete_saf_root', { request }),
    selectCameraPhoto: () => invoke<string | null>('select_camera_photo'),
    selectGalleryImage: () => invoke<string | null>('select_gallery_image'),
    resolveFileName: (request: FileNameResolveRequest) => invoke<string>('resolve_file_name', { request }),
    getAppInfo: () => invoke<AppInfoResponse>('get_app_info'),
  },

  hooks: {
    getStatus: () => invoke<HookStatusInfoResponse>('get_hooks_status'),
    getConfig: () => invoke<HookConfigInfoResponse>('get_hooks_config'),
    setConfig: (request: HookConfigUpdateRequest) => invoke<HookConfigInfoResponse>('set_hooks_config', { request }),
    resetToken: () => invoke<string>('reset_hooks_token'),
    start: () => invoke<void>('start_hooks'),
    stop: () => invoke<void>('stop_hooks'),
  },

  board: {
    listTasks: () => invoke<BoardTaskListResponse>('list_board_tasks'),
    createTask: (request: BoardTaskCreateRequest) => invoke<BoardTaskInfoResponse>('create_board_task', { request }),
    attachTask: (request: BoardTaskAttachRequest) => invoke<BoardTaskInfoResponse>('attach_board_task', { request }),
    updateTask: (request: BoardTaskUpdateRequest) => invoke<BoardTaskInfoResponse>('update_board_task', { request }),
    startTask: (request: BoardTaskStartRequest) => invoke<BoardTaskStartResponse>('start_board_task', { request }),
    deleteTaskWorktree: (request: BoardTaskWorktreeDeleteRequest) =>
      invoke<BoardTaskInfoResponse>('delete_board_task_worktree', { request }),
    deleteTask: (request: BoardTaskDeleteRequest) => invoke<void>('delete_board_task', { request }),
    listTaskReviews: () => invoke<BoardTaskReviewListResponse>('list_board_task_reviews'),
    startTaskReview: (request: BoardTaskReviewStartRequest) =>
      invoke<BoardTaskReviewInfoResponse>('start_board_task_review', { request }),
    closeTaskReview: (request: BoardTaskReviewCloseRequest) => invoke<void>('close_board_task_review', { request }),
    listLocks: (request: BoardLockListRequest) => invoke<BoardLockListResponse>('list_board_locks', { request }),
    deleteLock: (request: BoardLockDeleteRequest) => invoke<void>('delete_board_lock', { request }),
    getReviewConfig: (request: BoardReviewConfigReadRequest) =>
      invoke<BoardReviewConfigInfoResponse>('get_board_review_config', { request }),
    setReviewConfig: (request: BoardReviewConfigUpdateRequest) =>
      invoke<BoardReviewConfigInfoResponse>('set_board_review_config', { request }),
    deleteReviewConfig: (request: BoardReviewConfigDeleteRequest) =>
      invoke<void>('delete_board_review_config', { request }),
  },

  acp: {
    openSession: (request: AcpSessionOpenRequest) => invoke<string>('open_acp_session', { request }),
    sendPrompt: (request: AcpPromptSendRequest) => invoke<void>('send_acp_prompt', { request }),
    listSessions: (request: AcpSessionListRequest) =>
      invoke<AcpDiscoveredSessionListResponse>('list_acp_sessions', { request }),
    importSession: (request: AcpImportSessionRequest) =>
      invoke<AcpImportSessionResponse>('import_acp_session', { request }),
    attachSession: (request: AcpSessionAttachRequest) => invoke<void>('attach_acp_session', { request }),
    getSession: (request: AcpSessionReadRequest) =>
      invoke<AcpConversationSessionInfoResponse | null>('get_acp_session', { request }),
    stopTurn: (request: AcpTurnStopRequest) => invoke<void>('stop_acp_turn', { request }),
    closeSession: (request: AcpSessionCloseRequest) => invoke<void>('close_acp_session', { request }),
    listLiveSessions: () => invoke<AcpLiveConversationIdsResponse>('list_live_acp_sessions'),
    getSessionConfig: (request: AcpSessionConfigReadRequest) =>
      invoke<AcpConfigOptionListResponse>('get_acp_session_config', { request }),
    setSessionConfig: (request: AcpSessionConfigUpdateRequest) =>
      invoke<AcpConfigOptionListResponse>('set_acp_session_config', { request }),
    listAgents: () => invoke<AcpAgentListResponse>('list_acp_agents'),
    createAgent: (request: AcpAgentCreateRequest) => invoke<AcpAgentInfoResponse>('create_acp_agent', { request }),
    updateAgent: (request: AcpAgentUpdateRequest) => invoke<AcpAgentInfoResponse>('update_acp_agent', { request }),
    deleteAgent: (request: AcpAgentDeleteRequest) => invoke<void>('delete_acp_agent', { request }),
    testAgent: (request: AcpAgentTestRequest) => invoke<AcpCheckResponse>('test_acp_agent', { request }),
    startAuth: (request: AcpAuthStartRequest) => invoke<void>('start_acp_auth', { request }),
    disconnectAuth: (request: AcpAuthDisconnectRequest) => invoke<void>('disconnect_acp_auth', { request }),
    startTerminalAuth: (request: AcpTerminalAuthStartRequest) =>
      invoke<AcpTerminalAuthStartResponse>('start_acp_terminal_auth', { request }),
    sendTerminalInput: (request: AcpTerminalInputSendRequest) => invoke<void>('send_acp_terminal_input', { request }),
    setTerminalSize: (request: AcpTerminalSizeUpdateRequest) => invoke<void>('set_acp_terminal_size', { request }),
    stopTerminalAuth: (request: AcpTerminalAuthStopRequest) => invoke<void>('stop_acp_terminal_auth', { request }),
  },

  remoteAgents: {
    listAdapters: () => invoke<RemoteAgentDescriptorListResponse>('list_remote_agent_adapters'),
    startAuth: (request: RemoteAgentAdapterRequest) =>
      invoke<RemoteAuthChallengeResponse>('start_remote_agent_auth', { request }),
    cancelAuth: (request: RemoteAgentAdapterRequest) => invoke<void>('cancel_remote_agent_auth', { request }),
    getAuthStatus: (request: RemoteAgentAdapterRequest) =>
      invoke<RemoteAuthStatusResponse>('get_remote_agent_auth_status', { request }),
    disconnectAuth: (request: RemoteAgentAdapterRequest) => invoke<void>('disconnect_remote_agent_auth', { request }),
    listAgents: (request: RemoteAgentListRequest) => invoke<RemoteAgentPageResponse>('list_remote_agents', { request }),
    listSessions: (request: RemoteAgentSessionListRequest) =>
      invoke<RemoteSessionPageResponse>('list_remote_agent_sessions', { request }),
    openSession: (request: RemoteAgentSessionOpenRequest) =>
      invoke<RemoteSessionOpenResponse>('open_remote_agent_session', { request }),
    getSession: (request: RemoteAgentSessionReadRequest) =>
      invoke<RemoteSessionInfoResponse | null>('get_remote_agent_session', { request }),
    fetchHistory: (request: RemoteAgentHistoryFetchRequest) =>
      invoke<RemoteReconcileReportResponse>('fetch_remote_agent_history', { request }),
    sendPrompt: (request: RemoteAgentPromptSendRequest) => invoke<void>('send_remote_agent_prompt', { request }),
    stopTurn: (request: RemoteAgentTurnStopRequest) => invoke<void>('stop_remote_agent_turn', { request }),
    closeSession: (request: RemoteAgentSessionCloseRequest) => invoke<void>('close_remote_agent_session', { request }),
    listLiveSessions: () => invoke<RemoteLiveConversationIdsResponse>('list_live_remote_agent_sessions'),
  },

  queue: {
    list: (request: QueuedPromptListRequest) => invoke<QueuedPromptListResponse>('list_queued_prompts', { request }),
    create: (request: QueuedPromptCreateRequest) =>
      invoke<QueuedPromptInfoResponse>('create_queued_prompt', { request }),
    delete: (request: QueuedPromptDeleteRequest) => invoke<void>('delete_queued_prompt', { request }),
    setOrder: (request: QueuedPromptReorderRequest) => invoke<void>('set_queued_prompt_order', { request }),
    update: (request: QueuedPromptUpdateRequest) => invoke<void>('update_queued_prompt', { request }),
    start: (request: QueuedPromptReleaseRequest) => invoke<void>('start_queued_prompts', { request }),
  },

  backgroundTasks: {
    list: (request: BackgroundTaskListRequest) =>
      invoke<BackgroundTaskListResponse>('list_background_tasks', { request }),
    listCounts: () => invoke<BackgroundTaskCountListResponse>('list_background_task_counts'),
    stop: (request: BackgroundTaskStopRequest) =>
      invoke<BackgroundTaskInfoResponse>('stop_background_task', { request }),
    readOutput: (request: BackgroundTaskOutputReadRequest) =>
      invoke<BackgroundTaskOutputInfoResponse>('read_background_task_output', { request }),
  },

  composerDrafts: {
    get: (request: ComposerDraftReadRequest) =>
      invoke<ComposerDraftInfoResponse | null>('get_composer_draft', { request }),
    set: (request: ComposerDraftUpsertRequest) => invoke<ComposerDraftWriteResponse>('set_composer_draft', { request }),
    delete: (request: ComposerDraftDeleteRequest) =>
      invoke<ComposerDraftWriteResponse>('delete_composer_draft', { request }),
  },

  remote: {
    getStatus: () => invoke<RemoteStatusResponse>('get_remote_status'),
    getConfig: () => invoke<RemoteConfigInfoResponse>('get_remote_config'),
    setConfig: (request: RemoteConfigUpdateRequest) =>
      invoke<RemoteConfigInfoResponse>('set_remote_config', { request }),
    start: () => invoke<RemoteStatusResponse>('start_remote'),
    stop: () => invoke<RemoteStatusResponse>('stop_remote'),
    resetToken: () => invoke<RemoteConfigInfoResponse>('reset_remote_token'),
    listAddresses: () => invoke<RemoteAddressesResponse>('list_remote_addresses'),
  },

  voice: {
    testEcho: (request: VoiceProbeEchoRequest) => invoke<number>('test_voice_echo', { request }),
    startPrewarm: () => invoke<void>('start_voice_prewarm'),
    stopPrewarm: () => invoke<void>('stop_voice_prewarm'),
    getModelStatus: () => invoke<VoiceModelStatusInfoResponse>('get_voice_model_status'),
    startModelDownload: (request: VoiceModelDownloadRequest) => invoke<void>('start_voice_model_download', { request }),
    stopModelDownload: () => invoke<void>('stop_voice_model_download'),
    importModel: (request: VoiceModelImportRequest) =>
      invoke<VoiceModelStatusInfoResponse>('import_voice_model', { request }),
    deleteModel: () => invoke<void>('delete_voice_model'),
    startRecording: () => invoke<void>('start_voice_recording'),
    stopRecording: () => invoke<VoiceTranscriptResponse>('stop_voice_recording'),
    cancelRecording: () => invoke<void>('cancel_voice_recording'),
    getAssistConfig: () => invoke<VoiceAssistConfigInfoResponse>('get_voice_assist_config'),
    setAssistConfig: (request: VoiceAssistConfigUpdateRequest) =>
      invoke<VoiceAssistConfigInfoResponse>('set_voice_assist_config', { request }),
    getAssistHudState: () => invoke<VoiceAssistHudStateResponse>('get_voice_assist_hud_state'),
    startAssist: (request: VoiceAssistStartRequest) => invoke<void>('start_voice_assist', { request }),
    stopAssist: (request: VoiceAssistStopRequest) => invoke<void>('stop_voice_assist', { request }),
    submitAssistText: (request: VoiceAssistTextSubmitRequest) => invoke<void>('submit_voice_assist_text', { request }),
    setAssistHudFocusable: (request: VoiceAssistHudFocusableRequest) =>
      invoke<void>('set_voice_assist_hud_focusable', { request }),
    openAssistConversation: () => invoke<void>('open_voice_assist_conversation'),
  },

  skills: {
    list: () => invoke<SkillListResponse>('list_skills'),
    rescan: () => invoke<SkillListResponse>('invoke_skill_rescan'),
    readBody: (request: SkillBodyReadRequest) => invoke<string>('read_skill_body', { request }),
    create: (request: SkillCreateRequest) => invoke<SkillInfoResponse>('create_skill', { request }),
    update: (request: SkillUpdateRequest) => invoke<SkillInfoResponse>('update_skill', { request }),
    delete: (request: SkillDeleteRequest) => invoke<void>('delete_skill', { request }),
    listBindings: (request: SkillBindingListRequest) =>
      invoke<SkillBindingNamesResponse>('list_skill_bindings', { request }),
    setBinding: (request: SkillBindingUpdateRequest) =>
      invoke<SkillBindingNamesResponse>('set_skill_binding', { request }),
  },

  logs: {
    read: (request: LogQueryRequest) => invoke<LogPageResponse>('read_logs', { request }),
    listFiles: () => invoke<LogFileListResponse>('list_log_files'),
    getSettings: () => invoke<LogSettingsResponse>('get_log_settings'),
    setLevel: (request: LogLevelUpdateRequest) => invoke<void>('set_log_level', { request }),
    export: (request: LogExportRequest) => invoke<LogExportResponse>('export_logs', { request }),
  },

  tools: {
    listCustom: () => invoke<CustomToolListResponse>('list_custom_tools'),
    createCustom: (request: CustomToolCreateRequest) =>
      invoke<CustomToolInfoResponse>('create_custom_tool', { request }),
    updateCustom: (request: CustomToolUpdateRequest) =>
      invoke<CustomToolInfoResponse>('update_custom_tool', { request }),
    deleteCustom: (request: CustomToolDeleteRequest) => invoke<void>('delete_custom_tool', { request }),
    setServiceKey: (request: ServiceKeyUpdateRequest) => invoke<void>('set_service_key', { request }),
    testServiceKey: (request: ServiceKeyTestRequest) => invoke<boolean>('test_service_key', { request }),
  },

  media: {
    create: (request: MediaGenerationCreateRequest) =>
      invoke<MediaGenerationInfoResponse>('create_media_generation', { request }),
    list: (request: MediaGenerationListRequest) =>
      invoke<MediaGenerationListResponse>('list_media_generations', { request }),
    get: (request: MediaGenerationReadRequest) =>
      invoke<MediaGenerationInfoResponse | null>('get_media_generation', { request }),
    cancel: (request: MediaGenerationCancelRequest) => invoke<boolean>('cancel_media_generation', { request }),
    delete: (request: MediaGenerationDeleteRequest) => invoke<boolean>('delete_media_generation', { request }),
    export: (request: MediaGenerationExportRequest) =>
      invoke<MediaGenerationExportResponse>('export_media_generation', { request }),
  },

  vault: {
    getStatus: () => invoke<VaultStatusInfoResponse>('get_vault_status'),
    readRecoveryKey: () => invoke<VaultRecoveryKeyResponse>('read_vault_recovery_key'),
    completeRecoveryBackup: (request: VaultRecoveryBackupConfirmRequest) =>
      invoke<VaultStatusInfoResponse>('complete_vault_recovery_backup', { request }),
    exportDatabase: (request: VaultDatabaseExportRequest) =>
      invoke<VaultDatabaseExportResponse>('export_vault_database', { request }),
    lock: () => invoke<VaultStatusInfoResponse>('close_vault_session'),
    unlockWithPassphrase: (request: VaultPassphraseUnlockRequest) =>
      invoke<VaultStatusInfoResponse>('open_vault_with_passphrase', { request }),
    unlockWithBiometric: () => invoke<VaultStatusInfoResponse>('open_vault_with_biometric'),
    setPassphrase: (request: VaultPassphraseSetRequest) =>
      invoke<VaultStatusInfoResponse>('set_vault_passphrase', { request }),
    changePassphrase: (request: VaultPassphraseChangeRequest) =>
      invoke<VaultStatusInfoResponse>('update_vault_passphrase', { request }),
    removePassphrase: (request: VaultPassphraseRemoveRequest) =>
      invoke<VaultStatusInfoResponse>('delete_vault_passphrase', { request }),
    setBiometric: (request: VaultBiometricSetRequest) =>
      invoke<VaultStatusInfoResponse>('set_vault_biometric', { request }),
    removeBiometric: (request: VaultBiometricRemoveRequest) =>
      invoke<VaultStatusInfoResponse>('delete_vault_biometric', { request }),
    updateLockPolicy: (request: VaultLockPolicyUpdateRequest) =>
      invoke<VaultStatusInfoResponse>('update_vault_lock_policy', { request }),
    recoverWithRecoveryKey: (request: VaultRecoveryUnlockRequest) =>
      invoke<VaultStatusInfoResponse>('restore_vault_with_recovery_key', { request }),
    verifyDatabase: (request: VaultVerifyRequest) => invoke<VaultVerifyResponse>('test_vault_database', { request }),
    exportDatabaseWithRecoveryKey: (request: VaultRecoveryExportRequest) =>
      invoke<VaultDatabaseExportResponse>('export_vault_database_with_recovery_key', { request }),
  },
}
