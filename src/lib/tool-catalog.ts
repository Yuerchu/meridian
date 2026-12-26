/**
 * Every tool this app knows by name, and every decision the front end makes
 * about one — declared once, here.
 *
 * **Adding a tool means adding it here.** The native half is held to
 * `src-tauri/crates/core/tool-catalog.json`, which `meridian-core` generates
 * from each tool's own `spec()`: `tool-catalog.test.ts` fails for a native
 * tool with no entry, an entry for a tool core no longer has, an argument key
 * the tool's schema does not define, a label missing from either locale, and
 * a tool drawn as read-only here that core does not classify as a read. The
 * hosted half (Claude Code's tools, by the name `claude-agent-acp` reports in
 * `_meta.claudeCode.toolName`) has no generated source; its argument keys are
 * copied from the Agent SDK's `sdk-tools.d.ts` and the probe recordings, and
 * the test holds every key used below to that list.
 *
 * **Near tools are twins, and a difference between twins is declared.** A
 * hosted `Read` and a native `read_file` do the same thing under different
 * argument names; `twin` puts them in one group, and the test requires every
 * member of a group to agree on how it folds, whether it reads, whether it
 * may be decided from a notification, whether it blocks the turn, and so on —
 * or to say in `differs` why not. That is where "the hosted one never got the
 * fix" stops being something nobody notices.
 *
 * Kept free of aliases and JSX so node can run it on its own.
 */

/** How the arguments are drawn under the head row.
 *
 *  - `fields` — each argument a labelled row (`ToolValue` for anything that is
 *    not a short string); the identifying one goes in the title.
 *  - `diff` — the file change the arguments describe (`toolFileDiffs`).
 *  - `command` — the command as highlighted shell.
 *  - `own-block` — the tool has a block of its own and draws everything. */
export type ToolArgsView = 'fields' | 'diff' | 'command' | 'own-block'

/** How a successful result is drawn. A one-line result of a non-reading tool
 *  is a sentence in the footer whatever this says.
 *
 *  - `read-file` / `search` / `glob` / `directory` / `command` — the parsers
 *    in `lib/tool-output.ts`, matched to the backend's exact templates.
 *  - `markdown` — prose the tool returned (a skill, a sub-agent's report).
 *  - `text` — lines the tool wrote for a person or a model, kept as written.
 *  - `structured` — a JSON document, drawn as fields and lists; text when it
 *    does not parse. The choice for a tool whose output nobody has recorded.
 *  - `own-block` — the tool's own block draws its outcome. */
export type ToolResultView =
  'read-file' | 'search' | 'glob' | 'directory' | 'command' | 'markdown' | 'text' | 'structured' | 'own-block'

/** What the identifying argument is, which decides how it is drawn: a path
 *  keeps its file name, a command keeps its first line. */
export type IdentKind = 'path' | 'command' | 'text'

/** The badge a finished call folds into. */
export type FoldKind = 'commands' | 'files' | 'searches' | 'skills' | 'memory' | 'context'

/** Which arguments describe a file change, and so which diff the card draws. */
export type DiffKind = 'write' | 'edit' | 'patch'

/** The tools with a block of their own, beyond the generic card. */
export type BlockKind = 'ask' | 'web-search' | 'enter-plan' | 'exit-plan' | 'delegate' | 'todos' | 'hosted-todos'

/** What a finished call did to the files under the project, for the changes
 *  panel. `modify` and `delete` name the argument(s) holding the path. */
export type TouchKind =
  | { op: 'modify'; key: string | readonly string[] }
  | { op: 'delete'; key: string | readonly string[] }
  | { op: 'move' }
  | { op: 'patch' }

/** The properties twins are compared on. */
export type TwinProperty =
  'ident' | 'fold' | 'reading' | 'readOnly' | 'interactive' | 'ask' | 'diff' | 'touches' | 'block'

