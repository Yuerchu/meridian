#!/usr/bin/env node
/**
 * Architecture guard for Meridian's model/DTO contract.
 *
 * It intentionally checks syntax-level invariants rather than business rules:
 * layer-specific persistence names, strict first-party request objects, and
 * exact monetary representations. Runtime tests still own semantic validation.
 *
 *   pnpm contracts:check
 *   pnpm contracts:check:staged
 */
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stagedSnapshot } from './staged-snapshot.mjs'
import { lineOf } from './transaction-graph-lib.mjs'
import { checkIpcWireParity } from './ipc-wire-parity.mjs'
import {
  bareEntityImports,
  entityTypeAliases,
  forbiddenJsonFallbacks,
  hasCanonicalDecimalCheck,
  hasForbiddenChannelIdentifier,
  isBooleanField,
  isMoneyLeafField,
  parseRustSerdeFieldAttributes,
  parseTsDiscriminatedUnion,
  rustEnumDeclarations,
  rustIntegerEnumWireValues,
  rustIpcFieldExpectation,
  rustIpcTypeToExpectedTs,
  rustProductionText,
  rustStringLiterals,
  rustStructDeclarations,
  rustStructFieldDeclarations,
  rustStructFields,
  rustTauriCommandDeclarations,
  rustTestOnlyFiles,
  rustTypeAliasDeclarations,
  seaEntityProblems,
  sqlBoolProblems,
  sqlCreateTableBody,
  tsTypeMatchesExpected,
  typescriptInterfaceFieldDeclarations,
  typescriptInterfaceFields,
  typescriptInterfaceGenericBounds,
  typescriptNumberUnionValues,
  typescriptStringUnionValues,
  typescriptTypeAliases,
  validatePreferenceKeyConsistency,
  validateSharedIpcFieldSerde,
} from './model-contract-rules.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const STAGED = process.argv.includes('--staged')
const problems = []

const slash = (path) => path.replaceAll('\\', '/')
// Core sources sit in the meridian-core submodule; "staged" there means the
// commit the outer index points at. See staged-snapshot.mjs.
const snapshot = STAGED ? stagedSnapshot(ROOT) : null

function readAt(path) {
  if (!STAGED) return readFileSync(join(ROOT, path), 'utf8')
  return snapshot.read(path)
}

function filesUnder(path, extensions) {
  if (STAGED) {
    return snapshot.list(path).filter((file) => extensions.some((extension) => file.endsWith(extension)))
  }
  const files = []
  const visit = (absolute) => {
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const child = join(absolute, entry.name)
      if (entry.isDirectory()) visit(child)
      else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(slash(relative(ROOT, child)))
    }
  }
  visit(join(ROOT, path))
  return files
}

function add(file, message) {
  problems.push(`${file}: ${message}`)
}

// 这个检查器按固定路径读的每一个文件。--staged 下 readAt 对缺失的文件返回 null，
// 之后大多数规则就静默跳过——删掉一个被检查的文件，规则会从「红」变成「没跑」，
// 而不是变成一条失败。所以先点名：少一个就是一条问题，两种模式都一样。
// 按目录枚举的文件（commands/、remote/、hooks/、src/）不在这里，少一个目录是另一种事故。
const REQUIRED_FILES = [
  'scripts/generate-invoke-response-schema.mjs',
  'scripts/check-ipc-surface.mjs',
  'src-tauri/Cargo.toml',
  'src-tauri/crates/core/Cargo.toml',
  'src-tauri/crates/provider-sdk/Cargo.toml',
  'src-tauri/crates/providers/Cargo.toml',
  'src-tauri/crates/core/schema.snapshot.sql',
  'src-tauri/crates/core/src/acp/import.rs',
  'src-tauri/crates/core/src/agent/auto_review/mod.rs',
  'src-tauri/crates/core/src/agent/compact.rs',
  'src-tauri/crates/core/src/agent/pricing.rs',
  'src-tauri/crates/core/src/db/entity/mod.rs',
  'src-tauri/crates/core/src/db/sea/ops/conversation.rs',
  'src-tauri/crates/core/src/db/sea/ops/message.rs',
  'src-tauri/crates/core/src/db/sea/ops/usage.rs',
  'src-tauri/crates/core/src/db/types.rs',
  'src-tauri/crates/provider-sdk/src/decimal.rs',
  'src-tauri/crates/decimal/src/lib.rs',
  'src-tauri/crates/core/src/events.rs',
  'src-tauri/crates/core/src/hooks/mod.rs',
  'src-tauri/crates/core/src/ipc/mod.rs',
  'src-tauri/crates/core/src/ipc/approval.rs',
  'src-tauri/crates/core/src/ipc/assistant.rs',
  'src-tauri/crates/core/src/ipc/chat.rs',
  'src-tauri/crates/core/src/ipc/composer_draft.rs',
  'src-tauri/crates/core/src/ipc/conversation.rs',
  'src-tauri/crates/core/src/ipc/credits.rs',
  'src-tauri/crates/core/src/ipc/devices.rs',
  'src-tauri/crates/core/src/ipc/dream.rs',
  'src-tauri/crates/core/src/ipc/mcp.rs',
  'src-tauri/crates/core/src/ipc/media_gen.rs',
  'src-tauri/crates/core/src/ipc/memory.rs',
  'src-tauri/crates/core/src/ipc/message.rs',
  'src-tauri/crates/core/src/ipc/model_config.rs',
  'src-tauri/crates/core/src/ipc/preference.rs',
  'src-tauri/crates/core/src/ipc/project.rs',
  'src-tauri/crates/core/src/ipc/provider.rs',
  'src-tauri/crates/core/src/ipc/queue.rs',
  'src-tauri/crates/core/src/ipc/secret.rs',
  'src-tauri/crates/core/src/ipc/server_auth.rs',
  'src-tauri/crates/core/src/ipc/skill.rs',
  'src-tauri/crates/core/src/ipc/sub_agent.rs',
  'src-tauri/crates/core/src/ipc/todo.rs',
  'src-tauri/crates/core/src/ipc/usage.rs',
  'src-tauri/crates/core/src/logging/reader.rs',
  'src-tauri/crates/provider-sdk/src/balance.rs',
  'src-tauri/crates/providers/src/catalog.rs',
  'src-tauri/crates/provider-sdk/src/chat.rs',
  'src-tauri/crates/core/src/tools/mod.rs',
  'src-tauri/crates/core/src/workspace/reference.rs',
  'src-tauri/src/command_table.rs',
  'src-tauri/src/commands/acp.rs',
  'src-tauri/src/commands/approval.rs',
  'src-tauri/src/commands/assistant.rs',
  'src-tauri/src/commands/chat.rs',
  'src-tauri/src/commands/conversation.rs',
  'src-tauri/src/commands/dev.rs',
  'src-tauri/src/commands/entity_response.rs',
  'src-tauri/src/commands/hooks.rs',
  'src-tauri/src/commands/journal.rs',
  'src-tauri/src/commands/logs.rs',
  'src-tauri/src/commands/mcp.rs',
  'src-tauri/src/commands/memory.rs',
  'src-tauri/src/commands/message.rs',
  'src-tauri/src/commands/model_config.rs',
  'src-tauri/src/commands/models_dev.rs',
  'src-tauri/src/commands/preference.rs',
  'src-tauri/src/commands/project.rs',
  'src-tauri/src/commands/provider.rs',
  'src-tauri/src/commands/queue.rs',
  'src-tauri/src/commands/remote.rs',
  'src-tauri/src/commands/secret.rs',
  'src-tauri/src/commands/skill.rs',
  'src-tauri/src/commands/sub_agent.rs',
  'src-tauri/src/commands/tool_system.rs',
  'src-tauri/src/commands/usage.rs',
  'src-tauri/src/commands/user_command.rs',
  'src-tauri/src/commands/voice.rs',
  'src-tauri/src/commands/workspace.rs',
  'src-tauri/src/platform.rs',
  'src-tauri/src/remote/dispatch.rs',
  'src-tauri/src/remote/http.rs',
  'src/api.ts',
  'src/dev/schema-data.ts',
  'src/lib/app-event.ts',
  'src/lib/chat-stream-event.ts',
  'src/lib/composer-intent.ts',
  'src/lib/invoke-response-schema.generated.ts',
  'src/lib/ipc-surface.generated.ts',
  'src/lib/transport.ts',
  'src/types.ts',
]
for (const file of REQUIRED_FILES) {
  const present = STAGED ? snapshot.read(file) != null : existsSync(join(ROOT, file))
  if (!present) add(file, '缺少必需文件：这个检查器按路径读它，文件没了规则就只是不跑，不会红')
}

try {
  const generatorFile = 'scripts/generate-invoke-response-schema.mjs'
  const generatorSource = STAGED ? readAt(generatorFile) : null
  if (STAGED && generatorSource == null) throw new Error(`${generatorFile} is missing from the staged snapshot`)
  const generatorUrl = STAGED
    ? `data:text/javascript;base64,${Buffer.from(generatorSource.replace(/^#![^\n]*\n/, '')).toString('base64')}`
    : new URL('./generate-invoke-response-schema.mjs', import.meta.url).href
  const generator = await import(generatorUrl)
  if (typeof generator.runInvokeResponseSchemaGenerator !== 'function') {
    throw new Error(`${generatorFile} must export runInvokeResponseSchemaGenerator`)
  }
  generator.runInvokeResponseSchemaGenerator({ root: ROOT, check: true, staged: STAGED })
} catch (error) {
  add('src/lib/invoke-response-schema.generated.ts', String(error).trim())
}

try {
  const ipcGateFile = 'scripts/check-ipc-surface.mjs'
  const ipcGateSource = STAGED ? readAt(ipcGateFile) : null
  if (STAGED && ipcGateSource == null) throw new Error(`${ipcGateFile} is missing from the staged snapshot`)
  const ipcGate = await import(new URL('./check-ipc-surface.mjs', import.meta.url).href)
  if (typeof ipcGate.runIpcSurfaceCheck !== 'function') {
    throw new Error(`${ipcGateFile} must export runIpcSurfaceCheck`)
  }
  ipcGate.runIpcSurfaceCheck({ root: ROOT, check: true, staged: STAGED })
} catch (error) {
  add('src/lib/ipc-surface.generated.ts', String(error).trim())
}

function requireRustFields(file, structName, expected) {
  const source = readAt(file)
  const fields = source == null ? null : rustStructFields(source, structName)
  if (fields == null) {
    add(file, `缺少契约结构 ${structName}`)
    return
  }
  for (const [field, allowed] of Object.entries(expected)) {
    const actual = fields.get(field)
    if (actual == null) add(file, `${structName} 缺少 ${field}`)
    else if (!allowed.test(actual)) add(file, `${structName}.${field} 类型不符合硬契约，当前为 ${actual}`)
  }
}

function requireTypescriptFields(file, interfaceName, expected) {
  const source = readAt(file)
  const fields = source == null ? null : typescriptInterfaceFields(source, interfaceName)
  if (fields == null) {
    add(file, `缺少契约接口 ${interfaceName}`)
    return
  }
  for (const [field, allowed] of Object.entries(expected)) {
    const actual = fields.get(field)
    if (actual == null) add(file, `${interfaceName} 缺少 ${field}`)
    else if (!allowed.test(actual)) add(file, `${interfaceName}.${field} 类型不符合硬契约，当前为 ${actual}`)
  }
}

function requireTypescriptRequiredFields(file, interfaceName, fieldNames) {
  const source = readAt(file)
  const fields = source == null ? null : typescriptInterfaceFieldDeclarations(source, interfaceName)
  if (fields == null) {
    add(file, `缺少契约接口 ${interfaceName}`)
    return
  }
  for (const field of fieldNames) {
    const declaration = fields.get(field)
    if (declaration == null) add(file, `${interfaceName} 缺少 ${field}`)
    else if (declaration.optional) {
      add(file, `${interfaceName}.${field} 必须是 required key；nullable 只能用显式 null 表达`)
    }
  }
}

function requireTypescriptOptionalFields(file, interfaceName, fieldNames) {
  const source = readAt(file)
  const fields = source == null ? null : typescriptInterfaceFieldDeclarations(source, interfaceName)
  if (fields == null) {
    add(file, `缺少契约接口 ${interfaceName}`)
    return
  }
  for (const field of fieldNames) {
    const declaration = fields.get(field)
    if (declaration == null) add(file, `${interfaceName} 缺少 ${field}`)
    else if (!declaration.optional) add(file, `${interfaceName}.${field} 是 patch 字段，必须保持 optional`)
  }
}

function requireTypescriptStringKeyedFields(file, interfaceName, expected) {
  const source = readAt(file)
  const body = source?.match(new RegExp(`export\\s+interface\\s+${interfaceName}\\b[^\\{]*\\{([\\s\\S]*?)\\n\\}`))?.[1]
  if (body == null) {
    add(file, `缺少契约接口 ${interfaceName}`)
    return
  }
  const fields = new Map()
  for (const match of body.matchAll(/^\s*(?:(\w+)|['"]([^'"]+)['"])\??\s*:\s*([^;\r\n]+);?\s*$/gm)) {
    fields.set(match[1] ?? match[2], match[3].replace(/\s+/g, ' ').trim())
  }
  for (const [field, allowed] of Object.entries(expected)) {
    const actual = fields.get(field)
    if (actual == null) add(file, `${interfaceName} 缺少 ${field}`)
    else if (!allowed.test(actual)) add(file, `${interfaceName}.${field} 类型不符合硬契约，当前为 ${actual}`)
  }
}

function requireRustFunctionArgument(file, functionName, field, allowed) {
  const source = readAt(file)
  const declaration =
    source == null ? null : rustTauriCommandDeclarations(source).find(({ name }) => name === functionName)
  const actual = declaration?.parameters.find(({ name }) => name === field)?.type
  if (actual == null) add(file, `${functionName} 缺少结构化参数 ${field}`)
  else if (!allowed.test(actual)) add(file, `${functionName}.${field} 不得以 JSON String 暴露，当前为 ${actual}`)

  const businessParameters = declaration?.parameters.filter(({ name, type }) => {
    if (/^(?:app|state|window|webview_window)$/.test(name)) return false
    return !/\btauri::(?:AppHandle|State|Window|WebviewWindow)\b/.test(type)
  })
  if (businessParameters != null && (businessParameters.length !== 1 || businessParameters[0]?.name !== field)) {
    add(file, `${functionName} 必须只接收名为 ${field} 的单一业务 DTO`)
  }
}

const modelFiles = filesUnder('src-tauri/crates/core/src/db/models', ['.rs'])
for (const file of modelFiles) {
  const source = readAt(file)
  if (source == null) continue

  for (const match of source.matchAll(
    /^(?:pub(?:\([^)]*\))?\s+)?type\s+(\w+)(?:<[^>]+>)?\s*=\s*(?:\w+::)*(\w+(?:Row|Insert|Changeset))(?:<[^>]+>)?;/gm,
  )) {
    add(file, `禁止 persistence 兼容别名 ${match[1]} = ${match[2]}`)
  }

  for (const declaration of rustStructDeclarations(source)) {
    const { attributes, name } = declaration
    const queryable = /\b(?:Queryable|QueryableByName|Selectable|Identifiable)\b/.test(attributes)
    const insertable = /\bInsertable\b/.test(attributes)
    const changeset = /\bAsChangeset\b/.test(attributes)
    const roles = Number(queryable) + Number(insertable) + Number(changeset)
    if (roles > 1) add(file, `${name} 同时承担多个 persistence 角色，请拆成 Row / Insert / Changeset`)
    if (queryable && !name.endsWith('Row')) add(file, `持久化行 ${name} 必须以 Row 结尾`)
    if (insertable && !name.endsWith('Insert')) add(file, `持久化新增类型 ${name} 必须以 Insert 结尾`)
    if (changeset && !name.endsWith('Changeset')) add(file, `持久化变更类型 ${name} 必须以 Changeset 结尾`)
  }
}

const commandFiles = filesUnder('src-tauri/src/commands', ['.rs'])
for (const file of commandFiles) {
  const source = readAt(file)
  if (source == null) continue

  for (const declaration of rustStructDeclarations(source)) {
    const { attributes, isPublic, name } = declaration
    if (isPublic && /(?:Input|Dto|DTO|Patch)$/.test(name)) {
      add(file, `${name} 必须使用具体的 *Request / *InfoResponse / *ListResponse 后缀`)
    }
    if (file !== 'src-tauri/src/commands/entity_response.rs' && isPublic && /\bDeserialize\b/.test(attributes)) {
      if (!name.endsWith('Request') && !name.endsWith('Response')) {
        add(file, `公开命令 DTO ${name} 必须以 Request 或 Response 结尾`)
      }
      if (!/deny_unknown_fields/.test(attributes)) add(file, `${name} 必须使用 serde deny_unknown_fields`)
    }
    if (isPublic) {
      for (const [field, type] of rustStructFields(source, name) ?? []) {
        if (isBooleanField(field) && !/\bbool\b/.test(type)) {
          add(file, `公开 IPC 布尔字段 ${name}.${field} 必须使用 bool，当前为 ${type}`)
        }
      }
    }
  }
  if (/serde\([^\]]*\balias\s*=/.test(source)) add(file, 'first-party command DTO 禁止 serde alias')

  for (const match of source.matchAll(
    /#\[tauri::command\][\s\S]{0,700}?\b(?:async\s+)?fn\s+(\w+)[\s\S]{0,500}?->\s*Result<([^\r\n{]+)/g,
  )) {
    // Diesel 的 Row / Insert / Changeset，和 SeaORM 的 Model / ActiveModel，都是持久化层的形状。
    if (/\b(?:Row|Insert|Changeset|Model|ActiveModel)\b/.test(match[2])) {
      add(file, `命令 ${match[1]} 的公开返回值泄漏 persistence 类型`)
    }
  }
  for (const match of source.matchAll(/Result\s*<\s*Vec\s*<\s*(\w+InfoResponse)\s*>\s*,/g)) {
    add(file, `IPC 实体列表不得直接返回 Vec<${match[1]}>，请定义并使用 *ListResponse`)
  }

  // Create/update/upsert writes may carry routing identifiers directly, but
  // multiple loose payload fields must be one strict named Request DTO. This
  // keeps a field addition from silently widening both Tauri and remote IPC.
  for (const command of rustTauriCommandDeclarations(source)) {
    const businessParameters = command.parameters.filter(
      ({ name }) => !/^_?(?:app|state|window|webview_window)$/.test(name),
    )
    if (businessParameters.length > 1) {
      add(file, `命令 ${command.name} 的多个业务参数必须合并为一个严格命名 Request`)
    }

    if (!/^(?:create|update|upsert)_/.test(command.name)) continue
    const payload = command.parameters.filter(({ name, type }) => {
      if (/^(?:app|state|window|webview_window)$/.test(name)) return false
      if (/\btauri::(?:AppHandle|State|Window|WebviewWindow)\b/.test(type)) return false
      if (/^(?:id|ids)$/.test(name) || /_(?:id|ids)$/.test(name)) return false
      if (/Request\s*>?$/.test(type)) return false
      return true
    })
    if (payload.length > 1) {
      add(
        file,
        `写命令 ${command.name} 有多个散装业务参数 (${payload.map(({ name }) => name).join(', ')})，必须收敛为 *CreateRequest / *UpdateRequest`,
      )
    }
  }
}