export interface ToolUi {
  side: 'native' | 'hosted' | 'provider'
  /** The group of near tools this one belongs to; alone when absent. */
  twin?: string
  args: ToolArgsView
  result: ToolResultView
  /** Where the identifying argument is read from: the first of `keys` that
   *  holds a non-empty string. `patch` is derived from an `apply_patch`
   *  envelope's file header. Absent: the tool has none worth a title. */
  ident?: { kind: IdentKind; keys: readonly string[] } | 'patch'
  /** A completed call folds into this badge. */
  fold?: FoldKind
  /** The result is what the tool read, kept in the body however short. */
  reading?: true
  /** The tool only reads, so Allow/Deny may be offered outside its card. The
   *  keys only narrow what is read and are drawn under the identifying one;
   *  any other argument the call carries withdraws the offer. */
  readOnly?: readonly string[]
  /** A running call is waiting on a person, not working. */
  interactive?: true
  /** It asks the user questions: a form, not an approval. */
  ask?: true
  diff?: DiffKind
  touches?: TouchKind
  block?: BlockKind
  /** A hosted tool: its input keys, as `sdk-tools.d.ts` or a probe recording
   *  states them. Native keys come from the catalog instead. */
  params?: readonly string[]
  /** Alternate input keys accepted when a hosted ACP agent (e.g. Antigravity)
   *  emits a tool with the same name as a native Meridian tool under different
   *  parameter names. Kept separate from `core`'s schema so the native catalog
   *  gate stays strict. */
  hostedParams?: readonly string[]
  /** Why this twin differs from the others in its group, per property. */
  differs?: Partial<Record<TwinProperty, string>>
}

/** The prefix this app's own tool bridge gives the tools it lends a hosted
 *  agent (`acp/bridge.rs`); the test holds it to the catalog. */
export const BRIDGE_PREFIX = 'mcp__meridian__'

const path = (...keys: string[]) => ({ kind: 'path' as const, keys })
const command = { kind: 'command' as const, keys: ['command'] }
const nativeCommand = { kind: 'command' as const, keys: ['command', 'CommandLine'] }
const text = (...keys: string[]) => ({ kind: 'text' as const, keys })

/** Same output either way: the tool names its own text, nothing else. */
const plain = (side: ToolUi['side'], extra: Partial<ToolUi> = {}): ToolUi => ({
  side,
  args: 'fields',
  result: 'text',
  ...extra,
})

/** A hosted tool whose output no recording has shown; drawn as the generic
 *  view draws anything, which is what it got before it was listed. */
const unrecorded = (params: readonly string[], extra: Partial<ToolUi> = {}): ToolUi => ({
  side: 'hosted',
  args: 'fields',
  result: 'structured',
  params,
  ...extra,
})

export const TOOLS: Readonly<Record<string, ToolUi>> = {
  // ---- reading ----
  read_file: {
    side: 'native',
    twin: 'read',
    args: 'fields',
    result: 'read-file',
    ident: path('path', 'Path'),
    fold: 'files',
    reading: true,
    readOnly: ['StartLine', 'EndLine', 'ByteOffset'],
    hostedParams: ['Path', 'StartLine', 'EndLine', 'ByteOffset'],
  },
  Read: {
    side: 'hosted',
    twin: 'read',
    args: 'fields',
    result: 'read-file',
    ident: path('file_path'),
    fold: 'files',
    reading: true,
    readOnly: ['offset', 'limit', 'pages'],
    params: ['file_path', 'offset', 'limit', 'pages'],
  },
  view_file: {
    side: 'hosted',
    twin: 'read',
    args: 'fields',
    result: 'read-file',
    ident: path('AbsolutePath'),
    fold: 'files',
    reading: true,
    readOnly: ['StartLine', 'EndLine'],
    params: ['AbsolutePath', 'StartLine', 'EndLine', 'toolAction', 'toolSummary'],
  },
  view_file_outline: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: path('AbsolutePath'),
    fold: 'files',
    reading: true,
    readOnly: ['ItemOffset'],
    params: ['AbsolutePath', 'ItemOffset', 'toolAction', 'toolSummary'],
  },
  view_code_item: {
    side: 'hosted',
    args: 'fields',
    result: 'read-file',
    ident: path('File'),
    fold: 'files',
    reading: true,
    readOnly: ['NodePaths'],
    params: ['File', 'NodePaths', 'toolAction', 'toolSummary'],
  },
  list_directory: {
    side: 'native',
    twin: 'list',
    args: 'fields',
    result: 'directory',
    ident: path('path'),
    fold: 'searches',
    reading: true,
    readOnly: [],
  },
  list_dir: {
    side: 'hosted',
    twin: 'list',
    args: 'fields',
    result: 'text',
    ident: path('DirectoryPath'),
    fold: 'searches',
    reading: true,
    readOnly: [],
    params: ['DirectoryPath', 'toolAction', 'toolSummary'],
  },
  glob: {
    side: 'native',
    twin: 'glob',
    args: 'fields',
    result: 'glob',
    ident: text('pattern'),
    fold: 'searches',
    reading: true,
    readOnly: ['path'],
  },
  Glob: {
    side: 'hosted',
    twin: 'glob',
    args: 'fields',
    result: 'glob',
    ident: text('pattern'),
    fold: 'searches',
    reading: true,
    readOnly: ['path'],
    params: ['pattern', 'path'],
  },
  find_by_name: {
    side: 'hosted',
    twin: 'glob',
    args: 'fields',
    result: 'text',
    ident: text('Pattern'),
    fold: 'searches',
    reading: true,
    readOnly: ['SearchDirectory', 'Extensions', 'Excludes', 'Type', 'MaxDepth', 'FullPath'],
    params: [
      'Pattern',
      'SearchDirectory',
      'Extensions',
      'Excludes',
      'Type',
      'MaxDepth',
      'FullPath',
      'toolAction',
      'toolSummary',
    ],
  },
  search_files: {
    side: 'native',
    twin: 'search',
    args: 'fields',
    result: 'search',
    ident: text('pattern'),
    fold: 'searches',
    reading: true,
    // `path` is required here and is what decides where the search reads.
    readOnly: ['path', 'max_results'],
  },
  Grep: {
    side: 'hosted',
    twin: 'search',
    args: 'fields',
    result: 'text',
    ident: text('pattern'),
    fold: 'searches',
    reading: true,
    readOnly: ['path', 'glob', 'type', 'output_mode', '-i', '-n', '-A', '-B', '-C', 'multiline', 'head_limit'],
    params: [
      'pattern',
      'path',
      'glob',
      'output_mode',
      '-B',
      '-A',
      '-C',
      'context',
      '-n',
      '-i',
      '-o',
      'type',
      'head_limit',
      'offset',
      'multiline',
    ],
  },
  grep_search: {
    side: 'hosted',
    twin: 'search',
    args: 'fields',
    result: 'text',
    ident: text('Query'),
    fold: 'searches',
    reading: true,
    readOnly: ['SearchPath', 'Includes', 'CaseInsensitive', 'IsRegex', 'FixedStrings', 'MatchPerLine'],
    params: [
      'Query',
      'SearchPath',
      'Includes',
      'CaseInsensitive',
      'IsRegex',
      'FixedStrings',
      'MatchPerLine',
      'toolAction',
      'toolSummary',
    ],
  },

  // ---- writing ----
  write_file: {
    side: 'native',
    twin: 'write',
    args: 'diff',
    result: 'text',
    ident: path('path', 'Path'),
    diff: 'write',
    touches: { op: 'modify', key: ['path', 'Path'] },
    hostedParams: ['Path', 'Content', 'Overwrite', 'Append', 'ArtifactMetadata'],
  },
  Write: {
    side: 'hosted',
    twin: 'write',
    args: 'diff',
    result: 'text',
    ident: path('file_path'),
    diff: 'write',
    touches: { op: 'modify', key: 'file_path' },
    params: ['file_path', 'content'],
  },
  write_to_file: {
    side: 'hosted',
    twin: 'write',
    args: 'diff',
    result: 'text',
    ident: path('TargetFile'),
    diff: 'write',
    touches: { op: 'modify', key: 'TargetFile' },
    params: ['TargetFile', 'CodeContent', 'Description', 'Overwrite', 'ArtifactMetadata', 'toolAction', 'toolSummary'],
  },
  edit_file: {
    side: 'native',
    twin: 'edit',
    args: 'diff',
    result: 'text',
    ident: path('file_path', 'Path'),
    diff: 'edit',
    touches: { op: 'modify', key: ['file_path', 'Path'] },
    hostedParams: ['Path', 'Target', 'Replacement', 'Edits', 'ArtifactMetadata'],
  },
  Edit: {
    side: 'hosted',
    twin: 'edit',
    args: 'diff',
    result: 'text',
    ident: path('file_path'),
    diff: 'edit',
    touches: { op: 'modify', key: 'file_path' },
    params: ['file_path', 'old_string', 'new_string', 'replace_all'],
  },
  replace_file_content: {
    side: 'hosted',
    twin: 'edit',
    args: 'diff',
    result: 'text',
    ident: path('TargetFile'),
    diff: 'edit',
    touches: { op: 'modify', key: 'TargetFile' },
    params: [
      'TargetFile',
      'TargetContent',
      'ReplacementContent',
      'StartLine',
      'EndLine',
      'AllowMultiple',
      'Description',
      'Instruction',
      'toolAction',
      'toolSummary',
    ],
  },
  multi_replace_file_content: {
    side: 'hosted',
    twin: 'edit',
    args: 'diff',
    result: 'text',
    ident: path('TargetFile'),
    diff: 'edit',
    touches: { op: 'modify', key: 'TargetFile' },
    params: ['TargetFile', 'ReplacementChunks', 'Description', 'Instruction', 'toolAction', 'toolSummary'],
  },
  NotebookEdit: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: path('notebook_path'),
    touches: { op: 'modify', key: 'notebook_path' },
    params: ['notebook_path', 'cell_id', 'new_source', 'cell_type', 'edit_mode'],
  },
  apply_patch: {
    side: 'native',
    args: 'diff',
    result: 'text',
    ident: 'patch',
    diff: 'patch',
    touches: { op: 'patch' },
  },
  delete_file: plain('native', { ident: path('path'), touches: { op: 'delete', key: 'path' } }),
  move_file: plain('native', { ident: path('from'), touches: { op: 'move' } }),

  // ---- shell ----
  run_command: {
    side: 'native',
    twin: 'shell',
    args: 'command',
    result: 'command',
    ident: nativeCommand,
    fold: 'commands',
    hostedParams: [
      'CommandLine',
      'Cwd',
      'WaitMsBeforeAsync',
      'IsDaemon',
      'NotificationTimeoutSeconds',
      'toolAction',
      'toolSummary',
    ],
  },
  Bash: {
    side: 'hosted',
    twin: 'shell',
    args: 'command',
    result: 'command',
    ident: command,
    fold: 'commands',
    params: ['command', 'timeout', 'description', 'run_in_background', 'dangerouslyDisableSandbox'],
  },
  // Not in `sdk-tools.d.ts`; the keys are the probe's. The model picks it over
  // `Bash` on Windows when it likes.
  PowerShell: {
    side: 'hosted',
    twin: 'shell',
    args: 'command',
    result: 'command',
    ident: command,
    fold: 'commands',
    params: ['command', 'description'],
  },
  TaskOutput: unrecorded(['task_id', 'block', 'timeout']),
  TaskStop: unrecorded(['task_id', 'shell_id']),
  Monitor: unrecorded(['description', 'timeout_ms', 'persistent', 'command', 'ws']),
  manage_task: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Action', 'TaskId'),
    fold: 'context',
    params: ['Action', 'TaskId', 'Input', 'toolAction', 'toolSummary'],
  },
  schedule: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Prompt'),
    params: [
      'DurationSeconds',
      'CronExpression',
      'Prompt',
      'TimerCondition',
      'MaxIterations',
      'IsDaemon',
      'ExactTiming',
      'toolAction',
      'toolSummary',
    ],
  },
  command_status: {
    side: 'hosted',
    args: 'fields',
    result: 'command',
    ident: text('CommandId'),
    fold: 'context',
    params: ['CommandId', 'OutputCharacterCount', 'WaitDurationSeconds', 'toolAction', 'toolSummary'],
  },
  send_command_input: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('CommandId'),
    params: ['CommandId', 'Input', 'Terminate', 'SafeToAutoRun', 'WaitMs', 'toolAction', 'toolSummary'],
  },

  // ---- the web ----
  web_search: {
    side: 'native',
    twin: 'web-search',
    args: 'own-block',
    result: 'own-block',
    block: 'web-search',
    differs: { ident: 'the block draws the query itself' },
  },
  // Vertex Gemini Interactions runs these on Google's side. They share the
  // source-bearing web-search block, but remain distinct names in the
  // transcript so the card says which provider capability ran.
  google_search: {
    side: 'provider',
    twin: 'web-search',
    args: 'own-block',
    result: 'own-block',
    block: 'web-search',
    params: ['queries', 'search_type'],
  },
  url_context: {
    side: 'provider',
    twin: 'web-search',
    args: 'own-block',
    result: 'own-block',
    block: 'web-search',
    params: ['urls'],
  },
  WebSearch: {
    side: 'hosted',
    twin: 'web-search',
    args: 'own-block',
    result: 'own-block',
    ident: text('query'),
    block: 'web-search',
    params: ['query', 'allowed_domains', 'blocked_domains'],
  },
  search_web: {
    side: 'hosted',
    twin: 'web-search',
    args: 'own-block',
    result: 'own-block',
    ident: text('query'),
    block: 'web-search',
    params: ['query', 'domain'],
  },
  WebFetch: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('url'),
    params: ['url', 'prompt'],
  },
  read_url_content: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('Url'),
    params: ['Url', 'toolAction', 'toolSummary'],
  },
  webview_browser: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('intention'),
    params: ['intention', 'observation', 'script', 'urls'],
  },
  browser_subagent: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('TaskName', 'Task'),
    params: ['TaskName', 'Task', 'RecordingName', 'toolAction', 'toolSummary'],
  },
  ToolSearch: unrecorded(['query', 'max_results'], { result: 'text', ident: text('query'), fold: 'context' }),

  // ---- media generation ----
  generate_image: plain('native', { ident: text('prompt') }),
  generate_video: plain('native', { ident: text('prompt') }),

  // ---- plans ----
  enter_plan: {
    side: 'native',
    twin: 'enter-plan',
    args: 'own-block',
    result: 'own-block',
    block: 'enter-plan',
    interactive: true,
  },
  EnterPlanMode: {
    side: 'hosted',
    twin: 'enter-plan',
    args: 'fields',
    result: 'text',
    params: [],
    differs: {
      block: 'it takes no reason to draw',
      interactive: 'the adapter switches modes in a PostToolUse hook; nothing shows it waiting on a person',
    },
  },
  exit_plan: {
    side: 'native',
    twin: 'exit-plan',
    args: 'own-block',
    result: 'own-block',
    block: 'exit-plan',
    interactive: true,
  },
  ExitPlanMode: {
    side: 'hosted',
    twin: 'exit-plan',
    args: 'own-block',
    result: 'own-block',
    block: 'exit-plan',
    interactive: true,
    // `plan` is not in `sdk-tools.d.ts`: the CLI adds the plan file's text to the
    // input it hands the permission check, which is where the block reads it.
    params: ['allowedPrompts', 'plan'],
  },
  // `{content, generation, sha256, file_sync_state}` — the plan is Markdown.
  read_plan: { side: 'native', args: 'fields', result: 'structured', fold: 'context' },
  // The patch is an `apply_patch` envelope against `plan.md`, which is the
  // app's and not the project's: it is drawn as a diff and touches nothing.
  update_plan: { side: 'native', args: 'diff', result: 'structured', diff: 'patch' },

  // ---- questions, checklists, delegation, skills ----
  ask_user: {
    side: 'native',
    twin: 'ask',
    args: 'own-block',
    result: 'own-block',
    block: 'ask',
    ask: true,
    interactive: true,
  },
  AskUserQuestion: {
    side: 'hosted',
    twin: 'ask',
    args: 'own-block',
    result: 'own-block',
    block: 'ask',
    ask: true,
    interactive: true,
    params: ['questions', 'answers', 'annotations', 'metadata'],
  },
  ask_question: {
    side: 'hosted',
    twin: 'ask',
    args: 'own-block',
    result: 'own-block',
    block: 'ask',
    ask: true,
    interactive: true,
    params: ['questions'],
  },
  update_todos: { side: 'native', twin: 'todos', args: 'own-block', result: 'own-block', block: 'todos' },
  TodoWrite: {
    side: 'hosted',
    twin: 'todos',
    args: 'own-block',
    result: 'own-block',
    block: 'hosted-todos',
    params: ['todos'],
  },
  update_steps: {
    side: 'hosted',
    twin: 'todos',
    args: 'own-block',
    result: 'own-block',
    block: 'hosted-todos',
    params: ['steps'],
  },
  update_focus: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('focus'),
    fold: 'context',
    params: ['focus'],
  },
  task_boundary: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('TaskName', 'TaskStatus'),
    fold: 'context',
    params: ['TaskName', 'TaskStatus', 'TaskSummary', 'Mode', 'PredictedTaskSize', 'toolAction', 'toolSummary'],
  },
  notify_user: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('Message'),
    params: ['Message', 'PathsToReview', 'BlockedOnUser', 'ShouldAutoProceed', 'toolAction', 'toolSummary'],
  },
  run_agent: { side: 'native', twin: 'delegate', args: 'own-block', result: 'own-block', block: 'delegate' },
  Agent: {
    side: 'hosted',
    twin: 'delegate',
    args: 'fields',
    result: 'markdown',
    params: [
      'description',
      'prompt',
      'subagent_type',
      'model',
      'run_in_background',
      'name',
      'team_name',
      'mode',
      'isolation',
    ],
    differs: { block: 'a hosted sub-agent’s own calls do not reach this app, so there is no group to draw' },
  },
  invoke_subagent: {
    side: 'hosted',
    twin: 'delegate',
    args: 'fields',
    result: 'markdown',
    ident: text('Role', 'TypeName'),
    params: ['TypeName', 'Role', 'Prompt', 'Model', 'Workspace', 'Subagents', 'toolAction', 'toolSummary'],
    differs: {
      block: 'a hosted sub-agent’s own calls do not reach this app, so there is no group to draw',
      ident: 'names the delegated sub-agent role or type in the trigger',
    },
  },
  define_subagent: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Name'),
    params: ['Name', 'Description', 'SystemPrompt', 'EnableWriteTools', 'EnableMCPTools', 'EnableSubagentTools'],
  },
  manage_subagents: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Action'),
    fold: 'context',
    params: ['Action', 'ConversationIds'],
  },
  send_message: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Recipient'),
    params: ['Recipient', 'Message'],
  },
  run_workflow: {
    side: 'hosted',
    args: 'fields',
    result: 'markdown',
    ident: text('Description', 'ScriptPath'),
    params: ['Description', 'Script', 'ScriptPath', 'Args', 'Cwd', 'WaitMsBeforeAsync'],
  },
  swarm: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('action', 'name', 'title'),
    params: ['action', 'name', 'brief', 'model', 'n', 'tasks', 'workspace', 'fork', 'title', 'all'],
  },
  call_mcp_tool: {
    side: 'hosted',
    args: 'fields',
    result: 'structured',
    ident: text('ToolName', 'ServerName'),
    params: ['ServerName', 'ToolName', 'Arguments'],
  },
  list_resources: {
    side: 'hosted',
    args: 'fields',
    result: 'structured',
    ident: text('ServerName'),
    fold: 'context',
    params: ['ServerName'],
  },
  read_resource: {
    side: 'hosted',
    args: 'fields',
    result: 'text',
    ident: text('Uri'),
    fold: 'context',
    reading: true,
    readOnly: ['ServerName'],
    params: ['ServerName', 'Uri'],
  },
  load_skill: {
    side: 'native',
    twin: 'skill',
    args: 'fields',
    result: 'markdown',
    ident: text('skill_name'),
    fold: 'skills',
  },
  // Not in `sdk-tools.d.ts`.
  Skill: {
    side: 'hosted',
    twin: 'skill',
    args: 'fields',
    result: 'markdown',
    ident: text('skill'),
    fold: 'skills',
    params: ['skill'],
  },
  TaskCreate: unrecorded(['subject', 'description', 'activeForm', 'metadata']),
  TaskGet: unrecorded(['taskId'], { fold: 'context' }),
  TaskList: unrecorded([], { fold: 'context' }),
  TaskUpdate: unrecorded([
    'taskId',
    'subject',
    'description',
    'activeForm',
    'status',
    'addBlocks',
    'addBlockedBy',
    'owner',
    'metadata',
  ]),
  Workflow: unrecorded(['script', 'name', 'description', 'title', 'args', 'scriptPath', 'resumeFromRunId']),
  ReportFindings: unrecorded(['level', 'findings']),
  // Not in `sdk-tools.d.ts`; nothing here reads its arguments.
  LSP: unrecorded([], { fold: 'context' }),

  // ---- memory, redaction, diagnostics: sentences and line lists ----
  save_memory: plain('native', { fold: 'memory' }),
  recall_memory: plain('native', { fold: 'memory' }),
  list_memories: plain('native', { fold: 'memory' }),
  delete_memory: plain('native', { fold: 'memory' }),
  add_redaction_rule: plain('native'),
  list_redaction_rules: plain('native', { fold: 'context' }),
  remove_redaction_rule: plain('native'),
  read_app_logs: plain('native', { fold: 'context' }),
  inspect_app_db: plain('native', {
    ident: text('action'),
    fold: 'context',
    reading: true,
    readOnly: ['sql', 'table', 'limit'],
  }),
  mutate_app_db: plain('native', { ident: text('sql') }),
  // A background command's log, its stop and the list: lines the backend
  // writes, a status line then the output.
  read_background_output: plain('native', { ident: text('task_id'), fold: 'context' }),
  stop_background_task: plain('native', { ident: text('task_id') }),
  list_background_tasks: plain('native', { fold: 'context' }),
  conversation_usage: plain('native', { fold: 'context' }),
  read_conversation: plain('native', { fold: 'context' }),

  // ---- kanban board collaboration ----
  board_request_review: plain('native', { ident: text('mode', 'summary') }),
  board_submit_review: plain('native', { ident: text('verdict') }),
  board_list_peers: plain('native', { fold: 'context', reading: true, readOnly: [] }),
  board_lock: plain('native', { ident: text('name', 'action') }),

  // ---- native desktop computer use ----
  computer_list_windows: plain('native', { fold: 'context', reading: true, readOnly: ['filter'] }),
  computer_capture: plain('native', { ident: text('hwnd'), reading: true, readOnly: ['max_width'] }),
  computer_inspect_ui: plain('native', {
    ident: text('hwnd'),
    fold: 'context',
    reading: true,
    readOnly: ['max_depth', 'max_nodes'],
  }),
  computer_focus_window: plain('native', { ident: text('hwnd') }),
  computer_click: plain('native', { ident: text('hwnd') }),
  computer_type_text: plain('native', { ident: text('hwnd') }),
  computer_press_key: plain('native', { ident: text('keys') }),
  computer_scroll: plain('native', { ident: text('hwnd') }),
  computer_launch_app: plain('native', { ident: text('app') }),

  // ---- native mobile phone use ----
  phone_list_apps: plain('native', { fold: 'context', reading: true, readOnly: ['filter'] }),
  phone_capture: plain('native', {
    reading: true,
    readOnly: ['max_width', 'annotate', 'draw_grid', 'clickable_only'],
  }),
  phone_inspect_ui: plain('native', {
    fold: 'context',
    reading: true,
    readOnly: ['max_nodes', 'clickable_only'],
  }),
  phone_launch_app: plain('native', { ident: text('package_name') }),
  phone_tap: plain('native', { ident: text('expected_package') }),
  phone_swipe: plain('native', { ident: text('expected_package') }),
  phone_type_text: plain('native', { ident: text('expected_package') }),
  phone_press_key: plain('native', { ident: text('key') }),
}

/**
 * The name to look a call up under. A tool this app lends a hosted agent
 * reaches the transcript as `mcp__meridian__<name>`, and it is the same tool:
 * same arguments, same output, same card. Anything else under `mcp__` is a
 * server whose tools nobody here has read, and keeps its name.
 */
export function canonicalToolName(name: string): string {
  if (!name.startsWith(BRIDGE_PREFIX)) return name
  const inner = name.slice(BRIDGE_PREFIX.length)
  return TOOLS[inner]?.side === 'native' ? inner : name
}

/** The entry for a call's tool, or `undefined` for MCP, custom tools and
 *  anything else whose shape is only known at runtime. */
export function toolUi(name: string): ToolUi | undefined {
  const key = canonicalToolName(name)
  return Object.prototype.hasOwnProperty.call(TOOLS, key) ? TOOLS[key] : undefined
}

/** It asks the user questions, so it is answered rather than approved. */
export function isAskTool(name: string): boolean {
  return toolUi(name)?.ask === true
}

/** The hosted tool names, in declaration order. */
export const HOSTED_TOOL_NAMES: readonly string[] = Object.keys(TOOLS).filter((name) => TOOLS[name].side === 'hosted')