const entityResponseFile = 'src-tauri/src/commands/entity_response.rs'
const entityResponses = readAt(entityResponseFile)
if (entityResponses != null) {
  for (const match of entityResponses.matchAll(
    /\b(?:strict_)?entity_response!\(\s*([\w:]+)\s*,\s*(\w+)\s*,\s*(\w+)/g,
  )) {
    // A Diesel row, or a SeaORM entity's Model named through its module
    // (`tool_category::Model`): either way the shape stops at this file.
    if (!match[1].endsWith('Row') && !/^\w+::Model$/.test(match[1])) {
      add(entityResponseFile, `${match[1]} 不是明确的 persistence Row 或 <entity>::Model`)
    }
    if (!match[2].endsWith('InfoResponse')) add(entityResponseFile, `${match[2]} 必须以 InfoResponse 结尾`)
    if (!match[3].endsWith('ListResponse')) add(entityResponseFile, `${match[3]} 必须以 ListResponse 结尾`)
  }
  for (const match of entityResponses.matchAll(/pub type\s+(\w+)\s*=\s*Vec<(\w+)>;/g)) {
    if (match[2].endsWith('InfoResponse') && !match[1].endsWith('ListResponse')) {
      add(entityResponseFile, `${match[1]} 是实体列表，必须以 ListResponse 结尾`)
    }
    if (match[1].endsWith('ListResponse') && !match[2].endsWith('InfoResponse')) {
      add(entityResponseFile, `${match[1]} 的元素必须是 *InfoResponse`)
    }
  }

  // SQLite represents booleans as i32. Every row reaches IPC as a SeaORM model
  // whose flags are SqlBool, strict at the read (db/types.rs, held there by the
  // rule below) — the Diesel reads convert into the same model through the same
  // check — so no response decodes an integer itself, and the field rule below
  // keeps a public flag a bool.

  // Also cover explicit/macro field declarations so a future response cannot
  // move a SQLite flag back into an integer-typed field list.
  const productionResponses = entityResponses.split(/\r?\n#\[cfg\(test\)\]/, 1)[0]
  for (const match of productionResponses.matchAll(
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:\s*((?:(?:Option|OverrideField)<[^,\r\n]+>|bool|[iu](?:8|16|32|64|128)))\s*,/gm,
  )) {
    if (isBooleanField(match[1]) && !/\bbool\b/.test(match[2])) {
      add(entityResponseFile, `公开 SQLite 布尔字段 ${match[1]} 必须使用 bool，当前为 ${match[2]}`)
    }
  }
}

// JSON-backed database columns are an implementation detail. IPC exposes the
// decoded collection/object, never the SQLite string that happens to store it.
requireRustFields('src-tauri/crates/core/src/ipc/assistant.rs', 'AssistantInfoResponse', {
  enabled_tools: /^Option<Vec<String>>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/conversation.rs', 'ConversationInfoResponse', {
  thinking_level: /^Option<(?:\w+::)*StoredThinkingLevel>$/,
  mode: /^Option<(?:\w+::)*ChatMode>$/,
})
requireRustFields(entityResponseFile, 'JournalVersionInfoResponse', {
  op: /^JournalOperation$/,
  source: /^JournalSource$/,
  origin: /^Option<(?:\w+::)*TurnOrigin>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/memory.rs', 'MemoryInfoResponse', {
  scope_type: /^(?:\w+::)*MemoryScope$/,
  memory_type: /^(?:\w+::)*MemoryType$/,
  origin: /^(?:\w+::)*Origin$/,
  visibility: /^(?:\w+::)*Visibility$/,
  deleted_by: /^Option<(?:\w+::)*DeletedBy>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/project.rs', 'ProjectInfoResponse', {
  source_type: /^(?:\w+::)*ProjectSource$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/queue.rs', 'QueuedPromptInfoResponse', {
  delivery: /^(?:\w+::)*QueueDelivery$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/skill.rs', 'SkillInfoResponse', {
  source: /^SkillSource$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/todo.rs', 'TodoListInfoResponse', {
  status: /^(?:\w+::)*TodoListStatus$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/todo.rs', 'TodoItemInfoResponse', {
  status: /^(?:\w+::)*TodoItemStatus$/,
})
requireRustFields(entityResponseFile, 'CustomToolInfoResponse', {
  parameters_schema: /^(?:serde_json::)?Map<String, (?:serde_json::)?Value>$/,
  permission: /^(?:\w+::)*Permission$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/assistant.rs', 'AssistantUpdateRequest', {
  id: /^String$/,
  enabled_tools: /^Option<Option<Vec<String>>>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/assistant.rs', 'AssistantCreateRequest', {
  model_id: /^RequiredNullable<String>$/,
  temperature: /^RequiredNullable<f32>$/,
  top_p: /^RequiredNullable<f32>$/,
  max_tokens: /^RequiredNullable<i32>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/memory.rs', 'MemoryCreateRequest', {
  project_id: /^RequiredNullable<String>$/,
  subject_scope_id: /^RequiredNullable<String>$/,
  memory_type: /^RequiredNullable<MemoryType>$/,
  owner_only: /^RequiredNullable<bool>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/project.rs', 'ProjectCreateRequest', {
  path: /^RequiredNullable<String>$/,
  source_id: /^RequiredNullable<String>$/,
  assistant_id: /^RequiredNullable<String>$/,
  description: /^RequiredNullable<String>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/skill.rs', 'SkillCreateRequest', {
  display_name: /^RequiredNullable<String>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/skill.rs', 'SkillUpdateRequest', {
  dir_name: /^String$/,
})
requireRustFields('src-tauri/src/commands/tool_system.rs', 'CustomToolUpdateRequest', {
  id: /^String$/,
  parameters_schema: /^Option<serde_json::Map<String, serde_json::Value>>$/,
})
requireRustFields('src-tauri/src/commands/tool_system.rs', 'CustomToolCreateRequest', {
  parameters_schema: /^RequiredNullable<serde_json::Map<String, serde_json::Value>>$/,
  args_template: /^RequiredNullable<String>$/,
  working_directory: /^RequiredNullable<String>$/,
  timeout_ms: /^RequiredNullable<i32>$/,
  permission: /^RequiredNullable<Permission>$/,
})
const modelConfigIpcFile = 'src-tauri/crates/core/src/ipc/model_config.rs'
const providerIpcFile = 'src-tauri/crates/core/src/ipc/provider.rs'
const mcpIpcFile = 'src-tauri/crates/core/src/ipc/mcp.rs'
requireRustFields(modelConfigIpcFile, 'ModelConfigInfoResponse', {
  profile: /^ModelProfileInfoResponse$/,
  overrides_pricing: /^bool$/,
  pricing_tiers: /^Vec<(?:\w+::)*PriceTier>$/,
  server_tools: /^Option<Vec<(?:\w+::)*ServerToolKind>>$/,
  effective_pricing: /^ModelPricingInfoResponse$/,
})
// The model's own description, shared by every provider that reaches it.
requireRustFields(modelConfigIpcFile, 'ModelProfileInfoResponse', {
  capability_overrides: /^Option<(?:\w+::)*ProviderCapabilityOverrides>$/,
  pricing_tiers: /^Vec<(?:\w+::)*PriceTier>$/,
  model_count: /^i64$/,
})
requireRustFields(modelConfigIpcFile, 'ModelPricingInfoResponse', {
  pricing_tiers: /^Vec<(?:\w+::)*PriceTier>$/,
})
requireRustFields('src-tauri/crates/provider-sdk/src/chat.rs', 'ProviderCapabilities', {
  server_tools: /^Vec<ServerToolKind>$/,
})
requireRustFields(modelConfigIpcFile, 'ProviderCapabilityOverrides', {
  server_tools: /^OverrideField<Vec<(?:\w+::)*ServerToolKind>>$/,
})
requireRustFields(modelConfigIpcFile, 'ModelConfigUpsertRequest', {
  provider_id: /^String$/,
  model_id: /^String$/,
  profile: /^ModelProfileUpsertRequest$/,
  overrides_pricing: /^bool$/,
  pricing_tiers: /^Vec<(?:\w+::)*PriceTier>$/,
  server_tools: /^RequiredNullable<Vec<(?:\w+::)*ServerToolKind>>$/,
})
requireRustFields(modelConfigIpcFile, 'ModelProfileUpsertRequest', {
  id: /^RequiredNullable<String>$/,
  name: /^String$/,
  max_output_tokens: /^RequiredNullable<i32>$/,
  capability_overrides: /^RequiredNullable<(?:\w+::)*ProviderCapabilityOverrides>$/,
  pricing_tiers: /^Vec<(?:\w+::)*PriceTier>$/,
})
requireRustFields(modelConfigIpcFile, 'ModelConfigReadRequest', {
  provider_id: /^String$/,
  model_id: /^String$/,
})
requireRustFields(modelConfigIpcFile, 'PriceTierRequest', {
  input_price: /^(?:\w+::)*Decimal$/,
  output_price: /^(?:\w+::)*Decimal$/,
  cache_read_price: /^RequiredNullable<(?:\w+::)*Decimal>$/,
  cache_write_price: /^RequiredNullable<(?:\w+::)*Decimal>$/,
  cache_write_1h_price: /^RequiredNullable<(?:\w+::)*Decimal>$/,
})
requireRustFields(providerIpcFile, 'ProviderCreateRequest', {
  name: /^String$/,
  provider_type: /^ProviderType$/,
  base_url: /^String$/,
  api_format: /^RequiredNullable<ApiFormat>$/,
  catalog_id: /^RequiredNullable<String>$/,
  auth_option: /^RequiredNullable<String>$/,
})
requireRustFields(providerIpcFile, 'ProviderUpdateRequest', {
  id: /^String$/,
  name: /^Option<String>$/,
  provider_type: /^Option<ProviderType>$/,
  base_url: /^Option<String>$/,
  is_enabled: /^Option<bool>$/,
  api_format: /^Option<ApiFormat>$/,
  credential_kind: /^Option<CredentialKind>$/,
  transport_profile: /^Option<TransportProfile>$/,
})
requireRustFields(providerIpcFile, 'ProviderKeyUpdateRequest', {
  provider_id: /^String$/,
  api_key: /^String$/,
})
requireRustFields(providerIpcFile, 'ProviderModelListRequest', {
  provider_id: /^String$/,
  fetch_policy: /^ProviderModelFetchPolicy$/,
})
requireRustFields(providerIpcFile, 'ProviderCapabilitiesReadRequest', {
  provider_id: /^String$/,
  model_id: /^String$/,
})
const modelConfigIpcSource = readAt(modelConfigIpcFile)
if (!/<Vec<PriceTierRequest> as serde::Deserialize>::deserialize\(deserializer\)/.test(modelConfigIpcSource ?? '')) {
  add(modelConfigIpcFile, 'pricing_tiers 必须经 PriceTierRequest 严格反序列化')
}
if (
  !/#\[serde\(deserialize_with\s*=\s*"deserialize_price_tiers"\)\]\s*pub pricing_tiers:/.test(
    modelConfigIpcSource ?? '',
  )
) {
  add(modelConfigIpcFile, 'ModelConfigUpsertRequest.pricing_tiers 必须绑定严格 PriceTierRequest 反序列化器')
}
requireRustFields(mcpIpcFile, 'McpServerInfoResponse', {
  args: /^Option<Vec<String>>$/,
  env: /^Option<(?:BTreeMap|HashMap)<String, String>>$/,
  headers: /^Option<(?:BTreeMap|HashMap)<String, String>>$/,
})
requireRustFields(mcpIpcFile, 'McpServerUpdateRequest', {
  id: /^String$/,
  args: /^Option<Option<Vec<String>>>$/,
  env: /^Option<Option<(?:BTreeMap|HashMap)<String, String>>>$/,
  headers: /^Option<Option<(?:BTreeMap|HashMap)<String, String>>>$/,
})
requireRustFields(mcpIpcFile, 'McpServerCreateRequest', {
  command: /^RequiredNullable<String>$/,
  args: /^RequiredNullable<Vec<String>>$/,
  env: /^RequiredNullable<(?:BTreeMap|HashMap)<String, String>>$/,
  url: /^RequiredNullable<String>$/,
  headers: /^RequiredNullable<(?:BTreeMap|HashMap)<String, String>>$/,
})

const rustNamedCommandRequests = [
  ['src-tauri/src/commands/chat.rs', 'start_chat', 'ChatStartRequest'],
  ['src-tauri/src/commands/chat.rs', 'stop_chat', 'ChatStopRequest'],
  ['src-tauri/src/commands/user_command.rs', 'invoke_user_command', 'UserCommandRunRequest'],
  ['src-tauri/src/commands/user_command.rs', 'get_user_command_result', 'UserCommandResultReadRequest'],
  ['src-tauri/src/commands/user_command.rs', 'get_active_user_command', 'UserCommandActiveReadRequest'],
  ['src-tauri/src/commands/model_config.rs', 'set_model_config', 'ModelConfigUpsertRequest'],
  ['src-tauri/src/commands/model_config.rs', 'get_model_config', 'ModelConfigReadRequest'],
  ['src-tauri/src/commands/hooks.rs', 'set_hooks_config', 'HookConfigUpdateRequest'],
  ['src-tauri/src/commands/remote.rs', 'set_remote_config', 'RemoteConfigUpdateRequest'],
  ['src-tauri/src/commands/secret.rs', 'set_secret', 'SecretUpsertRequest'],
  ['src-tauri/src/commands/secret.rs', 'get_secret', 'SecretReadRequest'],
  ['src-tauri/src/commands/secret.rs', 'delete_secret', 'SecretDeleteRequest'],
  ['src-tauri/src/commands/preference.rs', 'get_preference', 'PreferenceReadRequest'],
  ['src-tauri/src/commands/acp.rs', 'list_acp_sessions', 'AcpSessionListRequest'],
  ['src-tauri/src/commands/acp.rs', 'import_acp_session', 'AcpImportSessionRequest'],
  ['src-tauri/src/commands/acp.rs', 'open_acp_session', 'AcpSessionOpenRequest'],
  ['src-tauri/src/commands/acp.rs', 'send_acp_prompt', 'AcpPromptSendRequest'],
  ['src-tauri/src/commands/acp.rs', 'attach_acp_session', 'AcpSessionAttachRequest'],
  ['src-tauri/src/commands/acp.rs', 'get_acp_session_config', 'AcpSessionConfigReadRequest'],
  ['src-tauri/src/commands/acp.rs', 'set_acp_session_config', 'AcpSessionConfigUpdateRequest'],
  ['src-tauri/src/commands/acp.rs', 'create_acp_agent', 'AcpAgentCreateRequest'],
  ['src-tauri/src/commands/acp.rs', 'update_acp_agent', 'AcpAgentUpdateRequest'],
  ['src-tauri/src/commands/acp.rs', 'delete_acp_agent', 'AcpAgentDeleteRequest'],
  ['src-tauri/src/commands/acp.rs', 'test_acp_agent', 'AcpAgentTestRequest'],
  ['src-tauri/src/commands/acp.rs', 'start_acp_auth', 'AcpAuthStartRequest'],
  ['src-tauri/src/commands/acp.rs', 'disconnect_acp_auth', 'AcpAuthDisconnectRequest'],
  ['src-tauri/src/commands/acp.rs', 'start_acp_terminal_auth', 'AcpTerminalAuthStartRequest'],
  ['src-tauri/src/commands/acp.rs', 'send_acp_terminal_input', 'AcpTerminalInputSendRequest'],
  ['src-tauri/src/commands/acp.rs', 'set_acp_terminal_size', 'AcpTerminalSizeUpdateRequest'],
  ['src-tauri/src/commands/acp.rs', 'stop_acp_terminal_auth', 'AcpTerminalAuthStopRequest'],
  ['src-tauri/src/commands/tool_system.rs', 'set_service_key', 'ServiceKeyUpdateRequest'],
  ['src-tauri/src/commands/dev.rs', 'test_voice_echo', 'VoiceProbeEchoRequest'],
  ['src-tauri/src/commands/conversation.rs', 'list_conversations', 'ConversationListRequest'],
  ['src-tauri/src/commands/conversation.rs', 'create_conversation', 'ConversationCreateRequest'],
  ['src-tauri/src/commands/conversation.rs', 'update_conversation', 'ConversationUpdateRequest'],
  ['src-tauri/src/commands/conversation.rs', 'invoke_conversation_compaction', 'ConversationCompactionRequest'],
  ['src-tauri/src/commands/conversation.rs', 'search_conversations', 'ConversationSearchRequest'],
  ['src-tauri/src/commands/assistant.rs', 'create_assistant', 'AssistantCreateRequest'],
  ['src-tauri/src/commands/assistant.rs', 'update_assistant', 'AssistantUpdateRequest'],
  ['src-tauri/src/commands/mcp.rs', 'create_mcp_server', 'McpServerCreateRequest'],
  ['src-tauri/src/commands/mcp.rs', 'update_mcp_server', 'McpServerUpdateRequest'],
  ['src-tauri/src/commands/memory.rs', 'create_memory', 'MemoryCreateRequest'],
  ['src-tauri/src/commands/memory.rs', 'update_memory', 'MemoryUpdateRequest'],
  ['src-tauri/src/commands/memory.rs', 'update_memory_subject', 'MemorySubjectUpdateRequest'],
  ['src-tauri/src/commands/project.rs', 'create_project', 'ProjectCreateRequest'],
  ['src-tauri/src/commands/project.rs', 'update_project', 'ProjectUpdateRequest'],
  ['src-tauri/src/commands/provider.rs', 'create_provider', 'ProviderCreateRequest'],
  ['src-tauri/src/commands/provider.rs', 'update_provider', 'ProviderUpdateRequest'],
  ['src-tauri/src/commands/provider.rs', 'set_provider_key', 'ProviderKeyUpdateRequest'],
  ['src-tauri/src/commands/provider.rs', 'list_provider_models', 'ProviderModelListRequest'],
  ['src-tauri/src/commands/provider.rs', 'get_provider_capabilities', 'ProviderCapabilitiesReadRequest'],
  ['src-tauri/src/commands/skill.rs', 'create_skill', 'SkillCreateRequest'],
  ['src-tauri/src/commands/skill.rs', 'update_skill', 'SkillUpdateRequest'],
  ['src-tauri/src/commands/tool_system.rs', 'create_custom_tool', 'CustomToolCreateRequest'],
  ['src-tauri/src/commands/tool_system.rs', 'update_custom_tool', 'CustomToolUpdateRequest'],
  ['src-tauri/src/commands/journal.rs', 'get_journal_blame', 'JournalBlameRequest'],
  ['src-tauri/src/commands/journal.rs', 'list_journal_versions', 'JournalFileHistoryRequest'],
  ['src-tauri/src/commands/journal.rs', 'read_journal_version', 'JournalVersionContentRequest'],
  ['src-tauri/src/commands/logs.rs', 'read_logs', 'LogQueryRequest'],
  ['src-tauri/src/commands/logs.rs', 'set_log_level', 'LogLevelUpdateRequest'],
  ['src-tauri/src/commands/logs.rs', 'export_logs', 'LogExportRequest'],
  ['src-tauri/src/commands/queue.rs', 'create_queued_prompt', 'QueuedPromptCreateRequest'],
  ['src-tauri/src/commands/queue.rs', 'delete_queued_prompt', 'QueuedPromptDeleteRequest'],
  ['src-tauri/src/commands/queue.rs', 'set_queued_prompt_order', 'QueuedPromptReorderRequest'],
  ['src-tauri/src/commands/queue.rs', 'update_queued_prompt', 'QueuedPromptUpdateRequest'],
  ['src-tauri/src/commands/approval.rs', 'submit_approval_decision', 'ApprovalDecisionRequest'],
  ['src-tauri/src/commands/sub_agent.rs', 'send_conversation_steer', 'ConversationSteerRequest'],
  ['src-tauri/src/commands/usage.rs', 'get_usage_report', 'UsageReportRequest'],
  ['src-tauri/src/commands/message.rs', 'read_message_context_item', 'MessageContextReadRequest'],
  ['src-tauri/src/commands/message.rs', 'get_conversation_snapshot', 'ConversationSnapshotRequest'],
  ['src-tauri/src/commands/message.rs', 'switch_message_branch', 'MessageBranchSwitchRequest'],
  ['src-tauri/src/commands/message.rs', 'delete_message', 'MessageDeleteRequest'],
  ['src-tauri/src/commands/message.rs', 'update_message_rating', 'MessageRatingUpdateRequest'],
  ['src-tauri/src/commands/message.rs', 'export_conversation', 'ConversationExportRequest'],
  ['src-tauri/src/commands/message.rs', 'upload_message_file', 'MessageFileUploadRequest'],
  ['src-tauri/src/commands/voice.rs', 'start_voice_model_download', 'VoiceModelDownloadRequest'],
  ['src-tauri/src/commands/voice.rs', 'import_voice_model', 'VoiceModelImportRequest'],
]
const typescriptContracts = readAt('src/types.ts')
const namedWriteApiSource = readAt('src/api.ts')
const commandTableSource = readAt('src-tauri/src/command_table.rs')
for (const [file, command, requestType] of rustNamedCommandRequests) {
  requireRustFunctionArgument(file, command, 'request', new RegExp(`^(?:\\w+::)*${requestType}$`))
  const commandTablePattern = new RegExp(`\\b${command}\\s*\\(\\s*request\\s*:\\s*[^,()]+,?\\s*\\)`)
  if (!commandTablePattern.test(commandTableSource ?? '')) {
    add('src-tauri/src/command_table.rs', `${command} 必须且只能注册 request 参数`)
  }
}

requireRustFields('src-tauri/src/commands/tool_system.rs', 'ServiceKeyUpdateRequest', {
  service: /^ServiceKey$/,
  key: /^String$/,
})
requireRustFields('src-tauri/src/commands/dev.rs', 'VoiceProbeEchoRequest', {
  sample_rate: /^u32$/,
  pcm: /^String$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/memory.rs', 'MemoryUpdateRequest', {
  memory_type: /^Option<MemoryType>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/memory.rs', 'MemorySubjectUpdateRequest', {
  subject_scope_id: /^String$/,
  is_pinned: /^RequiredNullable<bool>$/,
  opted_out: /^RequiredNullable<bool>$/,
})
requireTypescriptFields('src/types.ts', 'ServiceKeyUpdateRequest', {
  service: /^ServiceKey$/,
  key: /^string$/,
})
requireTypescriptFields('src/types.ts', 'VoiceProbeEchoRequest', {
  sample_rate: /^number$/,
  pcm: /^string$/,
})
requireTypescriptFields('src/types.ts', 'MemoryUpdateRequest', {
  memory_type: /^MemoryType$/,
})
requireTypescriptFields('src/types.ts', 'MemorySubjectUpdateRequest', {
  subject_scope_id: /^string$/,
  is_pinned: /^boolean \| null$/,
  opted_out: /^boolean \| null$/,
})
for (const [name, fields] of [
  ['ServiceKeyUpdateRequest', ['service', 'key']],
  ['VoiceProbeEchoRequest', ['sample_rate', 'pcm']],
  ['MemorySubjectUpdateRequest', ['subject_scope_id', 'is_pinned', 'opted_out']],
]) {
  requireTypescriptRequiredFields('src/types.ts', name, fields)
}

const usageCommandFile = 'src-tauri/src/commands/usage.rs'
const usageIpcFile = 'src-tauri/crates/core/src/ipc/usage.rs'
requireRustFields(usageIpcFile, 'UsageReportRequest', {
  dimension: /^UsageDimension$/,
  since_ms: /^Option<i64>$/,
  until_ms: /^Option<i64>$/,
  origin: /^Option<TurnOrigin>$/,
  conversation_id: /^Option<String>$/,
})
const usageCommandSource = readAt(usageCommandFile)
if (/pub async fn get_usage_report[\s\S]{0,300}?(?:db::ops::usage::|UsageFilter)/.test(usageCommandSource ?? '')) {
  add(usageCommandFile, 'get_usage_report 禁止直接暴露 core db-ops 查询类型')
}

const messageIpcFile = 'src-tauri/crates/core/src/ipc/message.rs'
const messageIpcSource = readAt(messageIpcFile)
requireRustFields(messageIpcFile, 'MessageContextInfoResponse', { kind: /^MessageContextKind$/ })
requireRustFields(messageIpcFile, 'MessageInfoResponse', {
  rating: /^Option<MessageRating>$/,
  tool_outcome: /^Option<ToolOutcome>$/,
  auto_review: /^Option<(?:std::collections::)?BTreeMap<String, AutoReviewVerdictInfoResponse>>$/,
  tool_diffs: /^Option<(?:std::collections::)?BTreeMap<String, Vec<ToolCallDiffInfoResponse>>>$/,
})
if (/struct AutoReviewVerdictInfoResponse[\s\S]{0,900}?skip_serializing_if/.test(messageIpcSource ?? '')) {
  add(messageIpcFile, 'AutoReviewVerdictInfoResponse nullable key 与 evidence 必须始终序列化')
}
requireRustFields(messageIpcFile, 'TurnInfoResponse', {
  status: /^TurnStatus$/,
  phase: /^Option<TurnPhase>$/,
  usage: /^Option<TurnUsageInfoResponse>$/,
})
requireRustFields(messageIpcFile, 'TurnUsageInfoResponse', {
  input_cost: /^Option<(?:\w+::)*Decimal>$/,
  output_cost: /^Option<(?:\w+::)*Decimal>$/,
  cache_cost: /^Option<(?:\w+::)*Decimal>$/,
  tool_cost: /^Option<(?:\w+::)*Decimal>$/,
  total_cost: /^Option<(?:\w+::)*Decimal>$/,
  pricing_status: /^TurnPricingStatus$/,
})
requireRustFields(messageIpcFile, 'SubAgentRunInfoResponse', {
  agent_kind: /^SubAgentKind$/,
  status: /^Option<TurnStatus>$/,
})
for (const forbidden of [
  /pub\s+kind:\s*(?:meridian_core|crate)::workspace::reference::MessageContextKind/,
  /pub\s+tool_outcome:\s*Option<(?:meridian_core|crate)::events::ToolOutcome>/,
  /pub\s+auto_review:\s*Option<[^>]*(?:meridian_core|crate)::events::AutoReviewVerdict/,
  /pub\s+(?:status|phase|usage|agent_kind):\s*(?:Option<)?(?:db::|meridian_core::)/,
]) {
  if (forbidden.test(messageIpcSource ?? '')) add(messageIpcFile, 'message IPC response 禁止直接嵌入 core/db 类型')
}
for (const alias of [
  'MessageListResponse = Vec<MessageInfoResponse>',
  'BranchPointListResponse = Vec<BranchPointInfoResponse>',
  'TurnListResponse = Vec<TurnInfoResponse>',
  'SubAgentRunListResponse = Vec<SubAgentRunInfoResponse>',
]) {
  if (!(messageIpcSource ?? '').includes(`pub type ${alias};`)) {
    add(messageIpcFile, `缺少实体列表别名 ${alias}`)
  }
}

const voiceCommandFile = 'src-tauri/src/commands/voice.rs'
const voiceCommandSource = readAt(voiceCommandFile)
requireRustFields(voiceCommandFile, 'VoiceModelStatusInfoResponse', {
  installed: /^bool$/,
  path: /^Option<String>$/,
  size_bytes: /^u64$/,
  downloading: /^bool$/,
})
for (const command of ['get_voice_model_status', 'import_voice_model']) {
  const responsePattern = new RegExp(
    `pub async fn ${command}\\([\\s\\S]{0,240}?\\)\\s*->\\s*Result<VoiceModelStatusInfoResponse,\\s*String>`,
  )
  if (!responsePattern.test(voiceCommandSource ?? '')) {
    add(voiceCommandFile, `${command} 必须显式映射为 VoiceModelStatusInfoResponse`)
  }
}
if (/Result<voice::model::ModelStatus,\s*String>/.test(voiceCommandSource ?? '')) {
  add(voiceCommandFile, 'voice core ModelStatus 禁止直接作为 IPC response')
}

const hooksCommandFile = 'src-tauri/src/commands/hooks.rs'
const hooksCommandSource = readAt(hooksCommandFile)
requireRustFields(hooksCommandFile, 'HookStatusInfoResponse', {
  enabled: /^bool$/,
  running: /^bool$/,
  host: /^String$/,
  port: /^u16$/,
  handshake_path: /^Option<String>$/,
})
if (
  /pub async fn get_hooks_status\([\s\S]{0,220}?->\s*Result<hooks::HookStatus,\s*String>/.test(hooksCommandSource ?? '')
) {
  add(hooksCommandFile, 'hooks core HookStatus 禁止直接作为 IPC response')
}

if (!/updateServer:\s*\(request:\s*McpServerUpdateRequest\)\s*=>/.test(namedWriteApiSource ?? '')) {
  add('src/api.ts', 'mcp.updateServer 必须只接收 McpServerUpdateRequest')
}

const secretCommandFile = 'src-tauri/src/commands/secret.rs'
const secretIpcFile = 'src-tauri/crates/core/src/ipc/secret.rs'
const secretCommandSource = readAt(secretCommandFile)
const secretIpcSource = readAt(secretIpcFile)
for (const name of ['SecretUpsertRequest', 'SecretReadRequest', 'SecretDeleteRequest']) {
  requireRustFields(secretIpcFile, name, { key: /^SecretKey$/ })
  requireTypescriptFields('src/types.ts', name, { key: /^SecretKey$/ })
}
requireRustFields(secretIpcFile, 'SecretUpsertRequest', { value: /^String$/ })
requireTypescriptFields('src/types.ts', 'SecretUpsertRequest', { value: /^string$/ })
if (
  !/pub enum SecretKey\s*\{[\s\S]*?RemoteToken/.test(secretIpcSource ?? '') ||
  /pub async fn (?:set|get|delete)_secret\([\s\S]{0,250}?\bkey:\s*String/.test(secretCommandSource ?? '')
) {
  add(secretCommandFile, 'secret IPC 必须使用闭合 SecretKey 与命名 Request，禁止开放 String key')
}
if (!/export type SecretKey\s*=\s*['"]REMOTE_TOKEN['"]/.test(typescriptContracts ?? '')) {
  add('src/types.ts', 'SecretKey 必须与 Rust 的闭合 secret key 集合一致')
}

const preferenceCommandFile = 'src-tauri/src/commands/preference.rs'
const preferenceCommandSource = readAt(preferenceCommandFile)
const preferenceIpcFile = 'src-tauri/crates/core/src/ipc/preference.rs'
const preferenceIpcSource = readAt(preferenceIpcFile)
requireRustFields(preferenceIpcFile, 'PreferenceReadRequest', {
  key: /^PreferenceKey$/,
})
requireRustFields(preferenceIpcFile, 'PreferenceModelSelectionRequest', {
  provider_id: /^String$/,
  model_id: /^String$/,
})
requireTypescriptFields('src/types.ts', 'PreferenceReadRequest', {
  key: /^K$/,
})
requireTypescriptFields('src/types.ts', 'PreferenceModelSelectionRequest', {
  provider_id: /^string$/,
  model_id: /^string$/,
})
requireTypescriptFields('src/types.ts', 'PreferenceModelSelectionInfoResponse', {
  provider_id: /^string$/,
  model_id: /^string$/,
})

for (const [name, values] of [
  ['ShellType', ['bash', 'powershell', 'cmd']],
  ['SandboxMode', ['auto', 'container', 'off']],
  ['SearchProvider', ['tavily', 'zhipu']],
  ['ServiceKey', ['tavily', 'zhipu_search', 'fish_audio']],
  ['VoiceFilterLevel', ['off', 'standard', 'aggressive']],
]) {
  const declaration = typescriptContracts?.match(new RegExp(`export type ${name}\\s*=\\s*([^\\r\\n]+)`))?.[1]
  const actual = [...(declaration ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]).sort()
  if (actual.join(',') !== [...values].sort().join(',')) {
    add('src/types.ts', `${name} 必须是闭合枚举 ${values.join(' | ')}`)
  }
}

for (const [interfaceName, expected] of [
  [
    'PreferenceInfoValueByKey',
    {
      shell: /^ShellType \| null$/,
      'sandbox.enabled': /^SandboxMode \| null$/,
      search_provider: /^SearchProvider \| null$/,
      'voice.filter_level': /^VoiceFilterLevel \| null$/,
      'voice.download_url': /^string \| null$/,
      'android.manage_storage_enabled': /^boolean \| null$/,
      'autoreview.enabled': /^boolean \| null$/,
      'autoreview.model': /^PreferenceModelSelectionInfoResponse \| null$/,
      'autoreview.escalate': /^boolean \| null$/,
      'autoreview.allow_rules': /^string \| null$/,
      'autoreview.deny_rules': /^string \| null$/,
      'autoreview.environment': /^string \| null$/,
      'approvals.ttl_minutes': /^number \| null$/,
      'sub_agent.explore.model': /^PreferenceModelSelectionInfoResponse \| null$/,
      'sub_agent.agent.model': /^PreferenceModelSelectionInfoResponse \| null$/,
    },
  ],
  [
    'PreferenceUpdateValueByKey',
    {
      shell: /^ShellType$/,
      'sandbox.enabled': /^SandboxMode$/,
      search_provider: /^SearchProvider$/,
      'voice.filter_level': /^VoiceFilterLevel$/,
      'voice.download_url': /^string \| null$/,
      'android.manage_storage_enabled': /^boolean$/,
      'autoreview.enabled': /^boolean$/,
      'autoreview.model': /^PreferenceModelSelectionRequest \| null$/,
      'autoreview.escalate': /^boolean$/,
      'autoreview.allow_rules': /^string$/,
      'autoreview.deny_rules': /^string$/,
      'autoreview.environment': /^string$/,
      'approvals.ttl_minutes': /^number$/,
      'sub_agent.explore.model': /^PreferenceModelSelectionRequest \| null$/,
      'sub_agent.agent.model': /^PreferenceModelSelectionRequest \| null$/,
    },
  ],
]) {
  requireTypescriptStringKeyedFields('src/types.ts', interfaceName, expected)
}

if (
  !/#\[serde\(tag\s*=\s*"key",\s*deny_unknown_fields\)\]\s*pub enum PreferenceUpdateRequest\b/.test(
    preferenceIpcSource ?? '',
  )
) {
  add(preferenceIpcFile, 'PreferenceUpdateRequest 必须是拒绝未知字段的 key/value tagged union')
}
for (const [variant, payload] of [
  ['VoiceDownloadUrl', 'String'],
  ['AutoReviewModel', 'PreferenceModelSelectionRequest'],
  ['SubAgentExploreModel', 'PreferenceModelSelectionRequest'],
  ['SubAgentAgentModel', 'PreferenceModelSelectionRequest'],
]) {
  if (
    !new RegExp(`${variant}\\s*\\{\\s*value:\\s*RequiredNullable<${payload}>\\s*,?\\s*\\}`).test(
      preferenceIpcSource ?? '',
    )
  ) {
    add(preferenceIpcFile, `PreferenceUpdateRequest.${variant} 必须要求显式 value，nullable 只能用 null 表达`)
  }
}
if (
  !/#\[serde\(tag\s*=\s*"key",\s*content\s*=\s*"value"\)\]\s*pub enum PreferenceInfoResponse\b/.test(
    preferenceIpcSource ?? '',
  )
) {
  add(preferenceIpcFile, 'PreferenceInfoResponse 必须保持 key 与强类型 value 关联')
}
if (/serde\([^\]]*\b(?:default|alias|untagged)\b/.test(preferenceIpcSource ?? '')) {
  add(preferenceIpcFile, 'preference DTO 禁止 default / alias / untagged 兼容分支')
}
if (
  /pub async fn (?:get|set)_preference\([\s\S]{0,260}?\b(?:key|value):\s*String/.test(preferenceCommandSource ?? '')
) {
  add(preferenceCommandFile, 'preference IPC 禁止公开 String/String K/V 参数')
}

requireRustFunctionArgument(preferenceCommandFile, 'set_preference', 'request', /^PreferenceUpdateRequest$/)
if (
  !/\bset_preference\s*\(\s*request\s*:\s*\$crate::commands::preference::PreferenceUpdateRequest,?\s*\)/.test(
    commandTableSource ?? '',
  )
) {
  add('src-tauri/src/command_table.rs', 'set_preference 必须且只能注册 PreferenceUpdateRequest')
}
if (
  !/set:\s*\(request:\s*PreferenceUpdateRequest\)\s*=>[\s\S]{0,100}?['"]set_preference['"]\s*,\s*\{\s*request\s*\}/.test(
    namedWriteApiSource ?? '',
  )
) {
  add('src/api.ts', 'preferences.set 必须只接收 PreferenceUpdateRequest 并发送 { request }')
}
if (
  !/get:\s*<K extends PreferenceKey>\(request:\s*PreferenceReadRequest<K>\)[\s\S]{0,120}?invoke<PreferenceInfoResponse<K>>\(['"]get_preference['"]\s*,\s*\{\s*request\s*\}/.test(
    namedWriteApiSource ?? '',
  )
) {
  add('src/api.ts', 'preferences.get 必须使用 PreferenceReadRequest 与对应的 typed PreferenceInfoResponse')
}
if (/(?:getPreference|setPreference|get|set):\s*\(key:\s*string|value:\s*string/.test(namedWriteApiSource ?? '')) {
  add('src/api.ts', 'preference API 禁止兼容旧 String/String 调用')
}

const shellCoreFile = 'src-tauri/crates/core/src/tools/mod.rs'
const shellCoreSource = readAt(shellCoreFile)
if (!/["']cmd["']\s*=>\s*Ok\(Self::Cmd\)/.test(shellCoreSource ?? '')) {
  add(shellCoreFile, 'ShellType 必须与设置契约统一支持 cmd')
}

const preferenceDispatchFile = 'src-tauri/src/remote/dispatch.rs'
const preferenceDispatchSource = readAt(preferenceDispatchFile)
const preferenceGuard = preferenceDispatchSource?.match(/fn guard_preference\b([\s\S]*?)\n\}/)?.[1]
if (
  preferenceGuard == null ||
  !/\.get\("request"\)/.test(preferenceGuard) ||
  !/PreferenceKey\s*=\s*serde_json::from_value/.test(preferenceGuard) ||
  /args\s*\.get\("key"\)/.test(preferenceGuard)
) {
  add(preferenceDispatchFile, 'remote preference guard 必须读取新 { request: { key } } 形状并解析闭合 PreferenceKey')
}

const acpCommandFile = 'src-tauri/src/commands/acp.rs'
const acpCommandSource = readAt(acpCommandFile)
requireRustFields(acpCommandFile, 'AcpSessionOpenRequest', {
  cwd: /^String$/,
  agent_id: /^RequiredNullable<String>$/,
})
requireRustFields(acpCommandFile, 'AcpPromptSendRequest', {
  conversation_id: /^String$/,
  message: /^String$/,
  turn_id: /^RequiredNullable<String>$/,
  context_refs: /^RequiredNullable<Vec<meridian_core::workspace::reference::WorkspaceReferenceRequest>>$/,
})
requireRustFields(acpCommandFile, 'AcpSessionAttachRequest', {
  conversation_id: /^String$/,
  session_id: /^String$/,
  cwd: /^String$/,
})
requireRustFields(acpCommandFile, 'AcpSessionListRequest', {
  agent_id: /^RequiredNullable<String>$/,
  cwd: /^RequiredNullable<String>$/,
})
requireRustFields(acpCommandFile, 'AcpImportSessionRequest', {
  agent_id: /^RequiredNullable<String>$/,
  session_id: /^String$/,
  cwd: /^String$/,
  title: /^RequiredNullable<String>$/,
  updated_at: /^RequiredNullable<String>$/,
})
requireRustFields(acpCommandFile, 'AcpSessionConfigReadRequest', {
  conversation_id: /^String$/,
})
requireRustFields(acpCommandFile, 'AcpSessionConfigUpdateRequest', {
  conversation_id: /^String$/,
  config_id: /^String$/,
  value: /^serde_json::Value$/,
})
requireRustFields(acpCommandFile, 'AcpConfigOptionInfoResponse', {
  description: /^Option<String>$/,
  category: /^Option<String>$/,
  kind: /^Option<String>$/,
  current_value: /^Option<serde_json::Value>$/,
  options: /^Vec<AcpConfigOptionValueInfoResponse>$/,
})
requireRustFields(acpCommandFile, 'AcpConfigOptionValueInfoResponse', {
  description: /^Option<String>$/,
})
requireTypescriptFields('src/types.ts', 'AcpSessionListRequest', {
  agent_id: /^string \| null$/,
  cwd: /^string \| null$/,
})
requireTypescriptFields('src/types.ts', 'AcpSessionOpenRequest', {
  cwd: /^string$/,
  agent_id: /^string \| null$/,
})
requireTypescriptFields('src/types.ts', 'AcpPromptSendRequest', {
  conversation_id: /^string$/,
  message: /^string$/,
  turn_id: /^string \| null$/,
  context_refs: /^WorkspaceReferenceRequest\[\] \| null$/,
})
requireTypescriptFields('src/types.ts', 'AcpSessionAttachRequest', {
  conversation_id: /^string$/,
  session_id: /^string$/,
  cwd: /^string$/,
})
requireTypescriptFields('src/types.ts', 'AcpImportSessionRequest', {
  session_id: /^string$/,
  cwd: /^string$/,
  title: /^string \| null$/,
  updated_at: /^string \| null$/,
})
requireTypescriptFields('src/types.ts', 'AcpSessionConfigReadRequest', {
  conversation_id: /^string$/,
})
requireTypescriptFields('src/types.ts', 'AcpSessionConfigUpdateRequest', {
  conversation_id: /^string$/,
  config_id: /^string$/,
  value: /^unknown$/,
})
requireTypescriptFields('src/types.ts', 'AcpConfigOptionInfoResponse', {
  description: /^string \| null$/,
  category: /^string \| null$/,
  type: /^string \| null$/,
  current_value: /^unknown$/,
  options: /^AcpConfigOptionValueInfoResponse\[\]$/,
})
requireTypescriptFields('src/types.ts', 'AcpConfigOptionValueInfoResponse', {
  description: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'AcpSessionListRequest', ['cwd'])
requireTypescriptRequiredFields('src/types.ts', 'AcpSessionOpenRequest', ['cwd'])
requireTypescriptRequiredFields('src/types.ts', 'AcpPromptSendRequest', [
  'conversation_id',
  'message',
  'turn_id',
  'context_refs',
])
requireTypescriptRequiredFields('src/types.ts', 'AcpSessionAttachRequest', ['conversation_id', 'session_id', 'cwd'])
requireTypescriptRequiredFields('src/types.ts', 'AcpImportSessionRequest', ['session_id', 'cwd', 'title', 'updated_at'])
requireTypescriptRequiredFields('src/types.ts', 'AcpSessionConfigReadRequest', ['conversation_id'])
requireTypescriptRequiredFields('src/types.ts', 'AcpSessionConfigUpdateRequest', [
  'conversation_id',
  'config_id',
  'value',
])
requireTypescriptRequiredFields('src/types.ts', 'AcpConfigOptionInfoResponse', [
  'description',
  'category',
  'type',
  'current_value',
  'options',
])
requireTypescriptRequiredFields('src/types.ts', 'AcpConfigOptionValueInfoResponse', ['description'])
if (
  /Result\s*<\s*Vec\s*<\s*acp::import::DiscoveredSession/.test(acpCommandSource ?? '') ||
  /session:\s*acp::import::ImportRequest/.test(acpCommandSource ?? '') ||
  /Result\s*<\s*acp::import::ImportedSession/.test(acpCommandSource ?? '') ||
  /Result\s*<\s*Vec\s*<\s*meridian_core::acp::protocol::SessionConfigOption/.test(acpCommandSource ?? '')
) {
  add(acpCommandFile, 'ACP discovery/import/config 必须逐字段映射为 shell Request/Response，禁止公开 core 类型')
}
if (
  /pub async fn (?:open_acp_session|send_acp_prompt|attach_acp_session)\([\s\S]{0,500}?\b(?:cwd|message|session_id):\s*String/.test(
    acpCommandSource ?? '',
  )
) {
  add(acpCommandFile, 'ACP open/send/attach 必须只接收严格命名 Request，禁止裸业务参数')
}
if (/struct AcpConfigOption(?:Value)?InfoResponse[\s\S]{0,450}?skip_serializing_if/.test(acpCommandSource ?? '')) {
  add(acpCommandFile, 'ACP config response 的 nullable key 必须显式序列化为 null，禁止省略')
}
const eventContractFile = 'src-tauri/crates/core/src/events.rs'
const eventContractSource = readAt(eventContractFile)
requireRustFields(eventContractFile, 'AcpConfigOptionEvent', {
  description: /^Option<String>$/,
  category: /^Option<String>$/,
  kind: /^Option<String>$/,
  current_value: /^Option<serde_json::Value>$/,
  options: /^Vec<AcpConfigOptionValueEvent>$/,
})
if (/AcpConfig\s*\{[\s\S]{0,180}?Vec<crate::acp::protocol::SessionConfigOption>/.test(eventContractSource ?? '')) {
  add(eventContractFile, 'ACP 外部协议类型禁止直接作为一方 chat-stream 事件 DTO')
}
const autoReviewEventContract = eventContractSource?.match(/pub struct AutoReviewVerdict\s*\{([\s\S]*?)\n\}/)?.[1]
const chatStreamEventContract = eventContractSource?.slice(
  eventContractSource.indexOf('pub enum ChatStreamEvent'),
  eventContractSource.indexOf('pub struct EventBus'),
)
for (const [source, label] of [
  [autoReviewEventContract, 'AutoReviewVerdict'],
  [chatStreamEventContract, 'ChatStreamEvent'],
]) {
  if (/serde\([^\]]*\b(?:default|skip_serializing_if)\b/.test(source ?? '')) {
    add(eventContractFile, `${label} nullable key 必须 required-null，禁止 default / skip_serializing_if`)
  }
}
const autoReviewAgentFile = 'src-tauri/crates/core/src/agent/auto_review/mod.rs'
const autoReviewAgentSource = readAt(autoReviewAgentFile)
if (/\bfn\s+payload\s*\(/.test(autoReviewAgentSource ?? '')) {
  add(autoReviewAgentFile, '自动审查持久化必须复用 typed AutoReviewVerdict，禁止维护第二套 JSON payload')
}
// The verdict map is written by the SeaORM op: typed in, decoded strictly
// (a stored map this build cannot read fails rather than being replaced), and
// never under an empty call id. `merge_by_call` does the decoding for every
// per-call map, so the rules pin both the op and the helper.
const messageOpsFile = 'src-tauri/crates/core/src/db/sea/ops/message.rs'
const messageOpsSource = readAt(messageOpsFile)
const recordAutoReview = messageOpsSource?.match(/pub async fn record_auto_review\s*\([\s\S]*?\n\}/)?.[0]
const mergeByCall = messageOpsSource?.match(/async fn merge_by_call<V>\s*\([\s\S]*?\n\}/)?.[0]
if (
  !/verdict:\s*&crate::events::AutoReviewVerdict/.test(recordAutoReview ?? '') ||
  !/merge_by_call\([^;]*message::Column::AutoReview,\s*verdict\.clone\(\)\)/.test(recordAutoReview ?? '')
) {
  add(
    messageOpsFile,
    'record_auto_review 写入参数必须是 typed AutoReviewVerdict，并经 merge_by_call 写入 auto_review 列',
  )
}
if (!/BTreeMap<String,\s*V>/.test(mergeByCall ?? '') || /serde_json::Value/.test(mergeByCall ?? '')) {
  add(messageOpsFile, 'merge_by_call 必须按 BTreeMap<String, V> 严格解码已有嵌套 verdict，禁止 Value passthrough')
}
if (!/call_id\.is_empty\(\)/.test(mergeByCall ?? '')) {
  add(messageOpsFile, 'merge_by_call 必须拒绝空 call_id')
}
const providerContractFile = 'src-tauri/crates/provider-sdk/src/chat.rs'
const providerContractSource = readAt(providerContractFile)
if (
  !/struct ServerToolCall[\s\S]{0,900}?deserialize_required_nullable[^\]]*\]\s*pub arguments:\s*Option<String>/.test(
    providerContractSource ?? '',
  )
) {
  add(providerContractFile, 'ServerToolCall.arguments 必须是 required-null，禁止把缺键当作 null')
}
const acpImportCoreFile = 'src-tauri/crates/core/src/acp/import.rs'
const acpImportCoreSource = readAt(acpImportCoreFile)
if (
  /derive\([^)]*Deserialize[^)]*\)[\s\S]{0,100}?pub struct ImportRequest\b/.test(acpImportCoreSource ?? '') ||
  /#\[serde\(default\)\][\s\S]{0,80}?pub (?:title|updated_at):/.test(acpImportCoreSource ?? '')
) {
  add(acpImportCoreFile, 'ACP core import 不能充当宽松 IPC DTO；nullable key 必须由 shell Request 要求显式传入')
}
if (/pub struct ImportSessionResponse\b/.test(acpImportCoreSource ?? '')) {
  add(acpImportCoreFile, 'ACP core domain result 禁止使用协议层 Response 后缀')
}
requireRustFields(acpImportCoreFile, 'ImportedSession', {
  conversation_id: /^String$/,
  truncated: /^bool$/,
  messages: /^usize$/,
})

requireRustFields('src-tauri/crates/core/src/ipc/conversation.rs', 'ConversationSearchHitInfoResponse', {
  role: /^TranscriptRole$/,
})
const conversationOpsFile = 'src-tauri/crates/core/src/db/sea/ops/conversation.rs'
const conversationOps = readAt(conversationOpsFile)
if (/derive\([^)]*Serialize[^)]*\)[\s\S]{0,100}?pub struct TranscriptHit\b/.test(conversationOps ?? '')) {
  add(conversationOpsFile, 'TranscriptHit 是内部查询结果，禁止直接序列化越过 command response 边界')
}

const workspaceReferenceFile = 'src-tauri/crates/core/src/workspace/reference.rs'
const workspaceReference = readAt(workspaceReferenceFile)
if (workspaceReference?.match(/pub struct\s+WorkspaceReferenceInput\b/)) {
  add(workspaceReferenceFile, '公开 IPC 输入必须命名为 WorkspaceReferenceRequest')
}
requireRustFields(workspaceReferenceFile, 'WorkspaceReferenceRequest', {
  path: /^String$/,
  line_start: /^Option<u32>$/,
  line_end: /^Option<u32>$/,
})
if (
  !/#\[serde\(deny_unknown_fields\)\]\s*pub struct WorkspaceReferenceRequest\b/.test(workspaceReference ?? '') ||
  !/deserialize_with\s*=\s*"crate::events::deserialize_required_nullable"\)\]\s*pub line_start: Option<u32>/.test(
    workspaceReference ?? '',
  ) ||
  !/deserialize_with\s*=\s*"crate::events::deserialize_required_nullable"\)\]\s*pub line_end: Option<u32>/.test(
    workspaceReference ?? '',
  )
) {
  add(
    workspaceReferenceFile,
    'WorkspaceReferenceRequest 必须使用 snake_case（无 camelCase 重命名）且要求显式 line_start/line_end nullable keys',
  )
}
if (
  /pub fn reconcile_references\(\s*supplied:\s*Option</.test(workspaceReference ?? '') ||
  /legacy\/raw caller|None\s*=>\s*Ok\(parsed\)/.test(workspaceReference ?? '')
) {
  add(workspaceReferenceFile, 'workspace reference 禁止 None/旧调用方回退到后端解析结果')
}
requireTypescriptFields('src/types.ts', 'WorkspaceReferenceRequest', {
  path: /^string$/,
  line_start: /^number \| null$/,
  line_end: /^number \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'WorkspaceReferenceRequest', ['line_start', 'line_end'])
const composerIntentFile = 'src/lib/composer-intent.ts'
const composerIntentSource = readAt(composerIntentFile)
if (
  !/line_start:\s*reference\.lineStart\s*\?\?\s*null/.test(composerIntentSource ?? '') ||
  !/line_end:\s*reference\.lineEnd\s*\?\?\s*null/.test(composerIntentSource ?? '')
) {
  add(composerIntentFile, 'workspace reference producer 必须显式发送 nullable line_start/line_end')
}
for (const [file, nullToEmpty] of [
  ['src-tauri/src/commands/chat.rs', /context_refs\.unwrap_or_default\(\)/],
  ['src-tauri/src/commands/queue.rs', /context_refs\.unwrap_or_default\(\)/],
  ['src-tauri/src/commands/acp.rs', /context_refs\.0\.unwrap_or_default\(\)/],
]) {
  const source = readAt(file)
  if (!nullToEmpty.test(source ?? '')) {
    add(file, '显式 contextRefs: null 必须表示空选择，禁止触发旧客户端解析回退')
  }
}

for (const file of ['src-tauri/crates/core/src/events.rs', ...filesUnder('src-tauri/crates/core/src/hooks', ['.rs'])]) {
  const source = readAt(file)
  if (source?.match(/serde\([^\]]*\balias\s*=/)) add(file, 'first-party protocol 禁止 serde alias')
}

const appEventFile = 'src/lib/app-event.ts'
const appEvents = readAt(appEventFile)
for (const required of [
  /'insets-changed':\s*WindowInsetsEvent/,
  /'remote-resync':\s*RemoteResyncEvent/,
  /'credits-updated':\s*CreditsUpdatedEvent/,
  /case 'insets-changed':[\s\S]{0,120}parseWindowInsetsEvent/,
  /case 'remote-resync':[\s\S]{0,120}parseRemoteResyncEvent/,
  /case 'credits-updated':[\s\S]{0,120}parseCreditsUpdatedEvent/,
  /default:\s*throw new Error\(`unknown app event channel:/,
]) {
  if (!required.test(appEvents ?? ''))
    add(appEventFile, '所有本地/远程 first-party event 都必须 exact parse，未知通道必须拒绝')
}
if (/default:[\s\S]{0,80}?return value/.test(appEvents ?? '')) {
  add(appEventFile, 'first-party event 禁止未知通道原样透传')
}

const platformFile = 'src-tauri/src/platform.rs'
const platformSource = readAt(platformFile)
if (/pub struct WindowInsets\b/.test(platformSource ?? '')) {
  add(platformFile, 'window insets 必须按 command response / event 分层命名')
}
if (!/pub enum PlatformInfoResponse\b/.test(platformSource ?? '') || /["']unknown["']/.test(platformSource ?? '')) {
  add(platformFile, 'get_platform 必须返回封闭 PlatformInfoResponse，禁止 unknown fallback')
}
requireRustFields(platformFile, 'SafRootInfoResponse', {
  uri: /^String$/,
  display_name: /^String$/,
  virtual_prefix: /^String$/,
})
if (!/pub type SafRootListResponse\s*=\s*Vec<SafRootInfoResponse>\s*;/.test(platformSource ?? '')) {
  add(platformFile, 'SAF 实体列表必须使用 SafRootListResponse = Vec<SafRootInfoResponse>')
}
if (/pub use\s+meridian_core::agent::file_access::SafRootEntry\s*;/.test(platformSource ?? '')) {
  add(platformFile, 'SAF persistence 类型 SafRootEntry 禁止从 shell 公开导出')
}
for (const command of ['select_saf_directory', 'list_saf_roots', 'delete_saf_root']) {
  const responsePattern = new RegExp(
    `pub async fn ${command}\\([\\s\\S]{0,300}?\\)\\s*->\\s*Result<SafRootListResponse,\\s*String>`,
  )
  if (!responsePattern.test(platformSource ?? '')) {
    add(platformFile, `${command} 必须返回 SafRootListResponse，禁止直接暴露 SafRootEntry`)
  }
}

const conversationIpcFile = 'src-tauri/crates/core/src/ipc/conversation.rs'
requireRustFields(conversationIpcFile, 'ContextInfoResponse', {
  circuit_breaker_state: /CompactCircuitBreakerState$/,
  agent_kind: /^Option<ConversationAgentKind>$/,
  breakdown: /^ContextTokenBreakdownResponse$/,
  last_turn_cache: /^Option<ContextCacheUsageResponse>$/,
})
const conversationIpcSource = readAt(conversationIpcFile)
if (/struct ContextInfoResponse[\s\S]{0,1200}?skip_serializing_if/.test(conversationIpcSource ?? '')) {
  add(conversationIpcFile, 'ContextInfoResponse.agent_kind 与 last_turn_cache 必须显式序列化为 null')
}
requireRustFields(conversationIpcFile, 'ConversationCreateRequest', {
  title: /^RequiredNullable<String>$/,
  project_id: /^RequiredNullable<String>$/,
})
requireRustFields(conversationIpcFile, 'ConversationCompactionRequest', {
  conversation_id: /^String$/,
  custom_instructions: /^RequiredNullable<String>$/,
})
requireRustFields(conversationIpcFile, 'ConversationListRequest', {
  archived: /^bool$/,
  project_id: /^RequiredNullable<String>$/,
})
requireRustFields(conversationIpcFile, 'ConversationUpdateRequest', {
  id: /^String$/,
  title: /^Option<String>$/,
  is_pinned: /^Option<bool>$/,
  is_archived: /^Option<bool>$/,
  mode: /^Option<Option<(?:\w+::)*ChatMode>>$/,
  assistant_id: /^Option<Option<String>>$/,
  thinking_level: /^Option<Option<(?:\w+::)*StoredThinkingLevel>>$/,
  fast_mode: /^Option<bool>$/,
  accept_edits: /^Option<bool>$/,
  project_id: /^Option<Option<String>>$/,
})
requireRustFields(conversationIpcFile, 'ConversationSearchRequest', {
  query: /^String$/,
  limit: /^RequiredNullable<u32>$/,
})
requireTypescriptFields('src/types.ts', 'ConversationCreateRequest', {
  title: /^string \| null$/,
  project_id: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ConversationCreateRequest', ['title', 'project_id'])
requireTypescriptFields('src/types.ts', 'ConversationCompactionRequest', {
  conversation_id: /^string$/,
  custom_instructions: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ConversationCompactionRequest', ['custom_instructions'])
requireTypescriptFields('src/types.ts', 'ConversationListRequest', {
  archived: /^boolean$/,
  project_id: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ConversationListRequest', ['archived', 'project_id'])
requireTypescriptFields('src/types.ts', 'ConversationUpdateRequest', {
  id: /^string$/,
  title: /^string$/,
  is_pinned: /^boolean$/,
  is_archived: /^boolean$/,
  mode: /^ChatMode \| null$/,
  assistant_id: /^string \| null$/,
  thinking_level: /^StoredThinkingLevel \| null$/,
  fast_mode: /^boolean$/,
  accept_edits: /^boolean$/,
  project_id: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ConversationUpdateRequest', ['id'])
requireTypescriptOptionalFields('src/types.ts', 'ConversationUpdateRequest', [
  'title',
  'is_pinned',
  'is_archived',
  'mode',
  'assistant_id',
  'thinking_level',
  'fast_mode',
  'accept_edits',
  'project_id',
])
requireTypescriptFields('src/types.ts', 'ConversationSearchRequest', {
  query: /^string$/,
  limit: /^number \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ConversationSearchRequest', ['limit'])
const chatCommandSource = readAt('src-tauri/src/commands/chat.rs')
const chatIpcFile = 'src-tauri/crates/core/src/ipc/chat.rs'
requireRustFields(chatIpcFile, 'ChatStartRequest', {
  conversation_id: /^String$/,
  message: /^RequiredNullable<String>$/,
  turn_id: /^RequiredNullable<String>$/,
  replaces: /^RequiredNullable<String>$/,
  model_override: /^RequiredNullable<String>$/,
  provider_override: /^RequiredNullable<String>$/,
  thinking_level: /^RequiredNullable<(?:\w+::)*StoredThinkingLevel>$/,
  assistant_id: /^RequiredNullable<String>$/,
  fast: /^RequiredNullable<bool>$/,
  mode: /^RequiredNullable<(?:\w+::)*ChatMode>$/,
  voice: /^RequiredNullable<bool>$/,
  context_refs: /^RequiredNullable<Vec<(?:\w+::)*WorkspaceReferenceRequest>>$/,
})
requireRustFields(chatIpcFile, 'ChatStopRequest', {
  conversation_id: /^String$/,
  turn_id: /^RequiredNullable<String>$/,
})
requireTypescriptFields('src/types.ts', 'ChatStartRequest', {
  conversation_id: /^string$/,
  message: /^string \| null$/,
  turn_id: /^string \| null$/,
  replaces: /^string \| null$/,
  model_override: /^string \| null$/,
  provider_override: /^string \| null$/,
  thinking_level: /^StoredThinkingLevel \| null$/,
  assistant_id: /^string \| null$/,
  fast: /^boolean \| null$/,
  mode: /^ChatMode \| null$/,
  voice: /^boolean \| null$/,
  context_refs: /^WorkspaceReferenceRequest\[\] \| null$/,
})
requireTypescriptFields('src/types.ts', 'ChatStopRequest', {
  conversation_id: /^string$/,
  turn_id: /^string \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ChatStartRequest', [
  'conversation_id',
  'message',
  'turn_id',
  'replaces',
  'model_override',
  'provider_override',
  'thinking_level',
  'assistant_id',
  'fast',
  'mode',
  'voice',
  'context_refs',
])
requireTypescriptRequiredFields('src/types.ts', 'ChatStopRequest', ['conversation_id', 'turn_id'])
if (/pub async fn start_chat\([^)]*\b(?:conversation_id|message|thinking_level|mode):/.test(chatCommandSource ?? '')) {
  add('src-tauri/src/commands/chat.rs', 'start_chat 必须只接收严格 ChatStartRequest，禁止散装参数')
}

for (const file of ['src-tauri/src/commands/user_command.rs', 'src-tauri/src/commands/user_command_android.rs']) {
  requireRustFields(file, 'UserCommandRunRequest', {
    conversation_id: /^String$/,
    turn_id: /^String$/,
    command: /^String$/,
    retry_without_sandbox: /^RequiredNullable<bool>$/,
  })
  requireRustFields(file, 'UserCommandResultReadRequest', {
    conversation_id: /^String$/,
    message_id: /^String$/,
  })
  requireRustFields(file, 'UserCommandActiveReadRequest', {
    conversation_id: /^String$/,
  })
  const source = readAt(file)
  for (const [command, request] of [
    ['invoke_user_command', 'UserCommandRunRequest'],
    ['get_user_command_result', 'UserCommandResultReadRequest'],
    ['get_active_user_command', 'UserCommandActiveReadRequest'],
  ]) {
    const pattern = new RegExp(`pub async fn ${command}\\([^)]*\\b_?request:\\s*${request}`)
    if (!pattern.test(source ?? '')) add(file, `${command} 必须只接收 ${request}`)
  }
}
requireTypescriptFields('src/types.ts', 'UserCommandRunRequest', {
  conversation_id: /^string$/,
  turn_id: /^string$/,
  command: /^string$/,
  retry_without_sandbox: /^boolean \| null$/,
})
requireTypescriptFields('src/types.ts', 'UserCommandResultReadRequest', {
  conversation_id: /^string$/,
  message_id: /^string$/,
})
requireTypescriptRequiredFields('src/types.ts', 'UserCommandRunRequest', [
  'conversation_id',
  'turn_id',
  'command',
  'retry_without_sandbox',
])
requireTypescriptRequiredFields('src/types.ts', 'UserCommandResultReadRequest', ['conversation_id', 'message_id'])
requireTypescriptFields('src/types.ts', 'ContextInfoResponse', {
  circuit_breaker_state: /^CompactCircuitBreakerState$/,
  agent_kind: /^ConversationAgentKind \| null$/,
  breakdown: /^ContextTokenBreakdownResponse$/,
  last_turn_cache: /^ContextCacheUsageResponse \| null$/,
})
requireTypescriptRequiredFields('src/types.ts', 'ContextInfoResponse', ['agent_kind', 'breakdown', 'last_turn_cache'])
const compactSource = readAt('src-tauri/crates/core/src/agent/compact.rs')
if (
  !/pub enum CompactCircuitBreakerState\b/.test(compactSource ?? '') ||
  /=>\s*["']unknown["']/.test(compactSource ?? '')
) {
  add('src-tauri/crates/core/src/agent/compact.rs', '熔断状态必须是封闭枚举，禁止 unknown fallback')
}

const loggingReaderFile = 'src-tauri/crates/core/src/logging/reader.rs'
const loggingReaderSource = readAt(loggingReaderFile)
requireRustFields(loggingReaderFile, 'LogEntry', {
  level: /^LogRecordLevel$/,
})
requireRustFields(loggingReaderFile, 'LogQuery', {
  min_level: /^Option<LogLevel>$/,
})
requireRustFields('src-tauri/src/commands/logs.rs', 'LogQueryRequest', {
  min_level: /^Option<logging::LogLevel>$/,
})
requireRustFields('src-tauri/src/commands/logs.rs', 'LogSettingsResponse', {
  level: /^logging::LogLevel$/,
  levels: /^Vec<logging::LogLevel>$/,
})
requireRustFields('src-tauri/src/commands/logs.rs', 'LogLevelUpdateRequest', {
  level: /^logging::LogLevel$/,
})
requireRustFields('src-tauri/src/commands/logs.rs', 'LogEntryInfoResponse', {
  level: /^LogRecordLevel$/,
  cursor: /^LogCursorInfoResponse$/,
})
requireRustFields('src-tauri/src/commands/logs.rs', 'LogPageResponse', {
  entries: /^Vec<LogEntryInfoResponse>$/,
  next_cursor: /^Option<LogCursorInfoResponse>$/,
})
requireTypescriptFields('src/types.ts', 'LogEntryInfoResponse', {
  level: /^LogRecordLevel$/,
  cursor: /^LogCursorInfoResponse$/,
})
requireTypescriptFields('src/types.ts', 'LogQueryRequest', {
  min_level: /^LogLevel \| null$/,
  cursor: /^LogCursorRequest \| null$/,
})
requireTypescriptFields('src/types.ts', 'LogPageResponse', {
  entries: /^LogEntryInfoResponse\[\]$/,
  next_cursor: /^LogCursorInfoResponse \| null$/,
})
requireTypescriptFields('src/types.ts', 'LogSettingsResponse', {
  level: /^LogLevel$/,
  levels: /^LogLevel\[\]$/,
})
if (
  !/deny_unknown_fields[\s\S]{0,120}?struct StoredLogRecord\b/.test(loggingReaderSource ?? '') ||
  !/pub fn query\([^)]*\) -> Result<LogPage, String>/.test(loggingReaderSource ?? '') ||
  /\braw:\s*Option<String>/.test(loggingReaderSource ?? '') ||
  /["']UNKNOWN["']|["']TRACE["']/.test(loggingReaderSource ?? '')
) {
  add(loggingReaderFile, '日志记录必须 exact parse、未知 schema/level 必须失败，禁止 raw/UNKNOWN/TRACE fallback')
}
requireRustFunctionArgument('src-tauri/src/commands/logs.rs', 'read_logs', 'request', /^LogQueryRequest$/)
const loggingCommandSource = readAt('src-tauri/src/commands/logs.rs')
if (/Result<reader::LogPage,\s*String>/.test(loggingCommandSource ?? '')) {
  add('src-tauri/src/commands/logs.rs', 'logging core LogPage 禁止直接作为 IPC response')
}

requireRustFields('src-tauri/src/commands/journal.rs', 'JournalBlameSpanInfoResponse', {
  kind: /^JournalBlameKind$/,
})
requireRustFields('src-tauri/src/commands/journal.rs', 'JournalBlameResponse', {
  spans: /^Vec<JournalBlameSpanInfoResponse>$/,
})
requireTypescriptFields('src/types.ts', 'JournalBlameSpanInfoResponse', {
  kind: /^JournalBlameKind$/,
})
requireTypescriptFields('src/types.ts', 'JournalBlameResponse', {
  spans: /^JournalBlameSpanInfoResponse\[\]$/,
})
const journalCommandSource = readAt('src-tauri/src/commands/journal.rs')
if (/Result<BlameResult,\s*String>/.test(journalCommandSource ?? '')) {
  add('src-tauri/src/commands/journal.rs', 'journal core BlameResult 禁止直接作为 IPC response')
}

const workspaceReferenceSource = readAt(workspaceReferenceFile)
requireRustFields(workspaceReferenceFile, 'WorkspaceReferencePreview', {
  kind: /^WorkspaceReferenceKind$/,
})
requireRustFields(workspaceReferenceFile, 'WorkspaceReferenceProbe', {
  kind: /^WorkspaceReferenceKind$/,
})
// The persisted vocabulary, not the workspace one: conversation excerpts
// freeze through the same carrier as `@` references without ever being a
// workspace reference. Still a closed enum — that is what the rule holds.
requireRustFields(workspaceReferenceFile, 'PreparedContextItem', {
  kind: /^MessageContextKind$/,
})
requireTypescriptFields('src/types.ts', 'WorkspaceReferencePreviewResponse', {
  kind: /^WorkspaceReferenceKind$/,
})
requireTypescriptFields('src/types.ts', 'WorkspaceReferenceProbeResponse', {
  kind: /^WorkspaceReferenceKind$/,
})
if (
  !/pub enum WorkspaceReferenceKind\b/.test(workspaceReferenceSource ?? '') ||
  !/pub enum MessageContextKind\b/.test(workspaceReferenceSource ?? '') ||
  /pub fn render_context_item\(\s*kind:\s*&str/.test(workspaceReferenceSource ?? '') ||
  /_\s*=>\s*["']project file["']/.test(workspaceReferenceSource ?? '')
) {
  add(workspaceReferenceFile, 'workspace/message context kind 必须是封闭枚举，render 禁止默认解释为 project_file')
}

const workspaceCommandFile = 'src-tauri/src/commands/workspace.rs'
for (const [command, request] of [
  ['get_workspace_root', 'WorkspaceRootRequest'],
  ['list_workspace_entries', 'WorkspaceTreeRequest'],
  ['read_workspace_file', 'WorkspaceFileReadRequest'],
  ['search_workspace_refs', 'WorkspaceReferenceSuggestRequest'],
  ['resolve_workspace_ref', 'WorkspaceReferenceResolveRequest'],
  ['test_workspace_ref', 'WorkspaceReferenceProbeRequest'],
  ['get_workspace_git_status', 'WorkspaceGitStatusRequest'],
  ['get_workspace_git_diff', 'WorkspaceGitDiffRequest'],
  ['open_workspace_editor', 'WorkspaceEditorOpenRequest'],
]) {
  requireRustFunctionArgument(workspaceCommandFile, command, 'request', new RegExp(`^${request}$`))
}
for (const [request, fields] of [
  ['WorkspaceTreeRequest', ['dir']],
  ['WorkspaceReferenceSuggestRequest', ['conversation_id', 'project_id', 'limit']],
  ['WorkspaceReferenceResolveRequest', ['conversation_id', 'project_id', 'line_start', 'line_end']],
  ['WorkspaceReferenceProbeRequest', ['conversation_id', 'project_id']],
  ['WorkspaceGitDiffRequest', ['rel_path']],
  ['WorkspaceEditorOpenRequest', ['line']],
]) {
  requireTypescriptRequiredFields('src/types.ts', request, fields)
}
for (const [response, expected] of [
  ['WorkspaceTreeEntryInfoResponse', { name: /^String$/, rel_path: /^String$/, is_dir: /^bool$/ }],
  [
    'WorkspaceFileContentResponse',
    {
      content: /^String$/,
      truncated: /^bool$/,
      total_lines: /^u64$/,
      size_bytes: /^u64$/,
      binary: /^bool$/,
    },
  ],
  ['WorkspaceReferenceSuggestionInfoResponse', { path: /^String$/, name: /^String$/, is_dir: /^bool$/ }],
  ['WorkspaceReferencePreviewResponse', { kind: /^workspace::reference::WorkspaceReferenceKind$/ }],
  ['WorkspaceReferenceProbeResponse', { kind: /^workspace::reference::WorkspaceReferenceKind$/ }],
  ['WorkspaceGitStatusEntryInfoResponse', { status: /^workspace::git::GitFileStatus$/ }],
  ['WorkspaceGitDiffResponse', { diff_text: /^String$/, truncated: /^bool$/ }],
]) {
  requireRustFields(workspaceCommandFile, response, expected)
}
const workspaceCommandSource = readAt(workspaceCommandFile)
if (
  /pub async fn (?:list_workspace_entries|read_workspace_file|search_workspace_refs|resolve_workspace_ref|test_workspace_ref|get_workspace_git_status|get_workspace_git_diff)\([\s\S]{0,260}?->\s*Result<\s*(?:Vec\s*<\s*)?workspace::/.test(
    workspaceCommandSource ?? '',
  ) ||
  /pub async fn get_workspace_root\([\s\S]{0,220}?->\s*Result<\s*WorkspaceRoot\s*,/.test(workspaceCommandSource ?? '')
) {
  add(workspaceCommandFile, 'workspace 命令必须逐字段映射 shell Response，禁止直接公开 core 类型')
}
if (/serde\([^\]]*\b(?:default|alias|untagged)\b/.test(workspaceCommandSource ?? '')) {
  add(workspaceCommandFile, 'workspace DTO 禁止 default / alias / untagged 前向兼容分支')
}

const hooksCoreFile = 'src-tauri/crates/core/src/hooks/mod.rs'
const hooksCore = readAt(hooksCoreFile)
if (/pub struct HookStatusResponse\b/.test(hooksCore ?? '')) {
  add(hooksCoreFile, 'core 域类型 HookStatusResponse 禁止使用协议层 Response 后缀')
}

const coreIpcFiles = filesUnder('src-tauri/crates/core/src/ipc', ['.rs'])
const strictObjectFiles = [
  ...commandFiles,
  ...coreIpcFiles,
  ...filesUnder('src-tauri/src/remote', ['.rs']),
  ...filesUnder('src-tauri/crates/core/src/hooks', ['.rs']),
  'src-tauri/crates/core/src/events.rs',
  'src-tauri/crates/provider-sdk/src/chat_state.rs',
  'src-tauri/crates/providers/src/capabilities.rs',
  'src-tauri/crates/providers/src/catalog.rs',
  'src-tauri/crates/core/src/agent/pricing.rs',
]
for (const file of new Set(strictObjectFiles)) {
  const source = readAt(file)
  if (source == null) continue
  if (/serde\([^\]]*\b(?:alias|other|flatten)\b/.test(source)) {
    add(file, 'first-party contract 禁止 serde alias / other / flatten 兼容模式')
  }
  for (const declaration of rustStructDeclarations(source)) {
    if (/\bDeserialize\b/.test(declaration.attributes) && !/deny_unknown_fields/.test(declaration.attributes)) {
      add(file, `first-party object ${declaration.name} 必须拒绝未知字段`)
    }
  }
}

const providerCatalogContractFile = 'src-tauri/crates/providers/src/catalog.rs'
const providerCatalogContract = readAt(providerCatalogContractFile)
if (/serde\([^\]]*\bdefault\b/.test(providerCatalogContract ?? '')) {
  add(providerCatalogContractFile, '首方 provider catalog 禁止用 serde default 补造缺失字段')
}
for (const field of ['official', 'api_key', 'docs', 'models']) {
  const pattern = new RegExp(
    `deserialize_with\\s*=\\s*"(?:crate::events|meridian_provider_sdk::wire)::deserialize_required_nullable"\\)\\]\\s*pub ${field}: Option<String>`,
  )
  if (!pattern.test(providerCatalogContract ?? '')) {
    add(providerCatalogContractFile, `Websites.${field} 必须是显式 required nullable key`)
  }
}

// Malformed first-party JSON must remain an error. This deliberately does not
// flag an optional `.ok()` probe by itself (for example, checking ownership of
// a stale hook handshake before deleting it); it flags only a decode chain that
// subsequently manufactures an empty/default contract value.
for (const file of [
  ...filesUnder('src-tauri/crates/core/src', ['.rs']),
  ...filesUnder('src-tauri/crates/provider-sdk/src', ['.rs']),
  ...filesUnder('src-tauri/crates/providers/src', ['.rs']),
  ...filesUnder('src-tauri/src', ['.rs']),
]) {
  const source = readAt(file)
  if (source == null) continue
  for (const finding of forbiddenJsonFallbacks(source)) {
    add(file, `第 ${finding.line} 行禁止把 malformed JSON 降级为空/default 值`)
  }
}

// Once decoded from the model-config storage column, server tool names remain
// a closed enum through capability resolution, turn configuration and IPC.
// The sole exception is the SQLite Row/Insert representation, which stores the
// JSON array as text and is already barred from crossing the command boundary.
for (const file of [...filesUnder('src-tauri/crates/core/src', ['.rs']), ...filesUnder('src-tauri/src', ['.rs'])]) {
  const source = readAt(file)
  if (source == null) continue
  const productionSource = source.split(/\r?\n#\[cfg\(test\)\]/, 1)[0]
  for (const declaration of rustStructDeclarations(productionSource)) {
    const type = rustStructFields(productionSource, declaration.name)?.get('server_tools')
    if (type == null || /\bServerToolKind\b/.test(type)) continue
    // The storage representations: the SeaORM entity, the resolved view the
    // turn loop reads, and the flat shape tests seed through. All three hold
    // the JSON array as text and none of them crosses the command boundary
    // (the entity rules below keep a Model out of every command).
    const storageFiles = [
      'src-tauri/crates/core/src/db/entity/model_config.rs',
      'src-tauri/crates/core/src/agent/model_config.rs',
      'src-tauri/crates/core/src/db/sea/ops/model_config.rs',
    ]
    if (storageFiles.includes(file) && /\b(?:str|String)\b/.test(type)) continue
    add(file, `${declaration.name}.server_tools 必须使用 ServerToolKind，当前为 ${type}`)
  }
}

// 现行 schema 的唯一出处是 schema.snapshot.sql：SeaORM 基线建出来的库，由 core 的例子
// 生成、core 的测试钉住。65 个 Diesel 迁移是冻结的历史，只给旧库的桥接重放——曾经在
// 这里读迁移 49 的那条规则守的只是历史文本，基线改了它也不会红。
const schemaSnapshotFile = 'src-tauri/crates/core/schema.snapshot.sql'
const schemaSnapshot = readAt(schemaSnapshotFile)
for (const table of ['model_configs', 'audit_messages']) {
  const tableBody = schemaSnapshot == null ? null : sqlCreateTableBody(schemaSnapshot, table)
  if (tableBody == null) {
    add(schemaSnapshotFile, `快照里没有 CREATE TABLE "${table}"`)
    continue
  }
  for (const column of ['input_price', 'output_price', 'cache_read_price', 'cache_write_price', 'server_tool_price']) {
    if (!hasCanonicalDecimalCheck(tableBody, column)) {
      add(
        schemaSnapshotFile,
        `${table}.${column} 必须在 canonical decimal CHECK 中显式拒绝非 TEXT SQLite storage class`,
      )
    }
  }
}

// `messages.auto_review` 的形状没有表级 CHECK 可守：迁移 50 那张 `valid_auto_review_shape`
// 是 TEMP 守卫表，一次性数据改写的一部分，不在现行 schema 里（快照里 messages 没有 CHECK）。
// 对历史改写文本的断言已删——它是冻结的历史。现行的形状约束在 Rust 侧，上面
// record_auto_review / merge_by_call 那几条规则守着；这里只钉住列本身：可空的 TEXT。
const messagesBody = schemaSnapshot == null ? null : sqlCreateTableBody(schemaSnapshot, 'messages')
if (messagesBody == null) add(schemaSnapshotFile, '快照里没有 CREATE TABLE "messages"')
else if (!/"auto_review" text(?:,|\s*\))/.test(messagesBody)) {
  add(schemaSnapshotFile, 'messages.auto_review 必须是可空 TEXT 列：typed AutoReviewVerdict 的 JSON 存在这里')
}
const schemaDataFile = 'src/dev/schema-data.ts'
const schemaDataSource = readAt(schemaDataFile)
if (!/迁移 50 删除了旧形状里重复的 usage 并补齐缺键/.test(schemaDataSource ?? '')) {
  add(schemaDataFile, 'schema-data 必须记录 auto_review migration 50 的唯一 required-null 形状')
}

for (const file of [...filesUnder('src-tauri/crates/core/src', ['.rs']), ...filesUnder('src-tauri/src', ['.rs'])]) {
  const source = readAt(file)
  if (source == null) continue
  for (const match of source.matchAll(/^\s*pub(?:\([^)]*\))?\s+(\w+):\s*([^,\r\n]+)/gm)) {
    const [name, type] = [match[1], match[2].trim()]
    if (!isMoneyLeafField(name)) continue
    const structuredCost = name === 'cost' && /\b(?:Cost|RequestCost|ReviewCost)\b/.test(type)
    if (!/\bDecimal\b/.test(type) && !structuredCost) {
      add(file, `公开金额字段 ${name} 必须使用 Decimal，当前为 ${type}`)
    }
  }
  for (const match of source.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+):\s*([^,\r\n]+)/gm)) {
    if (isMoneyLeafField(match[1]) && /\b(?:f32|f64)\b/.test(match[2])) {
      add(file, `金额字段 ${match[1]} 禁止二进制浮点，当前为 ${match[2].trim()}`)
    }
  }
  if (/#\[cfg\(any\(\)\)\]\s*\r?\n\s*mod\s+obsolete/.test(source)) {
    add(file, '禁止用 cfg(any()) 隐藏旧契约测试；迁移或删除测试')
  }
}

const decimalFile = 'src-tauri/crates/decimal/src/lib.rs'
const decimalSource = readAt(decimalFile)
if (decimalSource == null) add(decimalFile, '缺少统一 Decimal 边界类型')
for (const [pattern, message] of [
  [/pub const DECIMAL_PRECISION: usize = 38;/, 'Decimal 必须固定 NUMERIC(38,18) precision'],
  [/pub const DECIMAL_SCALE: usize = 18;/, 'Decimal 必须固定 NUMERIC(38,18) scale'],
  [/serializer\.serialize_str\(&self\.canonical\(\)\)/, 'Decimal JSON 必须序列化为 canonical string'],
  [/deserializer\.deserialize_str\(DecimalVisitor\)/, 'Decimal JSON 必须拒绝 number，只接受 string'],
  [
    /impl From<Decimal> for sea_orm::Value \{[\s\S]{0,120}?sea_orm::Value::String\(Some\(value\.canonical\(\)\)\)/,
    'Decimal SQLite 写入必须是 canonical Text',
  ],
  [
    /impl sea_orm::TryGetable for Decimal \{[\s\S]{0,200}?String::try_get_by\([\s\S]{0,80}?Decimal::from_canonical_str/,
    'Decimal SQLite 读取必须经 String 严格解析 canonical Text',
  ],
]) {
  if (decimalSource != null && !pattern.test(decimalSource)) add(decimalFile, message)
}

// ── SeaORM 一侧 ────────────────────────────────────────────────────────────────
//
// Diesel 与 SeaORM 共存期间，实体是新的持久化形状，和 Row / Insert / Changeset 一样不许
// 离开持久化层。规则都是语法层面的，和上面的 Diesel 规则一个脾气：
//   · 实体只在 db/entity/ 下声明（或测试代码里）；Model / ActiveModel 不派生 Serialize；
//     DerivePartialModel 的结构体叫 *Projection；列类型 Decimal / SqlBool / EpochMs。
//   · 别处不给实体起别名、不裸导入它的 Model / ActiveModel / Entity / Column，命令返回值
//     不提它——实体从 sea/ops 的函数签名出去，到命令边界已经是 InfoResponse。
//   · 原生 SQL 只经 db/sql.rs 和桥接/基线那几个文件（docs/backend-neutrality.md）。
//   · 没有 FromJsonQueryResult（JSON 列在边界上显式解码，不靠 serde 的宽松默认），没有
//     BigDecimal（Decimal 的内部表示只在 decimal.rs），没有 sea-orm 的 with-bigdecimal
//     （SQLite 上它的读取经过 f64）。
// 看不见的绕法：`use entity::conversation; conversation::Entity::find()` 在 sea/ops 之外
// 直接查——那是模块限定的用法，这里不拦；dieselOpsCalls 之外没有计数守它，靠审查。
const ENTITY_DIR = 'src-tauri/crates/core/src/db/entity/'
const RUST_CRATE_DIRS = [
  'src-tauri/crates/core/src',
  'src-tauri/crates/decimal/src',
  'src-tauri/crates/provider-sdk/src',
  'src-tauri/crates/providers/src',
  'src-tauri/src',
  'src-tauri/crates/meridiand/src',
]
const STATEMENT_ALLOWED = new Set([
  'src-tauri/crates/core/src/db/sql.rs',
  'src-tauri/crates/core/src/db/sea/mod.rs',
  'src-tauri/crates/core/src/db/sea/bridge.rs',
  'src-tauri/crates/core/src/db/sea/legacy.rs',
  'src-tauri/crates/core/src/db/sea/introspect.rs',
  'src-tauri/crates/core/src/db/sea/baseline_gen.rs',
])
const STATEMENT_ALLOWED_DIR = 'src-tauri/crates/core/src/db/sea/migration/'
const RAW_SQL = /\bStatement::from_string\b|\bStatement::from_sql_and_values\b|\.execute_unprepared\(/g

const rustFiles = RUST_CRATE_DIRS.flatMap((dir) =>
  STAGED || existsSync(join(ROOT, dir)) ? filesUnder(dir, ['.rs']) : [],
)
const rustSources = new Map(rustFiles.map((file) => [file, readAt(file)]))
const testOnlyFiles = rustTestOnlyFiles(rustFiles, (file) => rustSources.get(file))
for (const [file, source] of rustSources) {
  if (source == null || testOnlyFiles.has(file)) continue
  const text = rustProductionText(source)
  const inEntityDir = file.startsWith(ENTITY_DIR)

  if (/\bDeriveEntityModel\b/.test(text) && !inEntityDir) {
    add(file, `DeriveEntityModel 只能出现在 ${ENTITY_DIR} 下（或测试代码里）`)
  }
  if (inEntityDir) for (const problem of seaEntityProblems(source)) add(file, problem)

  for (const { name, target, line } of entityTypeAliases(text)) {
    add(
      file,
      `第 ${line} 行禁止给实体起别名 type ${name} = ${target}：实体类型不离开 db/entity，经 sea/ops 的函数签名暴露`,
    )
  }
  if (!inEntityDir) {
    for (const { path } of bareEntityImports(text)) {
      add(file, `禁止裸导入实体项 ${path}：导入实体模块，写 module::${path.split('::').pop()}`)
    }
  }
  if (/\bFromJsonQueryResult\b/.test(text)) {
    add(file, '禁止 FromJsonQueryResult：JSON 列在边界上显式解码，解码失败是错误而不是默认值')
  }
  if (file !== decimalFile && /\bBigDecimal\b/.test(text)) {
    add(file, `BigDecimal 只在 ${decimalFile} 里出现：别处用 Decimal`)
  }
  if (!STATEMENT_ALLOWED.has(file) && !file.startsWith(STATEMENT_ALLOWED_DIR)) {
    for (const match of text.matchAll(RAW_SQL)) {
      const line = text.slice(0, match.index).split('\n').length
      add(file, `第 ${line} 行禁止 ${match[0].replace(/\($/, '')}：原生 SQL 只经 db/sql.rs 与桥接 / 基线文件`)
    }
  }
}

// ── Server 扩展列的兼容契约（S0d）─────────────────────────────────────────────
//
// server 在每张 core 表上追加自己的列，靠 `x_` 前缀与 core 区分（meridian-server 计划
// 的 DTO 分层：core entity = Base，server 表 = Base + x_ 扩展列）。这三条让 core 侧
// 保持不知道它们存在，代价是任何一条被绕过时行为是静默的：
//   2. core 的实体与迁移（mNNN_* 与 PostgreSQL 渲染 pg_text.rs）不得定义 `x_` 列——
//      扩展列只属于 server 的迁移。pg_text 也在内，是因为结构等价会刻意忽略 `x_` 列：
//      只靠读回比较，加进渲染的 x_ 列两边都看不见。
//   4. PostgreSQL 渲染只许建新表或 ALTER，不许 DROP TABLE / RENAME TO / 重建拷贝：
//      u_* schema 里那等于删数据，不是改形状（SQLite 的 m0002 重建在 PG 上没有对应物）。
//   6. db/sql.rs 不许 SELECT *，业务代码不许按位置读列——server 加列之后，`*` 多出的
//      列和索引位次都会让读取静默错位。
{
  const X_COLUMN = /\bx_[a-z0-9_]+\b/g
  for (const [file, source] of rustSources) {
    if (source == null || testOnlyFiles.has(file)) continue
    const entityFile = file.startsWith(ENTITY_DIR)
    const schemaMigration = /^src-tauri\/crates\/core\/src\/db\/sea\/migration\/(?:m[0-9]+_[^/]+|pg_text)\.rs$/.test(
      file,
    )
    if (!entityFile && !schemaMigration) continue
    // 实体列是 Rust 标识符，迁移的 DDL 在字符串里。注释里的示例两边都不算。
    const found = entityFile
      ? [...rustProductionText(source).matchAll(X_COLUMN)].map((match) => ({ column: match[0], index: match.index }))
      : rustStringLiterals(source).flatMap((literal) =>
          [...literal.text.matchAll(X_COLUMN)].map((match) => ({ column: match[0], index: literal.index })),
        )
    for (const { column, index } of found) {
      add(
        file,
        `第 ${lineOf(source, index)} 行定义了 ${column}：x_ 列只属于 server 的扩展迁移，core 的实体与迁移渲染（含 pg_text.rs）不得定义它`,
      )
    }
  }

  const pgTextFile = 'src-tauri/crates/core/src/db/sea/migration/pg_text.rs'
  const pgText = readAt(pgTextFile)
  if (pgText != null) {
    const forbidden = [
      // `target_table` carries the verb prefixes it recognises ("drop table "),
      // so a match must see the object name too, not just the two words. A
      // normal string literal spells a quoted name as \"name\", hence the
      // backslash in the class.
      [/\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[A-Za-z_"\\]/i, 'DROP TABLE'],
      [/\bRENAME\s+TO\s+[A-Za-z_"\\]/i, 'RENAME TO'],
      [/\bCREATE\s+TABLE\b[^;]*?\bAS\s+(?:SELECT|WITH)\b/i, 'CREATE TABLE … AS SELECT'],
      [/\bINSERT\s+INTO\b[^;]*?\bSELECT\b/i, 'INSERT INTO … SELECT（重建拷贝）'],
    ]
    for (const literal of rustStringLiterals(pgText)) {
      for (const [pattern, label] of forbidden) {
        if (pattern.test(literal.text)) {
          add(
            pgTextFile,
            `第 ${lineOf(pgText, literal.index)} 行的 PostgreSQL 渲染含有 ${label}：PG 只许建新表或 ALTER，禁止重建 core 表`,
          )
        }
      }
    }
  }

  const sqlFile = 'src-tauri/crates/core/src/db/sql.rs'
  const sqlSource = readAt(sqlFile)
  if (sqlSource != null) {
    for (const literal of rustStringLiterals(sqlSource)) {
      if (/(?:\bSELECT\s+\*|\b\w+\.\*)/i.test(literal.text)) {
        add(
          sqlFile,
          `第 ${lineOf(sqlSource, literal.index)} 行有 SELECT *：列数与列序由数据库决定，server 的 x_ 列会让它错位；显式列出列`,
        )
      }
    }
  }
  for (const [file, source] of rustSources) {
    if (source == null || testOnlyFiles.has(file)) continue
    if (STATEMENT_ALLOWED.has(file) || file.startsWith(STATEMENT_ALLOWED_DIR)) continue
    const text = rustProductionText(source)
    for (const match of text.matchAll(/\btry_get_by_index\b/g)) {
      add(
        file,
        `第 ${lineOf(text, match.index)} 行禁止 try_get_by_index：按位置读列在 server 加 x_ 列后会静默错位，用列名 try_get`,
      )
    }
  }
}

// `Expr::cust` 是查询构建器里的原生 SQL 片段。迁移目录之外，用到它的文件必须带
// `backend: sqlite-only` 标注，并且恰好是 docs/backend-neutrality.md「查询构建器里的 SQLite 片段」
// 表里登记的那些——PostgreSQL 版本动工时，那张表就是要改写的全部清单。
{
  const neutralityFile = 'docs/backend-neutrality.md'
  const neutrality = readAt(neutralityFile) ?? ''
  const section = neutrality.split('## 查询构建器里的 SQLite 片段')[1]?.split('\n## ')[0] ?? ''
  const registered = new Set(
    [...section.matchAll(/^\| `core\/src\/([^`]+)` \|/gm)].map((m) => `src-tauri/crates/core/src/${m[1]}`),
  )
  const using = new Set()
  for (const [file, source] of rustSources) {
    if (source == null || file.startsWith(STATEMENT_ALLOWED_DIR) || !file.startsWith('src-tauri/crates/core/src/'))
      continue
    if (!/\bExpr::cust(?:_with_values)?\(/.test(rustProductionText(source))) continue
    using.add(file)
    if (!/backend: sqlite-only/.test(source)) add(file, 'Expr::cust 的文件必须带 `backend: sqlite-only` 标注')
    if (!registered.has(file))
      add(file, `用了 Expr::cust 却没登记在 ${neutralityFile} 的「查询构建器里的 SQLite 片段」表里`)
  }
  for (const file of registered) {
    if (!using.has(file)) add(neutralityFile, `登记了 ${file} 用 Expr::cust，但它已经不用了：删掉这一行`)
  }
}

// db/sql.rs 里每一条登记的原生语句（`ReadOnly` 常量）都必须是 docs/backend-neutrality.md
// 「db/sql.rs：登记的原生 SQL」表里的一行，表里也不能有已经不存在的常量——那张表自称「就是全部」，
// 这里让它真的是。
{
  const sqlFile = 'src-tauri/crates/core/src/db/sql.rs'
  const neutralityFile = 'docs/backend-neutrality.md'
  const sqlSource = readAt(sqlFile)
  const neutrality = readAt(neutralityFile) ?? ''
  if (sqlSource != null) {
    const declared = new Set(
      [
        ...rustProductionText(sqlSource).matchAll(
          /^\s*(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z][A-Z0-9_]*)\s*:\s*ReadOnly\b/gm,
        ),
      ].map((m) => m[1]),
    )
    const section = neutrality.split('## `db/sql.rs`：登记的原生 SQL')[1]?.split('\n## ')[0] ?? ''
    const listed = new Set([...section.matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm)].map((m) => m[1]))
    if (declared.size === 0) add(sqlFile, '没找到任何 ReadOnly 常量：登记表检查失去了对象，先修检查器')
    for (const name of declared) {
      if (!listed.has(name))
        add(sqlFile, `登记的原生语句 ${name} 不在 ${neutralityFile} 的「db/sql.rs：登记的原生 SQL」表里`)
    }
    for (const name of listed) {
      if (!declared.has(name)) add(neutralityFile, `表里登记了 ${name}，但 db/sql.rs 里已经没有这条语句：删掉这一行`)
    }
  }
}

// 两个 Cargo.toml 都不许开 sea-orm 的 with-bigdecimal。先去掉 `#` 注释：core 的那份正是在
// 注释里解释为什么不开它。
for (const manifest of [
  'src-tauri/Cargo.toml',
  'src-tauri/crates/core/Cargo.toml',
  'src-tauri/crates/provider-sdk/Cargo.toml',
  'src-tauri/crates/providers/Cargo.toml',
]) {
  const source = readAt(manifest)
  if (source == null) continue
  const uncommented = source.replace(/#[^\n]*/g, '')
  if (/with-bigdecimal/.test(uncommented)) {
    add(manifest, '禁止 sea-orm 的 with-bigdecimal feature：SQLite 上它的读取经过 f64，金额走 decimal.rs 的 TEXT 映射')
  }
}

// SeaORM 侧那一道严格 0/1 转换（行到 IPC 只经它），和 *_at 列的类型。
const sqlBoolFile = 'src-tauri/crates/core/src/db/types.rs'
const sqlBoolSource = readAt(sqlBoolFile)
if (sqlBoolSource != null) for (const problem of sqlBoolProblems(sqlBoolSource)) add(sqlBoolFile, problem)

// These names described the same cache-read rate and tier collection under
// different spellings before API revision 3.  Historical migrations keep the
// old schema so upgrades remain possible; live Rust/TypeScript code must not.
for (const file of [
  ...filesUnder('src-tauri/crates/core/src', ['.rs']),
  ...filesUnder('src-tauri/src', ['.rs']),
  ...filesUnder('src', ['.ts', '.tsx']),
]) {
  const source = readAt(file)
  if (source == null) continue
  if (/\bcache_price\b/.test(source)) add(file, '缓存读价统一命名为 cache_read_price')
  if (/\bprice_tiers\b/.test(source)) add(file, '阶梯价格统一命名为 pricing_tiers')
}

const pricingFile = 'src-tauri/crates/core/src/agent/pricing.rs'
const pricing = readAt(pricingFile)
const priceTier = pricing?.match(/pub struct PriceTier\s*\{([\s\S]*?)\n\}/)?.[1]
if (priceTier && /pub\s+(?:input|output|cache_read|cache_write)\s*:/.test(priceTier)) {
  add(pricingFile, 'PriceTier 金额字段必须使用完整的 *_price 名称')
}
const prices = pricing?.match(/pub struct Prices\s*\{([\s\S]*?)\n\}/)?.[1]
const expectedPriceFields = [
  'input_price',
  'output_price',
  'cache_read_price',
  'cache_write_price',
  'cache_write_1h_price',
  'server_tool_price',
]
if (prices) {
  const actual = [...prices.matchAll(/^\s*pub\s+(\w+):\s*([^,\r\n]+)/gm)].map((match) => [match[1], match[2]])
  if (actual.map(([name]) => name).join(',') !== expectedPriceFields.join(',')) {
    add(pricingFile, `Prices 字段必须统一为 ${expectedPriceFields.join(', ')}`)
  }
  for (const [name, type] of actual) {
    if (!/\bDecimal\b/.test(type)) add(pricingFile, `Prices.${name} 必须使用 Decimal，当前为 ${type.trim()}`)
  }
}

const usageFile = 'src-tauri/crates/core/src/db/sea/ops/usage.rs'
const usage = readAt(usageFile)
const usageBucket = usage?.match(/pub struct UsageBucket\s*\{([\s\S]*?)\n\}/)?.[1]
if (usageBucket) {
  if (/^\s*pub\s+cost\s*:/m.test(usageBucket)) add(usageFile, 'UsageBucket 总金额统一命名为 total_cost')
  if (!/^\s*pub\s+total_cost\s*:\s*Decimal\s*,/m.test(usageBucket)) {
    add(usageFile, 'UsageBucket.total_cost 必须存在且使用 Decimal')
  }
} else if (usage != null) {
  // 结构体搬走而检查器没跟上，就是这条规则静默失效。
  add(usageFile, '这里没有 pub struct UsageBucket：它搬到哪里，这条金额规则就要跟到哪里')
}

requireRustFields('src-tauri/crates/provider-sdk/src/balance.rs', 'BalanceAccount', {
  total_balance: /^Decimal$/,
  granted_balance: /^Option<Decimal>$/,
  topped_up_balance: /^Option<Decimal>$/,
})

for (const typesFile of filesUnder('src', ['.ts', '.tsx'])) {
  // Vendored upstream design-system mirror (guarded by `pnpm ui:check`, also
  // excluded in eslint.config.js and .prettierignore) — not Meridian DTO code.
  if (typesFile.startsWith('src/components/yuerchu-ui/')) continue
  const types = readAt(typesFile)
  if (types == null) continue
  for (const match of types.matchAll(
    /^\s*(?:readonly\s+)?((?:price|cost|balance|amount)|\w+(?:_price|_cost|_balance|_amount|Price|Cost|Balance|Amount))\??:\s*((?:number|string)\b[^;,\r\n]*)/gm,
  )) {
    add(typesFile, `金额字段 ${match[1]} 必须使用 DecimalString，当前为 ${match[2].trim()}`)
  }
  for (const [index, line] of types.split(/\r?\n/).entries()) {
    if (/(?:price|cost|balance|amount)/i.test(line) && /(?:parseFloat\s*\(|\bNumber\s*\()/.test(line)) {
      add(typesFile, `第 ${index + 1} 行金额禁止经过 JavaScript number：${line.trim()}`)
    }
  }
}

const typesFile = 'src/types.ts'
const publicTypes = readAt(typesFile)
if (publicTypes != null) {
  for (const match of publicTypes.matchAll(/export\s+interface\s+(\w+)\b/g)) {
    const name = match[1]
    if (/(?:Input|Dto|DTO|Patch)$/.test(name)) {
      add(typesFile, `${name} 必须使用具体的 *Request / *InfoResponse / *ListResponse 后缀`)
    }
    const fields = typescriptInterfaceFields(publicTypes, name)
    for (const [field, type] of fields ?? []) {
      if (isMoneyLeafField(field) && !/\bDecimalString\b/.test(type)) {
        add(typesFile, `${name}.${field} 必须使用 DecimalString，当前为 ${type}`)
      }
      if (field === 'server_tools' && !/\bServerToolKind\b/.test(type)) {
        add(typesFile, `${name}.server_tools 必须使用 ServerToolKind，当前为 ${type}`)
      }
    }
    if (name.endsWith('Response')) {
      for (const [field, declaration] of typescriptInterfaceFieldDeclarations(publicTypes, name) ?? []) {
        if (declaration.optional) {
          add(typesFile, `${name}.${field} 是 wire response 字段，禁止 optional；可空必须使用 required-null`)
        }
      }
    }
  }
  for (const match of publicTypes.matchAll(/(?:^|[;{])\s*(?:readonly\s+)?(\w+)(\?)?\s*:\s*([^;,\r\n}]+)/gm)) {
    if (isBooleanField(match[1]) && !/\bboolean\b/.test(match[3])) {
      add(typesFile, `公开 IPC 布尔字段 ${match[1]} 必须使用 boolean，当前为 ${match[3].trim()}`)
    }
  }
  for (const match of publicTypes.matchAll(/export type\s+(\w+)\s*=\s*(\w+)\[\]/g)) {
    if (match[2].endsWith('InfoResponse') && !match[1].endsWith('ListResponse')) {
      add(typesFile, `${match[1]} 是实体列表，必须以 ListResponse 结尾`)
    }
    if (match[1].endsWith('ListResponse') && match[2] !== 'string' && !match[2].endsWith('InfoResponse')) {
      add(typesFile, `${match[1]} 的元素必须是 *InfoResponse`)
    }
  }
}
const messageInfoFields = typescriptInterfaceFieldDeclarations(publicTypes ?? '', 'MessageInfoResponse')
if (messageInfoFields?.has('_blocks')) {
  add(typesFile, 'MessageInfoResponse 禁止包含 UI 派生字段 _blocks')
}
const messageViewModelFields = typescriptInterfaceFieldDeclarations(publicTypes ?? '', 'MessageViewModel')
if (!/export\s+interface\s+MessageViewModel\s+extends\s+MessageInfoResponse\s*\{/.test(publicTypes ?? '')) {
  add(typesFile, 'MessageViewModel 必须显式继承纯 wire MessageInfoResponse')
}
if (
  messageViewModelFields == null ||
  messageViewModelFields.size !== 1 ||
  messageViewModelFields.get('_blocks')?.optional !== true ||
  messageViewModelFields.get('_blocks')?.type !== 'ContentBlock[]'
) {
  add(typesFile, 'MessageViewModel 只能声明前端派生字段 _blocks?: ContentBlock[]')
}
if (/\bMessageViewModel\b/.test(readAt('src/api.ts') ?? '')) {
  add('src/api.ts', 'API 返回契约禁止引用 UI-only MessageViewModel')
}
if (/(?:"_blocks"|'_blocks')\s*:/.test(readAt('src/lib/invoke-response-schema.generated.ts') ?? '')) {
  add('src/lib/invoke-response-schema.generated.ts', '生成的 wire response schema 禁止接受 UI-only _blocks')
}
requireTypescriptFields(typesFile, 'AssistantInfoResponse', {
  enabled_tools: /^string\[\] \| null$/,
})
requireTypescriptFields(typesFile, 'ConversationInfoResponse', {
  thinking_level: /^StoredThinkingLevel \| null$/,
  mode: /^ChatMode \| null$/,
})
requireTypescriptFields(typesFile, 'JournalVersionInfoResponse', {
  op: /^JournalOperation$/,
  source: /^JournalSource$/,
  origin: /^TurnOrigin \| null$/,
})
requireTypescriptFields(typesFile, 'MemoryInfoResponse', {
  scope_type: /^MemoryScope$/,
  memory_type: /^MemoryType$/,
  origin: /^MemoryOrigin$/,
  visibility: /^MemoryVisibility$/,
  deleted_by: /^MemoryDeletedBy \| null$/,
})
requireTypescriptFields(typesFile, 'ProjectInfoResponse', {
  source_type: /^ProjectSource$/,
  description: /^string \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'ProjectInfoResponse', ['description'])
requireTypescriptFields(typesFile, 'QueuedPromptInfoResponse', {
  delivery: /^QueueDelivery$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/queue.rs', 'QueuedPromptCreateRequest', {
  delivery: /^QueueDelivery$/,
  context_refs: /^RequiredNullable<Vec<(?:\w+::)*WorkspaceReferenceRequest>>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/queue.rs', 'QueuedPromptUpdateRequest', {
  delivery: /^QueueDelivery$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/queue.rs', 'QueuedPromptDeleteRequest', {
  conversation_id: /^String$/,
  id: /^String$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/queue.rs', 'QueuedPromptReorderRequest', {
  conversation_id: /^String$/,
  ids: /^Vec<String>$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/approval.rs', 'ApprovalDecisionRequest', {
  approval_id: /^String$/,
  decision: /^ApprovalDecisionInput$/,
})
requireRustFields('src-tauri/crates/core/src/ipc/approval.rs', 'PendingApprovalInfoResponse', {
  retry: /^Option<(?:\w+::)*ApprovalRetry>$/,
  asked_at: /^i64$/,
  parent_call_id: /^Option<String>$/,
  sub_conversation_id: /^Option<String>$/,
})
const approvalIpcSource = readAt('src-tauri/crates/core/src/ipc/approval.rs')
if (/struct PendingApprovalInfoResponse[\s\S]{0,1200}?skip_serializing_if/.test(approvalIpcSource ?? '')) {
  add('src-tauri/crates/core/src/ipc/approval.rs', 'PendingApprovalInfoResponse nullable key 必须显式序列化为 null')
}
requireRustFields('src-tauri/crates/core/src/ipc/sub_agent.rs', 'ConversationSteerRequest', {
  conversation_id: /^String$/,
  text: /^String$/,
})
requireTypescriptFields(typesFile, 'QueuedPromptCreateRequest', {
  delivery: /^QueueDelivery$/,
  context_refs: /^WorkspaceReferenceRequest\[\] \| null$/,
})
requireTypescriptFields(typesFile, 'QueuedPromptUpdateRequest', {
  delivery: /^QueueDelivery$/,
})
requireTypescriptFields(typesFile, 'QueuedPromptDeleteRequest', {
  conversation_id: /^string$/,
  id: /^string$/,
})
requireTypescriptFields(typesFile, 'QueuedPromptReorderRequest', {
  conversation_id: /^string$/,
  ids: /^string\[\]$/,
})
requireTypescriptFields(typesFile, 'ApprovalDecisionRequest', {
  approval_id: /^string$/,
  decision: /^ApprovalDecisionInput$/,
})
requireTypescriptFields(typesFile, 'ConversationSteerRequest', {
  conversation_id: /^string$/,
  text: /^string$/,
})
for (const [request, fields] of [
  ['QueuedPromptCreateRequest', ['conversation_id', 'content', 'delivery', 'context_refs']],
  ['QueuedPromptDeleteRequest', ['conversation_id', 'id']],
  ['QueuedPromptReorderRequest', ['conversation_id', 'ids']],
  ['QueuedPromptUpdateRequest', ['conversation_id', 'id', 'delivery']],
  ['ApprovalDecisionRequest', ['approval_id', 'decision']],
  ['ConversationSteerRequest', ['conversation_id', 'text']],
]) {
  requireTypescriptRequiredFields(typesFile, request, fields)
}
requireTypescriptFields(typesFile, 'UsageReportRequest', {
  dimension: /^UsageDimension$/,
  since_ms: /^number \| null$/,
  until_ms: /^number \| null$/,
  origin: /^TurnOrigin \| null$/,
  conversation_id: /^string \| null$/,
})
requireTypescriptFields(typesFile, 'MessageInfoResponse', {
  rating: /^MessageRating \| null$/,
  tool_outcome: /^ToolOutcome \| null$/,
  auto_review: /^Record<string, AutoReviewVerdictInfoResponse> \| null$/,
})
requireTypescriptFields(typesFile, 'AutoReviewVerdictInfoResponse', {
  outcome: /^AutoReviewOutcome$/,
  risk: /^AutoReviewRisk \| null$/,
  authorization: /^AutoReviewAuthorization \| null$/,
  rationale: /^string \| null$/,
  stage: /^AutoReviewStage \| null$/,
  model: /^string \| null$/,
  evidence: /^AutoReviewEvidenceInfoResponse\[\]$/,
})
requireTypescriptRequiredFields(typesFile, 'AutoReviewVerdictInfoResponse', [
  'risk',
  'authorization',
  'rationale',
  'stage',
  'model',
  'evidence',
])
requireTypescriptFields(typesFile, 'PendingApprovalInfoResponse', {
  retry: /^ApprovalRetry \| null$/,
  asked_at: /^number$/,
  parent_call_id: /^string \| null$/,
  sub_conversation_id: /^string \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'PendingApprovalInfoResponse', [
  'retry',
  'asked_at',
  'parent_call_id',
  'sub_conversation_id',
])
const chatStreamTypes = publicTypes?.slice(publicTypes.indexOf('export type ChatStreamEvent'))
if (/^\s*\w+\?\s*:/m.test(chatStreamTypes ?? '')) {
  add(typesFile, 'ChatStreamEvent 禁止 optional key；可空字段必须 required-null')
}
if (
  !/type:\s*'tool_approval_req'[\s\S]{0,700}?delegation:\s*\{[^}]+\}\s*\|\s*null[\s\S]{0,120}?retry:\s*ApprovalRetry\s*\|\s*null[\s\S]{0,200}?asked_at:\s*number\r?\n/.test(
    chatStreamTypes ?? '',
  ) ||
  !/type:\s*'stop'[\s\S]{0,350}?message_id:\s*string\s*\|\s*null[\s\S]{0,250}?input_tokens:\s*number\s*\|\s*null[\s\S]{0,120}?output_tokens:\s*number\s*\|\s*null/.test(
    chatStreamTypes ?? '',
  )
) {
  add(typesFile, 'ChatStreamEvent approval/stop nullable 字段必须使用 required-null 精确形状')
}
requireTypescriptFields(typesFile, 'MessageTreeResponse', {
  messages: /^MessageListResponse$/,
  branches: /^BranchPointListResponse$/,
})
requireTypescriptFields(typesFile, 'TurnInfoResponse', {
  status: /^TurnStatus$/,
  phase: /^TurnPhase \| null$/,
  usage: /^TurnUsageInfoResponse \| null$/,
})
requireTypescriptFields(typesFile, 'TurnUsageInfoResponse', {
  input_cost: /^DecimalString \| null$/,
  output_cost: /^DecimalString \| null$/,
  cache_cost: /^DecimalString \| null$/,
  tool_cost: /^DecimalString \| null$/,
  total_cost: /^DecimalString \| null$/,
  pricing_status: /^TurnPricingStatus$/,
})
requireTypescriptFields(typesFile, 'SubAgentRunInfoResponse', {
  agent_kind: /^SubAgentKind$/,
  status: /^TurnStatus \| null$/,
})
requireTypescriptFields(typesFile, 'ConversationSnapshotResponse', {
  turns: /^TurnListResponse$/,
  pending_approvals: /^PendingApprovalListResponse$/,
  sub_agent_runs: /^SubAgentRunListResponse$/,
})
requireTypescriptFields(typesFile, 'VoiceModelStatusInfoResponse', {
  installed: /^boolean$/,
  path: /^string \| null$/,
  size_bytes: /^number$/,
  downloading: /^boolean$/,
})
requireTypescriptFields(typesFile, 'HookStatusInfoResponse', {
  enabled: /^boolean$/,
  running: /^boolean$/,
  host: /^string$/,
  port: /^number$/,
  handshake_path: /^string \| null$/,
})
for (const obsolete of [
  'UsageFilter',
  'TurnUsageSummary',
  'VoiceModelStatus',
  'AutoReviewVerdict',
  'HookStatusResponse',
]) {
  if (new RegExp(`export (?:interface|type) ${obsolete}\\b`).test(publicTypes ?? '')) {
    add(typesFile, `公开边界类型 ${obsolete} 必须使用统一的 Request / InfoResponse 命名`)
  }
}
requireTypescriptFields(typesFile, 'SkillInfoResponse', {
  source: /^SkillSource$/,
})
requireTypescriptFields(typesFile, 'TodoListInfoResponse', {
  status: /^TodoListStatus$/,
})
requireTypescriptFields(typesFile, 'TodoItemInfoResponse', {
  status: /^TodoItemStatus$/,
})
requireTypescriptFields(typesFile, 'CustomToolInfoResponse', {
  parameters_schema: /^Record<string, unknown>$/,
  permission: /^ToolPermission$/,
})
requireTypescriptFields(typesFile, 'AssistantUpdateRequest', {
  id: /^string$/,
  enabled_tools: /^string\[\] \| null$/,
})
requireTypescriptFields(typesFile, 'AssistantCreateRequest', {
  model_id: /^string \| null$/,
  temperature: /^number \| null$/,
  top_p: /^number \| null$/,
  max_tokens: /^number \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'AssistantCreateRequest', ['model_id', 'temperature', 'top_p', 'max_tokens'])
requireTypescriptFields(typesFile, 'McpServerCreateRequest', {
  command: /^string \| null$/,
  args: /^string\[\] \| null$/,
  env: /^Record<string, string> \| null$/,
  url: /^string \| null$/,
  headers: /^Record<string, string> \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'McpServerCreateRequest', ['command', 'args', 'env', 'url', 'headers'])
requireTypescriptFields(typesFile, 'MemoryCreateRequest', {
  scope: /^MemoryScope$/,
  project_id: /^string \| null$/,
  subject_scope_id: /^string \| null$/,
  memory_type: /^MemoryType \| null$/,
  owner_only: /^boolean \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'MemoryCreateRequest', [
  'scope',
  'project_id',
  'subject_scope_id',
  'memory_type',
  'owner_only',
])
requireTypescriptFields(typesFile, 'ProjectCreateRequest', {
  path: /^string \| null$/,
  source_id: /^string \| null$/,
  assistant_id: /^string \| null$/,
  description: /^string \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'ProjectCreateRequest', ['path', 'source_id', 'assistant_id', 'description'])
requireTypescriptFields(typesFile, 'SkillCreateRequest', {
  display_name: /^string \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'SkillCreateRequest', ['display_name'])
requireTypescriptFields(typesFile, 'SkillUpdateRequest', {
  dir_name: /^string$/,
})
requireTypescriptFields(typesFile, 'CustomToolUpdateRequest', {
  id: /^string$/,
  parameters_schema: /^Record<string, unknown>$/,
})
requireTypescriptFields(typesFile, 'CustomToolCreateRequest', {
  parameters_schema: /^Record<string, unknown> \| null$/,
  args_template: /^string \| null$/,
  working_directory: /^string \| null$/,
  timeout_ms: /^number \| null$/,
  permission: /^ToolPermission \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'CustomToolCreateRequest', [
  'parameters_schema',
  'args_template',
  'working_directory',
  'timeout_ms',
  'permission',
])
requireTypescriptFields(typesFile, 'ModelConfigInfoResponse', {
  profile: /^ModelProfileInfoResponse$/,
  overrides_pricing: /^boolean$/,
  pricing_tiers: /^PriceTier\[\]$/,
  server_tools: /^ServerToolKind\[\] \| null$/,
  effective_pricing: /^ModelPricingInfoResponse$/,
})
requireTypescriptFields(typesFile, 'ModelProfileInfoResponse', {
  capability_overrides: /^ProviderCapabilityOverrides \| null$/,
  pricing_tiers: /^PriceTier\[\]$/,
  model_count: /^number$/,
})
requireTypescriptFields(typesFile, 'ModelPricingInfoResponse', {
  pricing_tiers: /^PriceTier\[\]$/,
})
requireTypescriptFields(typesFile, 'ProviderCapabilitiesInfoResponse', {
  server_tools: /^ServerToolKind\[\]$/,
})
requireTypescriptFields(typesFile, 'ProviderCapabilityOverrides', {
  server_tools: /^ServerToolKind\[\]$/,
})
requireTypescriptFields(typesFile, 'ProviderCreateRequest', {
  name: /^string$/,
  provider_type: /^ProviderType$/,
  base_url: /^string$/,
  api_format: /^ProviderApiFormat \| null$/,
  catalog_id: /^string \| null$/,
  auth_option: /^string \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'ProviderCreateRequest', ['api_format', 'catalog_id', 'auth_option'])
requireTypescriptFields(typesFile, 'ProviderUpdateRequest', {
  id: /^string$/,
  name: /^string$/,
  provider_type: /^ProviderType$/,
  base_url: /^string$/,
  is_enabled: /^boolean$/,
  api_format: /^ProviderApiFormat$/,
  credential_kind: /^ProviderCredentialKind$/,
  transport_profile: /^ProviderTransportProfile$/,
})
requireTypescriptOptionalFields(typesFile, 'ProviderUpdateRequest', [
  'name',
  'provider_type',
  'base_url',
  'is_enabled',
  'api_format',
  'credential_kind',
  'transport_profile',
])
requireTypescriptFields(typesFile, 'ProviderKeyUpdateRequest', {
  provider_id: /^string$/,
  api_key: /^string$/,
})
requireTypescriptFields(typesFile, 'ProviderModelListRequest', {
  provider_id: /^string$/,
  fetch_policy: /^ProviderModelFetchPolicy$/,
})
requireTypescriptRequiredFields(typesFile, 'ProviderModelListRequest', ['provider_id', 'fetch_policy'])
requireTypescriptFields(typesFile, 'ProviderCapabilitiesReadRequest', {
  provider_id: /^string$/,
  model_id: /^string$/,
})
requireTypescriptFields(typesFile, 'ModelConfigUpsertRequest', {
  provider_id: /^string$/,
  model_id: /^string$/,
  profile: /^ModelProfileUpsertRequest$/,
  overrides_pricing: /^boolean$/,
  pricing_tiers: /^PriceTier\[\]$/,
  server_tools: /^ServerToolKind\[\] \| null$/,
})
requireTypescriptFields(typesFile, 'ModelProfileUpsertRequest', {
  id: /^string \| null$/,
  name: /^string$/,
  max_output_tokens: /^number \| null$/,
  capability_overrides: /^ProviderCapabilityOverrides \| null$/,
  pricing_tiers: /^PriceTier\[\]$/,
})
requireTypescriptRequiredFields(typesFile, 'ModelProfileUpsertRequest', ['id', 'max_output_tokens'])
requireTypescriptFields(typesFile, 'ModelConfigReadRequest', {
  provider_id: /^string$/,
  model_id: /^string$/,
})
requireTypescriptFields(typesFile, 'PriceTier', {
  input_price: /^DecimalString$/,
  output_price: /^DecimalString$/,
  cache_read_price: /^DecimalString \| null$/,
  cache_write_price: /^DecimalString \| null$/,
  cache_write_1h_price: /^DecimalString \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'PriceTier', [
  'cache_read_price',
  'cache_write_price',
  'cache_write_1h_price',
])
requireTypescriptFields(typesFile, 'McpServerInfoResponse', {
  args: /^string\[\] \| null$/,
  env: /^Record<string, string> \| null$/,
  headers: /^Record<string, string> \| null$/,
})
requireTypescriptFields(typesFile, 'McpServerUpdateRequest', {
  id: /^string$/,
  args: /^string\[\] \| null$/,
  env: /^Record<string, string> \| null$/,
  headers: /^Record<string, string> \| null$/,
})
requireTypescriptRequiredFields(typesFile, 'McpServerUpdateRequest', ['id'])
requireTypescriptFields(typesFile, 'SafRootInfoResponse', {
  uri: /^string$/,
  display_name: /^string$/,
  virtual_prefix: /^string$/,
})
if (!/export type SafRootListResponse\s*=\s*SafRootInfoResponse\[\]/.test(publicTypes ?? '')) {
  add(typesFile, 'SAF 实体列表必须使用 SafRootListResponse = SafRootInfoResponse[]')
}
if (/\bSafRootEntry\b/.test(publicTypes ?? '')) {
  add(typesFile, '公开 IPC 禁止复用 persistence 命名 SafRootEntry')
}
requireTypescriptFields(typesFile, 'ProviderBalanceAccountInfoResponse', {
  total_balance: /^DecimalString$/,
  granted_balance: /^DecimalString \| null$/,
  topped_up_balance: /^DecimalString \| null$/,
})
const publicUsageBucket = publicTypes?.match(/export interface UsageBucketInfoResponse\s*\{([\s\S]*?)\n\}/)?.[1]
if (!publicUsageBucket) {
  add(typesFile, '缺少 UsageBucketInfoResponse 公开 DTO')
} else {
  if (/^\s*cost\s*:/m.test(publicUsageBucket)) add(typesFile, 'UsageBucketInfoResponse 总金额统一命名为 total_cost')
  if (!/^\s*total_cost\s*:\s*DecimalString\s*$/m.test(publicUsageBucket)) {
    add(typesFile, 'UsageBucketInfoResponse.total_cost 必须存在且使用 DecimalString')
  }
}

const apiFile = 'src/api.ts'
const apiSource = readAt(apiFile)
for (const match of apiSource?.matchAll(/invoke<(\w+InfoResponse)\[\]>/g) ?? []) {
  add(apiFile, `IPC 实体列表不得直接使用 ${match[1]}[]，请使用 *ListResponse`)
}
for (const [method, command] of [
  ['selectSafDirectory', 'select_saf_directory'],
  ['listSafRoots', 'list_saf_roots'],
  ['deleteSafRoot', 'delete_saf_root'],
]) {
  const responsePattern = new RegExp(`${method}:[\\s\\S]{0,160}?invoke<SafRootListResponse>\\('${command}'`)
  if (!responsePattern.test(apiSource ?? '')) add(apiFile, `${method} 必须使用 SafRootListResponse`)
}
for (const [method, command, response] of [
  ['getReport', 'get_usage_report', 'UsageBucketListResponse'],
  ['getModelStatus', 'get_voice_model_status', 'VoiceModelStatusInfoResponse'],
  ['importModel', 'import_voice_model', 'VoiceModelStatusInfoResponse'],
  ['export', 'export_conversation', 'ConversationExportResponse'],
]) {
  const responsePattern = new RegExp(`${method}:[\\s\\S]{0,220}?invoke<${response}>\\('${command}'`)
  if (!responsePattern.test(apiSource ?? '')) add(apiFile, `${method} 必须使用 ${response}`)
}

const dispatchFile = 'src-tauri/src/remote/dispatch.rs'
const dispatch = readAt(dispatchFile)
if (dispatch != null) {
  if (!dispatch.includes('validate_args($args')) add(dispatchFile, 'remote command 必须拒绝未知参数')
  if (dispatch.includes('.or_else(|| args.get(name))')) add(dispatchFile, 'remote command 禁止 snake_case 参数兼容别名')
}

for (const file of filesUnder('src-tauri/src/remote', ['.rs'])) {
  const source = readAt(file)
  if (source == null) continue
  if (/serde\([^\]]*\balias\s*=/.test(source)) add(file, 'first-party remote protocol 禁止 serde alias')
  for (const match of source.matchAll(/#\[derive\(([^)]*\bDeserialize\b[^)]*)\)\]([\s\S]{0,180}?)\bstruct\s+(\w+)/g)) {
    if (!/deny_unknown_fields/.test(match[2])) {
      add(file, `remote DTO ${match[3]} 必须使用 serde deny_unknown_fields`)
    }
  }
}

const remoteHttpFile = 'src-tauri/src/remote/http.rs'
const remoteHttp = readAt(remoteHttpFile)
if (remoteHttp?.includes('"conversationId" | "conversation_id"')) {
  add(remoteHttpFile, 'upload 禁止 conversation_id 兼容别名')
}
const transportFile = 'src/lib/transport.ts'
const transportSource = readAt(transportFile)
if ((transportSource?.match(/assertInvokeResponse<T>\(cmd, args, value\)/g)?.length ?? 0) !== 2) {
  add(transportFile, 'local tauriInvoke 与 remote { ok } 必须共用生成式 exact response validator')
}
if (/body\.ok\s+as\s+T\b/.test(transportSource ?? '') || /return\s+body\.ok\b/.test(transportSource ?? '')) {
  add(transportFile, 'invoke response 禁止 generic cast / unknown passthrough')
}
if (
  !/pub\(crate\) const API_REV:\s*u32\s*=\s*13;/.test(remoteHttp ?? '') ||
  !/pub\(crate\) const MIN_CLIENT_REV:\s*u32\s*=\s*13;/.test(remoteHttp ?? '')
) {
  add(remoteHttpFile, 'Rust API_REV 与 MIN_CLIENT_REV 必须共同锁定为 13')
}
if (!/export const CLIENT_API_REV\s*=\s*13\b/.test(transportSource ?? '')) {
  add(transportFile, 'TypeScript CLIENT_API_REV 必须与 Rust API_REV 共同锁定为 13')
}

// IPC standardization gate (`.claude/rules/ipc.md`):
// 1. Every command in `command_table.rs` starts with an approved Verb-Noun verb.
// 2. Every parameterized command in `command_table.rs` takes a single `request` arg.
// 3. Zero `#[serde(rename_all = "camelCase")]` on first-party IPC Request/Response/Event structs
//    (both shell `src-tauri/src/` and core `events.rs`), and zero camelCase wire keys in
//    `app-event.ts` / `chat-stream-event.ts`.
// 4. Every `#[tauri::command]` under `src-tauri/src/` returns `Result<..., String>`.
const APPROVED_IPC_VERBS = new Set([
  'list',
  'get',
  'read',
  'search',
  'fetch',
  'test',
  'resolve',
  'create',
  'set',
  'update',
  'delete',
  'restore',
  'reset',
  'start',
  'stop',
  'cancel',
  'open',
  'close',
  'connect',
  'disconnect',
  'send',
  'submit',
  'invoke',
  'import',
  'export',
  'upload',
  'select',
  'stage',
  'attach',
  'switch',
  'register',
  'take',
  'complete',
])
if (commandTableSource != null) {
  const tableBody = commandTableSource.split('macro_rules! with_all_commands')[1]?.split('#[cfg(test)]')[0] ?? ''
  for (const match of tableBody.matchAll(/(?:async|sync|local)\s+[\w:]+\s*=>\s*([a-z0-9_]+)\s*\(([^)]*)\)/g)) {
    const [, cmd, rawParams] = match
    const verb = cmd.split('_')[0]
    if (!APPROVED_IPC_VERBS.has(verb)) {
      add('src-tauri/src/command_table.rs', `IPC 命令 ${cmd} 必须以 .claude/rules/ipc.md 批准动词开头`)
    }
    const params = rawParams.trim()
    if (params !== '' && !/^request\s*:\s*\$crate::[\w:]+,?$/.test(params)) {
      add('src-tauri/src/command_table.rs', `IPC 命令 ${cmd} 必须只接收单一 request 参数，当前为 (${params})`)
    }
  }
}
function rustProductionWithLiterals(source) {
  // `rustProductionText` blanks string literals via `blank()`, which erases `"camelCase"` inside
  // `#[serde(rename_all = "camelCase")]`. Strip only line comments and `#[cfg(test)]` tails here
  // so attribute string arguments remain inspectable.
  return source.split(/\r?\n#\[cfg\(test\)\]/, 1)[0].replace(/\/\/[^\n]*/g, '')
}

for (const file of filesUnder('src-tauri/src', ['.rs'])) {
  const source = readAt(file)
  if (source == null) continue
  const prod = rustProductionText(source)
  const prodWithLiterals = rustProductionWithLiterals(source)
  for (const decl of rustStructDeclarations(prodWithLiterals)) {
    if (/(?:Request|Response|Event)$/.test(decl.name) && /rename_all\s*=\s*"camelCase"/.test(decl.attributes)) {
      add(file, `Shell IPC/Event DTO ${decl.name} 必须使用 Rust snake_case，禁止 rename_all = "camelCase"`)
    }
  }
  for (const match of prod.matchAll(
    /#\[tauri::command\][\s\S]{0,600}?\bpub\s+(?:async\s+)?fn\s+(\w+)\s*\([^)]*\)\s*(?:->\s*([^{]+))?\{/g,
  )) {
    const [, fnName, rawRet] = match
    const ret = (rawRet ?? '').replace(/\s+/g, ' ').trim()
    if (!/^Result<.*,\s*String>$/.test(ret)) {
      add(file, `Tauri 命令 ${fnName} 必须返回 Result<..., String>，当前为 ${ret || '()'}`)
    }
  }
}
if (eventContractSource != null) {
  for (const decl of rustStructDeclarations(rustProductionWithLiterals(eventContractSource))) {
    if (/rename_all\s*=\s*"camelCase"/.test(decl.attributes)) {
      add(eventContractFile, `一方事件 DTO ${decl.name} 必须使用 Rust snake_case，禁止 rename_all = "camelCase"`)
    }
  }
}

// Shared `meridian_core::ipc` contracts (1.3a+): enforce strict naming,
// snake_case, bool, exact Decimal money (including non-obvious monetary fields
// like `signed_delta`), identifier-tokenized zero-OneBot, and exact Rust <-> TS
// parity across structs, enums, and type aliases.
const EXPLICIT_CORE_IPC_MONEY_FIELDS = new Set([
  'CreditAdjustRequest.signed_delta',
  'CreditBalanceInfoResponse.recharged_total',
  'CreditBalanceInfoResponse.granted_total',
  'CreditBalanceInfoResponse.consumed_total',
  'CreditTransactionInfoResponse.sale_before',
  'CreditTransactionInfoResponse.sale_after',
  'AdminCreditTransactionInfoResponse.sale_before',
  'AdminCreditTransactionInfoResponse.sale_after',
  'DreamConfigInfoResponse.daily_budget_usd',
  'DreamConfigUpdateRequest.daily_budget_usd',
])
const seenExplicitCoreIpcMoneyFields = new Set()
const isCoreIpcMoneyField = (structName, fieldName) =>
  isMoneyLeafField(fieldName) ||
  fieldName === 'signed_delta' ||
  EXPLICIT_CORE_IPC_MONEY_FIELDS.has(`${structName}.${fieldName}`)
const RUST_PATH_PREFIX = '(?:::)?(?:\\w+::)*'
const EXACT_RUST_DECIMAL_TYPE = new RegExp(
  `^(?:${RUST_PATH_PREFIX}(?:Option|RequiredNullable)<${RUST_PATH_PREFIX}Decimal>|${RUST_PATH_PREFIX}Decimal)$`,
)
const EXACT_RUST_BOOL_TYPE = new RegExp(`^(?:${RUST_PATH_PREFIX}(?:Option|RequiredNullable)<bool>|bool)$`)
const EXACT_RUST_OVERRIDE_BOOL_TYPE = new RegExp(`^${RUST_PATH_PREFIX}OverrideField<bool>$`)

const CORE_IPC_WIRE_PRIMITIVES = new Set(['RequiredNullable', 'I64String'])
const coreIpcPublicTypes = readAt('src/types.ts')
const coreIpcTsTypeAliases = coreIpcPublicTypes == null ? new Map() : typescriptTypeAliases(coreIpcPublicTypes)
for (const file of coreIpcFiles) {
  const source = readAt(file)
  if (source == null) continue
  const prod = rustProductionText(source)
  const prodWithLiterals = rustProductionWithLiterals(source)

  const forbiddenProdIdentifiers = new Set()
  for (const match of prod.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) {
    if (hasForbiddenChannelIdentifier(match[0])) forbiddenProdIdentifiers.add(match[0])
  }
  for (const ident of forbiddenProdIdentifiers) {
    add(file, `开源 meridian_core::ipc 禁止包含闭源渠道标识符 ${ident}（OneBot / QQ / voice_corpus）`)
  }

  for (const decl of rustStructDeclarations(prodWithLiterals)) {
    const { attributes, isPublic, name } = decl
    if (!isPublic) continue
    if (hasForbiddenChannelIdentifier(name)) {
      add(file, `开源 meridian_core::ipc 禁止声明闭源渠道类型 ${name}`)
    }
    if (/(?:Input|Dto|DTO|Patch)$/.test(name)) {
      add(file, `${name} 必须使用具体的 *Request / *InfoResponse / *ListResponse 后缀`)
    }
    if (/rename_all\s*=\s*"camelCase"/.test(attributes)) {
      add(file, `meridian_core::ipc DTO ${name} 必须使用 Rust snake_case，禁止 rename_all = "camelCase"`)
    }
    const structSerde = parseRustSerdeFieldAttributes(attributes)
    const structDerivesSerialize = /\bSerialize\b/.test(attributes)
    const structDerivesDeserialize = /\bDeserialize\b/.test(attributes)
    const fieldDecls = rustStructFieldDeclarations(prodWithLiterals, name)
    const allFieldsOverride =
      fieldDecls != null &&
      fieldDecls.size > 0 &&
      [...fieldDecls.values()].every((fDecl) =>
        /^OverrideField<[\s\S]+>$/.test(fDecl.type.replace(/^(?:::)?(?:\w+::)*/, '')),
      )
    const isOverrideStruct =
      allFieldsOverride &&
      structSerde.hasBareDefault &&
      !structSerde.hasCustomDefault &&
      /deny_unknown_fields/.test(attributes)
    if (structSerde.hasDefault && !isOverrideStruct) {
      add(file, `共享 IPC 结构体 ${name} 禁止使用结构体级 #[serde(default)]（会允许缺键）`)
    }
    if (!CORE_IPC_WIRE_PRIMITIVES.has(name) && structDerivesDeserialize) {
      if (
        !name.endsWith('Request') &&
        !name.endsWith('Response') &&
        !(isOverrideStruct && name.endsWith('Overrides'))
      ) {
        add(file, `公开 IPC DTO ${name} 必须以 Request 或 Response 结尾`)
      }
      if (!/deny_unknown_fields/.test(attributes)) {
        add(file, `${name} 必须使用 serde deny_unknown_fields`)
      }
    }
    if (name === 'I64String') {
      if (
        coreIpcPublicTypes != null &&
        !/export\s+type\s+\{\s*I64String\s*\}\s+from\s+['"]\.\/lib\/i64['"]/.test(coreIpcPublicTypes)
      ) {
        add('src/types.ts', 'meridian_core::ipc::I64String 必须在 src/types.ts 中以 branded I64String 导出')
      }
      continue
    }
    if (fieldDecls == null) continue
    if (fieldDecls.unparseableFields?.length > 0) {
      add(file, `共享 IPC 结构体 ${name} 包含无法解析的字段声明：${fieldDecls.unparseableFields.join('; ')}`)
    }
    const isRequest = name.endsWith('Request')
    const serdeInvalidFields = new Set()
    for (const [field, fDecl] of fieldDecls) {
      const { type } = fDecl
      const wireKey = fDecl.serde?.fieldRename ?? field
      const qualified = `${name}.${field}`
      if (EXPLICIT_CORE_IPC_MONEY_FIELDS.has(qualified)) seenExplicitCoreIpcMoneyFields.add(qualified)
      const serdeProblems = validateSharedIpcFieldSerde(qualified, fDecl, {
        isRequest,
        structDerivesSerialize,
        structDerivesDeserialize,
        isOverrideStruct,
      })
      if (serdeProblems.length > 0) {
        serdeInvalidFields.add(field)
        for (const msg of serdeProblems) add(file, msg)
      }
      if (hasForbiddenChannelIdentifier(field)) {
        add(file, `开源 meridian_core::ipc 禁止包含闭源渠道字段 ${qualified}`)
      }
      if (
        (isBooleanField(field) || isBooleanField(wireKey)) &&
        !(isOverrideStruct ? EXACT_RUST_OVERRIDE_BOOL_TYPE.test(type) : EXACT_RUST_BOOL_TYPE.test(type))
      ) {
        add(file, `公开 IPC 布尔字段 ${qualified} 必须使用 bool，当前为 ${type}`)
      }
      if (
        (isCoreIpcMoneyField(name, field) || isCoreIpcMoneyField(name, wireKey)) &&
        !EXACT_RUST_DECIMAL_TYPE.test(type)
      ) {
        add(
          file,
          `公开 IPC 金额字段 ${qualified} 必须使用 Decimal（或 Option/RequiredNullable<Decimal>），当前为 ${type}`,
        )
      }
      if (/\b(?:f32|f64)\b/.test(type) && (isCoreIpcMoneyField(name, field) || isCoreIpcMoneyField(name, wireKey))) {
        add(file, `公开 IPC 金额字段 ${qualified} 禁止二进制浮点，当前为 ${type}`)
      }
    }
    if (!CORE_IPC_WIRE_PRIMITIVES.has(name) && coreIpcPublicTypes != null) {
      const tsDecls = typescriptInterfaceFieldDeclarations(coreIpcPublicTypes, name)
      if (tsDecls == null) {
        add('src/types.ts', `缺少与 meridian_core::ipc::${name} 对应的 TypeScript interface ${name}`)
      } else {
        const genericBounds = typescriptInterfaceGenericBounds(coreIpcPublicTypes, name)
        for (const tsField of tsDecls.keys()) {
          if (hasForbiddenChannelIdentifier(tsField)) {
            add('src/types.ts', `开源共享 IPC 接口 ${name} 禁止包含闭源渠道字段 ${tsField}`)
          }
        }
        const rustWireEntries = []
        const seenWireKeys = new Set()
        for (const [field, fDecl] of fieldDecls) {
          const wireKey = fDecl.serde?.fieldRename ?? field
          if (hasForbiddenChannelIdentifier(wireKey)) {
            add(file, `开源 meridian_core::ipc 禁止包含闭源渠道字段 ${name}.${wireKey}`)
          }
          if (seenWireKeys.has(wireKey)) {
            add(file, `共享 IPC 结构体 ${name} 存在重复 wire 键 ${wireKey}`)
          }
          seenWireKeys.add(wireKey)
          rustWireEntries.push([field, wireKey, fDecl])
        }
        const rustKeys = [...seenWireKeys].sort()
        const tsKeys = [...tsDecls.keys()].sort()
        if (rustKeys.join(',') !== tsKeys.join(',')) {
          add(
            'src/types.ts',
            `${name} 字段与 ${file} 不一致：Rust=[${rustKeys.join(', ')}] vs TS=[${tsKeys.join(', ')}]`,
          )
        }
        for (const [field, wireKey, fDecl] of rustWireEntries) {
          const tsDecl = tsDecls.get(wireKey)
          if (tsDecl == null) continue
          const expected = rustIpcFieldExpectation(fDecl.type, {
            isRequest,
            structDerivesSerialize,
            structDerivesDeserialize,
            isOverrideStruct,
            serde: fDecl.serde,
          })
          if (expected == null) {
            if (!serdeInvalidFields.has(field)) {
              add(file, `无法将共享 IPC 字段 ${name}.${field} 的 Rust 类型 ${fDecl.type} 映射到精确 TS 类型`)
            }
            continue
          }
          if (!expected.optional && tsDecl.optional) {
            add('src/types.ts', `${name}.${wireKey} 必须是 required key；nullable 只能用显式 null 表达`)
          } else if (expected.optional && !tsDecl.optional) {
            add('src/types.ts', `${name}.${wireKey} 是 patch 字段，必须保持 optional`)
          }
          const resolvedTsType = genericBounds.get(tsDecl.type) ?? tsDecl.type
          if (!tsTypeMatchesExpected(resolvedTsType, expected.type)) {
            add(
              'src/types.ts',
              `${name}.${wireKey} 类型与 Rust ${fDecl.type} 不一致：期望 ${expected.type}，当前为 ${tsDecl.type}`,
            )
          }
          if (isCoreIpcMoneyField(name, wireKey)) {
            const expectedMoneyTs = expected.nullable ? 'DecimalString | null' : 'DecimalString'
            if (!tsTypeMatchesExpected(resolvedTsType, expectedMoneyTs)) {
              add('src/types.ts', `${name}.${wireKey} 是金额字段，必须正好为 ${expectedMoneyTs}，当前为 ${tsDecl.type}`)
            }
          }
        }
      }
    }
  }

  const CORE_IPC_BACKEND_ONLY_PREFERENCE_KEYS = new Set([
    'google.compat_thinking_mode',
    'google.include_thoughts_when_off',
  ])

  for (const enumDecl of rustEnumDeclarations(prodWithLiterals)) {
    if (!enumDecl.isPublic) continue
    const eName = enumDecl.name
    const eSerde = enumDecl.serde ?? {}
    if (hasForbiddenChannelIdentifier(eName)) {
      add(file, `开源 meridian_core::ipc 禁止声明闭源渠道枚举 ${eName}`)
    }
    if (eSerde.hasUntagged) {
      add(file, `共享 IPC 枚举 ${eName} 禁止使用 #[serde(untagged)]`)
    }
    if (eSerde.hasDefault) {
      add(file, `共享 IPC 枚举 ${eName} 禁止使用枚举级 #[serde(default)]`)
    }
    if (eSerde.hasUnsupportedRenameAll) {
      add(file, `共享 IPC 枚举 ${eName} 使用了不支持的 serde(rename_all) 形式`)
    }
    if (eSerde.hasUnsupportedContainerAttr) {
      add(file, `共享 IPC 枚举 ${eName} 使用了不支持的容器级 serde 属性`)
    }
    for (const variant of enumDecl.variants) {
      if (variant.hasUnsupportedRename) {
        add(file, `共享 IPC 枚举 ${eName}::${variant.name} 使用了不支持的 serde(rename) 形式`)
      }
      if (variant.hasUnsupportedVariantAttr) {
        add(file, `共享 IPC 枚举 ${eName}::${variant.name} 使用了不支持的变体级 serde 属性`)
      }
      if (hasForbiddenChannelIdentifier(variant.name) || hasForbiddenChannelIdentifier(variant.wireName)) {
        add(file, `开源 meridian_core::ipc 枚举 ${eName} 禁止包含闭源渠道变体 ${variant.name}`)
      }
    }

    const isIntEnum = eSerde.hasTryFrom || eSerde.hasInto
    const hasDataVariant = enumDecl.variants.some((v) => v.hasData)

    if (isIntEnum) {
      const rustIntVals = rustIntegerEnumWireValues(prodWithLiterals, enumDecl)
      if (rustIntVals == null) {
        add(
          file,
          `共享 IPC 整数枚举 ${eName} 必须声明成对的 try_from/into 合法整数类型且 From/TryFrom 映射一致并拒绝未知值`,
        )
        continue
      }
      if (coreIpcPublicTypes != null) {
        const tsExpr = coreIpcTsTypeAliases.get(eName)
        if (tsExpr == null) {
          add('src/types.ts', `缺少与 meridian_core::ipc::${eName} 对应的 TypeScript type ${eName}`)
          continue
        }
        const tsVals = typescriptNumberUnionValues(tsExpr)
        if (tsVals == null) {
          add('src/types.ts', `共享 IPC 整数枚举 ${eName} 必须是精确整数字面量联合，当前为 ${tsExpr}`)
        } else {
          const sortedRust = [...rustIntVals].sort((a, b) => a - b)
          const sortedTs = [...tsVals].sort((a, b) => a - b)
          if (sortedRust.join(',') !== sortedTs.join(',')) {
            add(
              'src/types.ts',
              `共享 IPC 整数枚举 ${eName} 与 Rust wire 值不一致：Rust=[${sortedRust.join(', ')}] vs TS=[${sortedTs.join(', ')}]`,
            )
          }
        }
      }
      continue
    }

    if (hasDataVariant) {
      if (!eSerde.hasTag || !eSerde.tag) {
        add(file, `共享 IPC 携带数据的枚举 ${eName} 必须声明显式 #[serde(tag = "...")]`)
        continue
      }
      if (eSerde.derivesDeserialize && !eSerde.hasDenyUnknownFields) {
        add(file, `共享 IPC 反序列化枚举 ${eName} 必须使用 serde deny_unknown_fields`)
      }
      const isRequestEnum =
        eName.endsWith('Request') || eName.endsWith('Filter') || eName.endsWith('Input') || eName.endsWith('Source')
      const rustVariantMap = new Map()
      let variantError = false
      for (const variant of enumDecl.variants) {
        if (rustVariantMap.has(variant.wireName)) {
          add(file, `共享 IPC 枚举 ${eName} 存在重复 wire 标签 ${variant.wireName}`)
          variantError = true
          continue
        }
        if (eSerde.hasContent) {
          if (!eSerde.content) {
            add(file, `共享 IPC 枚举 ${eName} 的 serde(content = ...) 不可解析`)
            variantError = true
            continue
          }
          if (variant.kind === 'struct' || (variant.kind === 'tuple' && variant.tupleTypes.length !== 1)) {
            add(file, `共享 IPC 相邻标签枚举 ${eName}::${variant.name} 仅支持单元测试变体或单元素元组变体`)
            variantError = true
            continue
          }
          const fieldsMap = new Map()
          if (variant.kind === 'tuple') {
            const payloadType = variant.tupleTypes[0]
            if (/#\s*\[/.test(payloadType)) {
              add(file, `共享 IPC 相邻标签枚举 ${eName}::${variant.name} 禁止在元组载荷上附加属性`)
              variantError = true
              continue
            }
            const expected = rustIpcFieldExpectation(payloadType, {
              isRequest: isRequestEnum,
              structDerivesSerialize: eSerde.derivesSerialize,
              structDerivesDeserialize: eSerde.derivesDeserialize,
            })
            if (expected == null) {
              add(file, `无法将共享 IPC 枚举 ${eName}::${variant.name} 载荷类型 ${payloadType} 映射到精确 TS 类型`)
              variantError = true
              continue
            }
            fieldsMap.set(eSerde.content, expected)
          }
          rustVariantMap.set(variant.wireName, fieldsMap)
        } else {
          if (variant.kind === 'tuple') {
            add(file, `共享 IPC 内标签枚举 ${eName}::${variant.name} 不允许元组变体`)
            variantError = true
            continue
          }
          if (eSerde.derivesDeserialize && variant.kind === 'unit') {
            add(
              file,
              `共享 IPC 反序列化内标签枚举 ${eName}::${variant.name} 必须使用空结构体变体 ${variant.name} {}（serde 会对单元变体静默忽略 deny_unknown_fields）`,
            )
            variantError = true
            continue
          }
          const fieldsMap = new Map()
          if (variant.kind === 'struct') {
            if (variant.unparseableFields?.length > 0) {
              add(
                file,
                `共享 IPC 枚举 ${eName}::${variant.name} 包含无法解析的字段声明：${variant.unparseableFields.join('; ')}`,
              )
              variantError = true
              continue
            }
            for (const [fName, fDecl] of variant.fields) {
              const qualified = `${eName}::${variant.name}.${fName}`
              const wireKey = fDecl.serde?.fieldRename ?? fName
              if (hasForbiddenChannelIdentifier(fName) || hasForbiddenChannelIdentifier(wireKey)) {
                add(file, `开源 meridian_core::ipc 禁止包含闭源渠道字段 ${qualified}`)
              }
              const serdeProblems = validateSharedIpcFieldSerde(qualified, fDecl, {
                isRequest: isRequestEnum,
                structDerivesSerialize: eSerde.derivesSerialize,
                structDerivesDeserialize: eSerde.derivesDeserialize,
              })
              for (const msg of serdeProblems) add(file, msg)
              if (isBooleanField(wireKey) && !EXACT_RUST_BOOL_TYPE.test(fDecl.type)) {
                add(file, `公开 IPC 布尔字段 ${qualified} 必须使用 bool，当前为 ${fDecl.type}`)
              }
              const expected = rustIpcFieldExpectation(fDecl.type, {
                isRequest: isRequestEnum,
                structDerivesSerialize: eSerde.derivesSerialize,
                structDerivesDeserialize: eSerde.derivesDeserialize,
                serde: fDecl.serde,
              })
              if (expected == null) {
                if (serdeProblems.length === 0) {
                  add(file, `无法将共享 IPC 枚举字段 ${qualified} 的 Rust 类型 ${fDecl.type} 映射到精确 TS 类型`)
                }
                variantError = true
                continue
              }
              if (wireKey === eSerde.tag) {
                add(file, `共享 IPC 枚举 ${eName}::${variant.name} 字段 ${wireKey} 与标签键 tag="${eSerde.tag}" 冲突`)
                variantError = true
                continue
              }
              if (fieldsMap.has(wireKey)) {
                add(file, `共享 IPC 枚举 ${eName}::${variant.name} 存在重复 wire 键 ${wireKey}`)
                variantError = true
                continue
              }
              fieldsMap.set(wireKey, expected)
            }
          }
          rustVariantMap.set(variant.wireName, fieldsMap)
        }
      }
      if (variantError) continue

      if (coreIpcPublicTypes != null) {
        const tsExpr = coreIpcTsTypeAliases.get(eName)
        if (tsExpr == null) {
          add('src/types.ts', `缺少与 meridian_core::ipc::${eName} 对应的 TypeScript type ${eName}`)
          continue
        }
        const tsVariants = parseTsDiscriminatedUnion(tsExpr, eSerde.tag, {
          tsAliases: coreIpcTsTypeAliases,
          tsSource: coreIpcPublicTypes,
          aliasName: eName,
        })
        if (tsVariants == null) {
          add('src/types.ts', `共享 IPC 枚举 ${eName} 必须是精确 tagged union（tag="${eSerde.tag}"），当前为 ${tsExpr}`)
          continue
        }
        const allowBackendOnlyPref = eName === 'PreferenceUpdateRequest' || eName === 'PreferenceInfoResponse'
        const rustTags = [...rustVariantMap.keys()]
        const tsTags = [...tsVariants.keys()]
        const extraTs = tsTags.filter((t) => !rustVariantMap.has(t))
        const missingTs = rustTags.filter(
          (t) => !tsVariants.has(t) && !(allowBackendOnlyPref && CORE_IPC_BACKEND_ONLY_PREFERENCE_KEYS.has(t)),
        )
        if (extraTs.length > 0 || missingTs.length > 0) {
          add(
            'src/types.ts',
            `共享 IPC 枚举 ${eName} 变体集合不一致：extraTS=[${extraTs.join(', ')}] missingTS=[${missingTs.join(', ')}]`,
          )
        }
        for (const [tagVal, tsFields] of tsVariants) {
          const rustFields = rustVariantMap.get(tagVal)
          if (rustFields == null) continue
          const rk = [...rustFields.keys()].sort()
          const tk = [...tsFields.keys()].sort()
          if (rk.join(',') !== tk.join(',')) {
            add(
              'src/types.ts',
              `共享 IPC 枚举 ${eName}[${tagVal}] 字段不一致：Rust=[${rk.join(', ')}] vs TS=[${tk.join(', ')}]`,
            )
            continue
          }
          for (const [fieldKey, expected] of rustFields) {
            const tsDecl = tsFields.get(fieldKey)
            if (tsDecl == null) continue
            if (!expected.optional && tsDecl.optional) {
              add('src/types.ts', `${eName}[${tagVal}].${fieldKey} 必须是 required key`)
            } else if (expected.optional && !tsDecl.optional) {
              add('src/types.ts', `${eName}[${tagVal}].${fieldKey} 必须保持 optional`)
            }
            if (!tsTypeMatchesExpected(tsDecl.type, expected.type)) {
              add(
                'src/types.ts',
                `${eName}[${tagVal}].${fieldKey} 类型不一致：期望 ${expected.type}，当前为 ${tsDecl.type}`,
              )
            }
          }
        }
      }
      continue
    }

    if (eSerde.hasTag || eSerde.hasContent) {
      add(file, `共享 IPC 单元枚举 ${eName} 禁止附加 tag / content 标记`)
      continue
    }

    if (coreIpcPublicTypes != null) {
      const tsExpr = coreIpcTsTypeAliases.get(eName)
      if (tsExpr == null) {
        add('src/types.ts', `缺少与 meridian_core::ipc::${eName} 对应的 TypeScript type ${eName}`)
        continue
      }
      const tsVals = typescriptStringUnionValues(tsExpr)
      const rustVals = enumDecl.variants.map((variant) => variant.wireName)
      if (tsVals == null) {
        add('src/types.ts', `共享 IPC 枚举 ${eName} 必须是精确字符串字面量联合，当前为 ${tsExpr}`)
      } else {
        const allowBackendOnlyPref = eName === 'PreferenceKey'
        const extra = tsVals.filter((v) => !rustVals.includes(v))
        const missing = rustVals.filter(
          (v) => !tsVals.includes(v) && !(allowBackendOnlyPref && CORE_IPC_BACKEND_ONLY_PREFERENCE_KEYS.has(v)),
        )
        if (extra.length > 0 || missing.length > 0 || new Set(tsVals).size !== tsVals.length) {
          add(
            'src/types.ts',
            `共享 IPC 枚举 ${eName} 与 Rust wire 值不一致：Rust=[${rustVals.join(', ')}] vs TS=[${tsVals.join(', ')}]`,
          )
        }
      }
    }
  }

  for (const aliasDecl of rustTypeAliasDeclarations(prodWithLiterals)) {
    if (!aliasDecl.isPublic) continue
    if (hasForbiddenChannelIdentifier(aliasDecl.name)) {
      add(file, `开源 meridian_core::ipc 禁止声明闭源渠道类型别名 ${aliasDecl.name}`)
    }
    if (coreIpcPublicTypes != null) {
      const tsExpr = coreIpcTsTypeAliases.get(aliasDecl.name)
      const expectedTs = rustIpcTypeToExpectedTs(aliasDecl.target)
      if (tsExpr == null) {
        add('src/types.ts', `缺少与 meridian_core::ipc::${aliasDecl.name} 对应的 TypeScript type ${aliasDecl.name}`)
      } else if (expectedTs == null) {
        add(file, `无法将共享 IPC 类型别名 ${aliasDecl.name} = ${aliasDecl.target} 映射到精确 TS 类型`)
      } else if (!tsTypeMatchesExpected(tsExpr, expectedTs)) {
        add(
          'src/types.ts',
          `共享 IPC 类型别名 ${aliasDecl.name} 与 Rust ${aliasDecl.target} 不一致：期望 ${expectedTs}，当前为 ${tsExpr}`,
        )
      }
    }
  }
}
for (const expectedMoneyField of EXPLICIT_CORE_IPC_MONEY_FIELDS) {
  if (!seenExplicitCoreIpcMoneyFields.has(expectedMoneyField)) {
    add('scripts/check-model-contracts.mjs', `显式金额字段清单中的 ${expectedMoneyField} 在 core/src/ipc/ 中未找到`)
  }
}

for (const msg of validatePreferenceKeyConsistency(
  readAt('src-tauri/crates/core/src/ipc/preference.rs'),
  readAt('src-tauri/src/commands/preference.rs'),
)) {
  add('src-tauri/crates/core/src/ipc/preference.rs', msg)
}

const creditsUpdatedExpectedRust = {
  user_id: /^(?:::)?(?:\w+::)*String$/,
  currency: /^(?:::)?(?:\w+::)*String$/,
  sale_balance: /^(?:::)?(?:\w+::)*Decimal$/,
  transaction_id: /^(?:::)?(?:\w+::)*Option<(?:::)?(?:\w+::)*String>$/,
  updated_at: /^i64$/,
}
requireRustFields(eventContractFile, 'CreditsUpdatedEvent', creditsUpdatedExpectedRust)
const creditsUpdatedRustFields =
  eventContractSource == null
    ? null
    : rustStructFields(rustProductionWithLiterals(eventContractSource), 'CreditsUpdatedEvent')
const creditsUpdatedTsDecls =
  appEvents == null ? null : typescriptInterfaceFieldDeclarations(appEvents, 'CreditsUpdatedEvent')
if (creditsUpdatedRustFields != null) {
  const expectedKeys = Object.keys(creditsUpdatedExpectedRust).sort()
  const actualRustKeys = [...creditsUpdatedRustFields.keys()].sort()
  if (actualRustKeys.join(',') !== expectedKeys.join(',')) {
    add(
      eventContractFile,
      `CreditsUpdatedEvent 字段集与硬契约不一致：Rust=[${actualRustKeys.join(', ')}] vs 期望=[${expectedKeys.join(', ')}]`,
    )
  }
  if (creditsUpdatedTsDecls == null) {
    add(appEventFile, '缺少与 Rust CreditsUpdatedEvent 对应的 TypeScript interface CreditsUpdatedEvent')
  } else {
    const actualTsKeys = [...creditsUpdatedTsDecls.keys()].sort()
    if (actualRustKeys.join(',') !== actualTsKeys.join(',')) {
      add(
        appEventFile,
        `CreditsUpdatedEvent 字段与 ${eventContractFile} 不一致：Rust=[${actualRustKeys.join(', ')}] vs TS=[${actualTsKeys.join(', ')}]`,
      )
    }
    for (const [field, rustType] of creditsUpdatedRustFields) {
      const tsDecl = creditsUpdatedTsDecls.get(field)
      if (tsDecl == null) continue
      if (tsDecl.optional) {
        add(appEventFile, `CreditsUpdatedEvent.${field} 必须是 required key`)
      }
      const expectedTs = rustIpcTypeToExpectedTs(rustType)
      if (expectedTs == null) {
        add(eventContractFile, `无法将 CreditsUpdatedEvent.${field} 的 Rust 类型 ${rustType} 映射到精确 TS 类型`)
      } else if (!tsTypeMatchesExpected(tsDecl.type, expectedTs)) {
        add(
          appEventFile,
          `CreditsUpdatedEvent.${field} 类型与 Rust ${rustType} 不一致：期望 ${expectedTs}，当前为 ${tsDecl.type}`,
        )
      }
    }
  }
  const parseCreditsMatch = appEvents?.match(
    /export\s+function\s+parseCreditsUpdatedEvent\b[\s\S]{0,400}?exactObject\s*\(\s*\w+\s*,\s*\[([\s\S]*?)\]/,
  )
  if (!parseCreditsMatch) {
    add(appEventFile, 'parseCreditsUpdatedEvent 必须使用 exactObject 校验精确字段集')
  } else {
    const parserKeys = [...parseCreditsMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()
    if (parserKeys.join(',') !== actualRustKeys.join(',')) {
      add(
        appEventFile,
        `parseCreditsUpdatedEvent exactObject 字段集与 Rust CreditsUpdatedEvent 不一致：Rust=[${actualRustKeys.join(', ')}] vs parser=[${parserKeys.join(', ')}]`,
      )
    }
  }
}
for (const file of ['src/lib/app-event.ts', 'src/lib/chat-stream-event.ts']) {
  const source = readAt(file)
  if (source == null) continue
  for (const match of source.matchAll(/(?:exactObject|requireShape)\s*\([\s\S]{0,240}?\[([\s\S]*?)\]/g)) {
    for (const keyMatch of match[1].matchAll(/['"]([a-z]+[A-Z][a-zA-Z0-9]*)['"]/g)) {
      add(file, `一方事件 wire key 必须使用 snake_case，禁止 camelCase 字段 ${keyMatch[1]}`)
    }
  }
  for (const match of source.matchAll(/export\s+interface\s+(\w+Event)\s*\{([\s\S]*?)\n\}/g)) {
    for (const fieldMatch of match[2].matchAll(/^\s*(?:readonly\s+)?([a-z]+[A-Z][a-zA-Z0-9]*)\??\s*:/gm)) {
      add(file, `一方事件接口 ${match[1]}.${fieldMatch[1]} 必须使用 snake_case`)
    }
  }
}

const wireParity = checkIpcWireParity({ readAt, filesUnder })
for (const problem of wireParity.problems) problems.push(problem)

if (problems.length > 0) {
  console.error(`✗ 模型/DTO 硬性标准检查失败（${STAGED ? '暂存区' : '工作树'}），共 ${problems.length} 处：\n`)
  for (const problem of problems) console.error(`  · ${problem}`)
  process.exit(1)
}

console.log(
  `✓ 模型/DTO 硬性标准通过（${STAGED ? '暂存区' : '工作树'}）：严格 DTO / 分层命名 / typed JSON / Decimal money / exact response / IPC wire parity (${wireParity.stats.commands} commands, ${wireParity.stats.structs} structs, ${wireParity.stats.enums} enums)`,
)
