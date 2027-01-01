/** Small, dependency-free syntax helpers used by the model contract guard. */
import { blank, functions, lineOf, matching, useAliases } from './transaction-graph-lib.mjs'

function blockAfter(source, declaration) {
  const match = declaration.exec(source)
  if (!match) return null
  const open = source.indexOf('{', match.index + match[0].length - 1)
  if (open < 0) return null

  let depth = 0
  let quote = null
  let escaped = false
  let lineComment = false
  let blockComment = false
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    const next = source[index + 1]
    if (lineComment) {
      if (char === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false
        index += 1
      }
      continue
    }
    if (quote != null) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = null
      continue
    }
    if (char === '/' && next === '/') {
      lineComment = true
      index += 1
      continue
    }
    if (char === '/' && next === '*') {
      blockComment = true
      index += 1
      continue
    }
    const singleQuoteClosesOnLine =
      char === "'" && source.slice(index + 1, source.indexOf('\n', index + 1)).includes("'")
    if (char === '"' || char === '`' || singleQuoteClosesOnLine) {
      quote = char
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index)
    }
  }
  return null
}

export function rustStructBody(source, name) {
  return blockAfter(source, new RegExp(`^[ \\t]*(?:pub(?:\\([^)]*\\))?\\s+)?struct\\s+${name}\\b[^\\{]*\\{`, 'm'))
}

export function rustStructFields(source, name) {
  const declarations = rustStructFieldDeclarations(source, name)
  if (declarations == null) return null
  return new Map([...declarations].map(([field, decl]) => [field, decl.type]))
}

function stripRustComments(source) {
  let out = ''
  let i = 0
  let inStr = false
  while (i < source.length) {
    if (!inStr && source[i] === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (!inStr && source[i] === '/' && source[i + 1] === '*') {
      let depth = 1
      i += 2
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1
          i += 2
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
      continue
    }
    if (!inStr && source[i] === '"') {
      inStr = true
      out += source[i]
      i += 1
      continue
    }
    if (inStr) {
      if (source[i] === '\\' && i + 1 < source.length) {
        out += source[i] + source[i + 1]
        i += 2
        continue
      }
      if (source[i] === '"') inStr = false
      out += source[i]
      i += 1
      continue
    }
    out += source[i]
    i += 1
  }
  return out
}

function serdeFnMatches(fnPath, name) {
  if (typeof fnPath !== 'string') return false
  return new RegExp(`^(?:::)?(?:\\w+::)*${name}$`).test(fnPath.trim())
}

/**
 * Parse every `#[serde(...)]` attribute on a Rust struct or field into
 * structured flags (quote- and paren-aware, supporting multiple `#[serde(...)]`
 * attributes on the same item).
 */
export function parseRustSerdeFieldAttributes(attributes) {
  const result = {
    hasDefault: false,
    hasBareDefault: false,
    hasCustomDefault: false,
    hasFieldRename: false,
    hasAlias: false,
    hasSkip: false,
    hasSkipSerializing: false,
    hasSkipSerializingIf: false,
    skipSerializingIf: null,
    hasSkipDeserializing: false,
    hasDeserializeWith: false,
    deserializeWith: null,
    hasSerializeWith: false,
    serializeWith: null,
    isDoubleOptionDeserializer: false,
    isPatchNullableDeserializer: false,
    isRequiredNullableDeserializer: false,
    hasWith: false,
    hasFlatten: false,
  }
  if (!attributes) return result

  const clean = stripRustComments(attributes)
  const serdePattern = /#\s*\[\s*serde\s*\(/g
  let match
  while ((match = serdePattern.exec(clean)) != null) {
    let depth = 1
    let inStr = false
    let i = match.index + match[0].length
    const start = i
    while (i < clean.length && depth > 0) {
      const ch = clean[i]
      if (inStr) {
        if (ch === '\\') i += 2
        else {
          if (ch === '"') inStr = false
          i += 1
        }
        continue
      }
      if (ch === '"') {
        inStr = true
        i += 1
        continue
      }
      if (ch === '(') depth += 1
      else if (ch === ')') depth -= 1
      i += 1
    }
    if (depth !== 0) continue
    const inner = clean.slice(start, i - 1)
    for (const rawItem of splitTopLevelType(inner, ',')) {
      const item = rawItem.trim()
      if (!item) continue
      if (/^default$/.test(item)) {
        result.hasBareDefault = true
        result.hasDefault = true
      } else if (/^default\s*=[\s\S]*$/.test(item)) {
        result.hasCustomDefault = true
        result.hasDefault = true
      } else if (/^rename(?:\s*=|\s*\()/.test(item)) {
        result.hasFieldRename = true
      } else if (/^alias\s*=/.test(item)) {
        result.hasAlias = true
      } else if (/^skip$/.test(item)) {
        result.hasSkip = true
      } else if (/^skip_serializing$/.test(item)) {
        result.hasSkipSerializing = true
      } else if (/^skip_serializing_if\s*=/.test(item)) {
        result.hasSkipSerializingIf = true
        const val = item.match(/^skip_serializing_if\s*=\s*"([^"]*)"$/)
        if (val) result.skipSerializingIf = val[1].trim()
      } else if (/^skip_deserializing$/.test(item)) {
        result.hasSkipDeserializing = true
      } else if (/^deserialize_with\s*=/.test(item)) {
        result.hasDeserializeWith = true
        const val = item.match(/^deserialize_with\s*=\s*"([^"]*)"$/)
        if (val) result.deserializeWith = val[1].trim()
      } else if (/^serialize_with\s*=/.test(item)) {
        result.hasSerializeWith = true
        const val = item.match(/^serialize_with\s*=\s*"([^"]*)"$/)
        if (val) result.serializeWith = val[1].trim()
      } else if (/^with\s*=/.test(item)) {
        result.hasWith = true
      } else if (/^flatten$/.test(item)) {
        result.hasFlatten = true
      }
    }
    serdePattern.lastIndex = i
  }

  result.isDoubleOptionDeserializer = serdeFnMatches(result.deserializeWith, 'double_option')
  result.isPatchNullableDeserializer = serdeFnMatches(result.deserializeWith, 'patch_nullable')
  result.isRequiredNullableDeserializer = serdeFnMatches(result.deserializeWith, 'deserialize_required_nullable')
  return result
}

export function rustStructFieldDeclarations(source, name) {
  const body = rustStructBody(source, name)
  if (body == null) return null
  const fields = new Map()
  for (const rawItem of splitTopLevelType(stripRustComments(body), ',')) {
    const item = rawItem.trim()
    if (!item) continue
    // Split leading `#[...]` attribute lines from `pub field: Type`
    let idx = 0
    while (idx < item.length) {
      while (idx < item.length && /\s/.test(item[idx])) idx += 1
      if (item[idx] === '#' && item[idx + 1] === '[') {
        let depth = 0
        let inStr = false
        let j = idx + 1
        while (j < item.length) {
          const ch = item[j]
          if (inStr) {
            if (ch === '\\') j += 2
            else {
              if (ch === '"') inStr = false
              j += 1
            }
            continue
          }
          if (ch === '"') {
            inStr = true
            j += 1
            continue
          }
          if (ch === '[') depth += 1
          else if (ch === ']') {
            depth -= 1
            if (depth === 0) {
              j += 1
              break
            }
          }
          j += 1
        }
        idx = j
        continue
      }
      break
    }
    const attributes = item.slice(0, idx)
    const rest = item.slice(idx).trim()
    const fm = rest.match(/^(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:\s*([\s\S]+)$/)
    if (!fm) continue
    const fieldName = fm[1]
    const fieldType = fm[2].replace(/\s+/g, ' ').trim()
    const serde = parseRustSerdeFieldAttributes(attributes)
    fields.set(fieldName, {
      attributes,
      type: fieldType,
      serde,
      hasDefault: serde.hasDefault,
      hasFieldRename: serde.hasFieldRename,
      hasRequiredNullableAttr: serde.isRequiredNullableDeserializer,
      hasDoubleOptionAttr: serde.isDoubleOptionDeserializer,
      hasPatchNullableAttr: serde.isPatchNullableDeserializer,
    })
  }
  return fields
}

export function typescriptInterfaceBody(source, name) {
  return blockAfter(source, new RegExp(`export\\s+interface\\s+${name}\\b[^\\{]*\\{`, 'm'))
}

export function typescriptInterfaceFields(source, name) {
  const declarations = typescriptInterfaceFieldDeclarations(source, name)
  if (declarations == null) return null
  return new Map([...declarations].map(([field, declaration]) => [field, declaration.type]))
}

export function typescriptInterfaceFieldDeclarations(source, name) {
  const body = typescriptInterfaceBody(source, name)
  if (body == null) return null
  const fields = new Map()
  for (const match of body.matchAll(/^\s*(?:readonly\s+)?(\w+)(\?)?\s*:\s*([^;\r\n]+);?\s*$/gm)) {
    fields.set(match[1], {
      optional: match[2] === '?',
      type: match[3].replace(/\s+/g, ' ').trim(),
    })
  }
  return fields
}

export function rustStructDeclarations(source) {
  const declarations = []
  const pattern = /^[ \t]*((?:#\[[^\]]*\][ \t]*(?:\r?\n[ \t]*)?)*)(pub(?:\([^)]*\))?\s+)?struct\s+(\w+)\b/gm
  for (const match of source.matchAll(pattern)) {
    declarations.push({ attributes: match[1], isPublic: match[2] != null, name: match[3] })
  }
  return declarations
}

function splitTopLevelParameters(source) {
  const parameters = []
  let start = 0
  let angle = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '<') angle += 1
    else if (char === '>') angle = Math.max(0, angle - 1)
    else if (char === '(') paren += 1
    else if (char === ')') paren = Math.max(0, paren - 1)
    else if (char === '[') bracket += 1
    else if (char === ']') bracket = Math.max(0, bracket - 1)
    else if (char === '{') brace += 1
    else if (char === '}') brace = Math.max(0, brace - 1)
    else if (char === ',' && angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
      parameters.push(source.slice(start, index))
      start = index + 1
    }
  }
  parameters.push(source.slice(start))
  return parameters
}

export function rustTauriCommandDeclarations(source) {
  const declarations = []
  // Instrumentation attributes can be verbose (the chat command records a
  // dozen named fields) and sit between `tauri::command` and `fn`. Keep the
  // scan bounded, but large enough that a legitimate annotated command is not
  // silently absent from every contract rule.
  const pattern = /#\[tauri::command\][\s\S]{0,2000}?\b(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*\(([\s\S]*?)\)\s*->/g
  for (const match of source.matchAll(pattern)) {
    const parameters = []
    for (const raw of splitTopLevelParameters(match[2])) {
      const parameter = raw.trim().match(/^(\w+)\s*:\s*([\s\S]+)$/)
      if (parameter) parameters.push({ name: parameter[1], type: parameter[2].replace(/\s+/g, ' ').trim() })
    }
    declarations.push({ name: match[1], parameters })
  }
  return declarations
}

/**
 * A duration or a tally, which is never an amount of money however the rest of
 * the name reads. `balance_interval_minutes` is how often to ask an upstream
 * for a balance; `baseline_windows` is a count of time windows. Without this
 * the money rule forces those to be renamed away from the word the domain
 * actually uses, which costs clarity to satisfy a heuristic.
 */
const UNIT_SUFFIX = /_(?:ms|secs|seconds|minutes|hours|days|tokens|count|windows|messages)$/

export function isMoneyLeafField(name) {
  if (name === 'balance') return false // provider catalog capability, not an amount
  // A flag is not an amount. `balance_watch_enabled` says whether to look, and
  // the value it eventually reports is a separate Decimal field.
  if (isBooleanField(name)) return false
  if (UNIT_SUFFIX.test(name)) return false
  return /(?:^|_)(?:price|cost|balance|amount)(?:_|$)/.test(name)
}

export function isBooleanField(name) {
  return (
    /^(?:is|has|can|supports)_/.test(name) ||
    /_enabled$/.test(name) ||
    ['accept_edits', 'fast_mode', 'opted_out', 'retry_without_sandbox', 'truncated'].includes(name)
  )
}

/**
 * Split a snake_case, camelCase, PascalCase, or SCREAMING_SNAKE_CASE identifier
 * into lowercase word tokens in linear O(n) time (no backtracking regexes).
 */
export function tokenizeIdentifier(name) {
  const tokens = []
  let current = ''
  for (let i = 0; i < name.length; i += 1) {
    const ch = name[i]
    const isUpper = ch >= 'A' && ch <= 'Z'
    const isLower = ch >= 'a' && ch <= 'z'
    const isDigit = ch >= '0' && ch <= '9'
    if (!isUpper && !isLower && !isDigit) {
      if (current) {
        tokens.push(current.toLowerCase())
        current = ''
      }
      continue
    }
    if (isUpper && current.length > 0) {
      const prev = current[current.length - 1]
      const prevIsUpper = prev >= 'A' && prev <= 'Z'
      const next = name[i + 1] ?? ''
      const nextIsLower = next >= 'a' && next <= 'z'
      if (!prevIsUpper || nextIsLower) {
        tokens.push(current.toLowerCase())
        current = ''
      }
    }
    current += ch
  }
  if (current) tokens.push(current.toLowerCase())
  return tokens
}

/**
 * Return true when an identifier (field, struct, enum, variant, or type alias)
 * carries a closed-source channel adapter token such as `onebot`, `OneBot`,
 * `qq`, or `voice_corpus`.
 */
export function hasForbiddenChannelIdentifier(name) {
  const tokens = tokenizeIdentifier(name)
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === 'onebot' || tokens[i] === 'qq') return true
    if (tokens[i] === 'one' && tokens[i + 1] === 'bot') return true
    if (tokens[i] === 'voice' && tokens[i + 1] === 'corpus') return true
  }
  return false
}

export function splitTopLevelType(expr, separator) {
  let input = expr.trim()
  if (!input) return []
  if (separator === '|' && input.startsWith('|')) {
    // Allow Prettier-style leading `|` on multiline TS unions, stripping only
    // that single leading delimiter so `| | 'a'` still produces an empty branch.
    input = input.slice(1)
  }
  const parts = []
  let current = ''
  let depth = 0
  let quote = null
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quote != null) {
      current += ch
      if (ch === '\\' && i + 1 < input.length) {
        i += 1
        current += input[i]
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '<' || ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === '>' || ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    if (ch === separator && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (separator === '|' || current.trim().length > 0) {
    parts.push(current.trim())
  }
  return parts
}

function unwrapRustGeneric(type, wrapperName) {
  const prefix = `${wrapperName}<`
  if (!type.startsWith(prefix) || !type.endsWith('>')) return null
  let depth = 0
  for (let i = wrapperName.length; i < type.length; i += 1) {
    const ch = type[i]
    if (ch === '<') depth += 1
    else if (ch === '>') {
      depth -= 1
      if (depth === 0) {
        return i === type.length - 1 ? type.slice(prefix.length, -1).trim() : null
      }
    }
  }
  return null
}

export function stripRustModulePath(type) {
  const trimmed = type.trim()
  let start = trimmed.startsWith('::') ? 2 : 0
  while (start < trimmed.length) {
    let i = start
    while (i < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[i])) i += 1
    if (i > start && trimmed[i] === ':' && trimmed[i + 1] === ':') {
      start = i + 2
      continue
    }
    break
  }
  return trimmed.slice(start)
}

/**
 * Validate field-level `#[serde(...)]` attributes against the Rust type shape
 * for shared `meridian_core::ipc` structs. Fails closed on:
 * - unsupported `rename` / `alias` / `flatten` / `with`
 * - three-state `Option<Option<T>>` (`double_option`) or
 *   `Option<RequiredNullable<T>>` (`patch_nullable`) missing `default` or
 *   mismatched deserializer / type shape
 * - required or required-nullable fields carrying `#[serde(default)]`
 * - required / response fields carrying `skip`, `skip_serializing`, or
 *   `skip_serializing_if`
 */
export function validateSharedIpcFieldSerde(
  qualified,
  fieldDecl,
  {
    isRequest = false,
    structDerivesSerialize = !isRequest,
    structDerivesDeserialize = isRequest,
    isOverrideStruct = false,
  } = {},
) {
  const problems = []
  const normalized = stripRustModulePath((fieldDecl.type ?? '').replace(/\s+/g, ' ').trim())
  const serde = fieldDecl.serde ?? parseRustSerdeFieldAttributes(fieldDecl.attributes ?? '')

  if (serde.hasFieldRename) {
    problems.push(`共享 IPC 字段 ${qualified} 使用了 serde(rename)，当前守卫不支持`)
  }
  if (serde.hasAlias) {
    problems.push(`共享 IPC 字段 ${qualified} 使用了 serde(alias)，当前守卫不支持`)
  }
  if (serde.hasFlatten) {
    problems.push(`共享 IPC 字段 ${qualified} 使用了 serde(flatten)，当前守卫不支持`)
  }
  if (serde.hasWith) {
    problems.push(`共享 IPC 字段 ${qualified} 使用了 serde(with)，当前守卫不支持`)
  }
  if (serde.hasSerializeWith) {
    problems.push(`共享 IPC 字段 ${qualified} 使用了 serde(serialize_with)，当前守卫不支持`)
  }

  const overrideInner = unwrapRustGeneric(normalized, 'OverrideField')
  if (overrideInner != null) {
    if (!isOverrideStruct) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用了 OverrideField<T>，但所在结构体不是合法的全 OverrideField 补丁对象（必须全部字段为 OverrideField 且带裸 #[serde(default, deny_unknown_fields)]）`,
      )
    }
    if (serde.hasDefault) {
      problems.push(
        `共享 IPC 覆盖字段 ${qualified} 禁止字段级 serde(default)（应由结构体级裸 #[serde(default)] 统一提供）`,
      )
    }
    if (serde.hasSkip || serde.hasSkipSerializing || serde.hasSkipDeserializing) {
      problems.push(`共享 IPC 覆盖字段 ${qualified} 禁止使用 serde(skip / skip_serializing / skip_deserializing)`)
    }
    if (serde.hasDeserializeWith) {
      problems.push(`共享 IPC 覆盖字段 ${qualified} 禁止使用自定义 serde(deserialize_with)`)
    }
    if (
      structDerivesSerialize &&
      (!serde.hasSkipSerializingIf || !serdeFnMatches(serde.skipSerializingIf, 'is_unset'))
    ) {
      problems.push(`共享 IPC 覆盖字段 ${qualified} 可序列化，必须声明 skip_serializing_if = "OverrideField::is_unset"`)
    }
    return problems
  }

  const optInner = unwrapRustGeneric(normalized, 'Option')
  const normOptInner = optInner == null ? null : stripRustModulePath(optInner)
  const isNestedOption = normOptInner != null && unwrapRustGeneric(normOptInner, 'Option') != null
  const isOptionRequiredNullable = normOptInner != null && unwrapRustGeneric(normOptInner, 'RequiredNullable') != null
  const isTopRequiredNullable = unwrapRustGeneric(normalized, 'RequiredNullable') != null

  // R1 / R5 / R6: Three-state `Option<Option<T>>` / `double_option` requires BOTH exact type shape,
  // bare `#[serde(default)]` (never custom `default = "..."`), and `skip_serializing_if = "Option::is_none"`
  // whenever the struct derives `Serialize`.
  if (isNestedOption || serde.isDoubleOptionDeserializer) {
    if (!isRequest) {
      problems.push(`共享 IPC 字段 ${qualified} 是三态更新字段，不能用于响应结构`)
    }
    if (!isNestedOption) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用了 double_option，但 Rust 类型不是 Option<Option<T>>（当前为 ${fieldDecl.type}）`,
      )
    }
    if (!serde.isDoubleOptionDeserializer) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<Option<T>> 三态类型，必须声明 deserialize_with = "double_option"`,
      )
    }
    if (serde.hasCustomDefault) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<Option<T>> 三态类型，只允许裸 #[serde(default)]，禁止自定义 default = "..."`,
      )
    } else if (!serde.hasBareDefault) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<Option<T>> 三态类型，必须声明 #[serde(default, deserialize_with = "double_option")]`,
      )
    }
    if (
      structDerivesSerialize &&
      (!serde.hasSkipSerializingIf || !serdeFnMatches(serde.skipSerializingIf, 'is_none'))
    ) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 double_option 且可序列化，必须同时声明 skip_serializing_if = "Option::is_none"`,
      )
    }
  }

  // R1 / R5: Three-state `Option<RequiredNullable<T>>` / `patch_nullable` requires BOTH exact type shape,
  // bare `#[serde(default)]` (never custom `default = "..."`), and `skip_serializing_if = "Option::is_none"`
  // when serializable.
  if (isOptionRequiredNullable || serde.isPatchNullableDeserializer) {
    if (!isRequest) {
      problems.push(`共享 IPC 字段 ${qualified} 是三态更新字段，不能用于响应结构`)
    }
    if (!isOptionRequiredNullable) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用了 patch_nullable，但 Rust 类型不是 Option<RequiredNullable<T>>（当前为 ${fieldDecl.type}）`,
      )
    }
    if (!serde.isPatchNullableDeserializer) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<RequiredNullable<T>> 三态类型，必须声明 deserialize_with = "patch_nullable"`,
      )
    }
    if (serde.hasCustomDefault) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<RequiredNullable<T>> 三态类型，只允许裸 #[serde(default)]，禁止自定义 default = "..."`,
      )
    } else if (!serde.hasBareDefault) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 Option<RequiredNullable<T>> 三态类型，必须声明 #[serde(default, ...)] 搭配 patch_nullable`,
      )
    }
    if (
      structDerivesSerialize &&
      (!serde.hasSkipSerializingIf || !serdeFnMatches(serde.skipSerializingIf, 'is_none'))
    ) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用 patch_nullable 且可序列化，必须同时声明 skip_serializing_if = "Option::is_none"`,
      )
    }
  }

  // R2 / R5: Required-null and required fields must never allow omitted keys via `serde(default)`,
  // and custom `default = "..."` is rejected on all shared IPC fields.
  if (serde.isRequiredNullableDeserializer) {
    if (optInner == null || isNestedOption || isOptionRequiredNullable) {
      problems.push(
        `共享 IPC 字段 ${qualified} 使用了 deserialize_required_nullable，但 Rust 类型不是单层 Option<T>（当前为 ${fieldDecl.type}）`,
      )
    }
    if (serde.hasDefault) {
      problems.push(`共享 IPC 字段 ${qualified} 是必填可空字段，禁止使用 serde(default)（会允许缺键）`)
    }
  } else if (isTopRequiredNullable && serde.hasDefault) {
    problems.push(`共享 IPC 字段 ${qualified} 是必填可空字段，禁止使用 serde(default)（会允许缺键）`)
  } else if (serde.hasDefault && !isNestedOption && !isOptionRequiredNullable && !(isRequest && optInner != null)) {
    problems.push(`共享 IPC 必填字段 ${qualified} 禁止使用 serde(default)（会允许缺键）`)
  } else if (serde.hasCustomDefault && !isNestedOption && !isOptionRequiredNullable) {
    problems.push(`共享 IPC 字段 ${qualified} 禁止使用自定义 serde(default = "...")`)
  }

  // R7: Shared Response structs that also derive `Deserialize` must annotate single-layer
  // `Option<T>` fields with `deserialize_required_nullable` so omitted keys are rejected.
  if (
    !isRequest &&
    structDerivesDeserialize &&
    optInner != null &&
    !isNestedOption &&
    !isOptionRequiredNullable &&
    !serde.isRequiredNullableDeserializer
  ) {
    problems.push(
      `共享 IPC 可反序列化响应字段 ${qualified} 使用 Option<T> 对应必填可空键，必须声明 #[serde(deserialize_with = "deserialize_required_nullable")]`,
    )
  }

  if ((isRequest || structDerivesDeserialize) && (serde.hasSkip || serde.hasSkipDeserializing)) {
    problems.push(`共享 IPC 字段 ${qualified} 禁止使用 serde(skip / skip_deserializing)`)
  }

  // R4: Required response/serializable fields must never omit keys via skip / skip_serializing / skip_serializing_if.
  const isOptionalRequestPatch =
    isRequest &&
    (isNestedOption || isOptionRequiredNullable || (optInner != null && !serde.isRequiredNullableDeserializer))
  if (!isOptionalRequestPatch) {
    if (serde.hasSkip) {
      problems.push(`共享 IPC 必填字段 ${qualified} 禁止使用 serde(skip)，必填键必须始终序列化`)
    }
    if (serde.hasSkipSerializing) {
      problems.push(`共享 IPC 必填字段 ${qualified} 禁止使用 serde(skip_serializing)，必填键必须始终序列化`)
    }
    if (serde.hasSkipSerializingIf) {
      problems.push(`共享 IPC 必填字段 ${qualified} 禁止使用 serde(skip_serializing_if)，必填键必须始终序列化`)
    }
  } else {
    if (serde.hasSkip) {
      problems.push(`共享 IPC 字段 ${qualified} 禁止使用 serde(skip)`)
    }
    if (serde.hasSkipSerializing) {
      problems.push(`共享 IPC 字段 ${qualified} 禁止使用 serde(skip_serializing)`)
    }
    if (serde.hasSkipSerializingIf && !serdeFnMatches(serde.skipSerializingIf, 'is_none')) {
      problems.push(
        `共享 IPC 可选更新字段 ${qualified} 的 skip_serializing_if 只能使用 Option::is_none（当前为 ${serde.skipSerializingIf ?? 'unknown'}）`,
      )
    }
  }

  return problems
}

/**
 * Resolve a Rust shared-IPC struct field type (taking into account whether it
 * lives on a Request vs Response and its parsed serde attributes) into its
 * exact expected TypeScript wire type and optionality. Fails closed (`null`)
 * whenever three-state or required-nullable type shapes disagree with their
 * required serde attributes.
 */
export function rustIpcFieldExpectation(
  rustType,
  {
    isRequest = false,
    structDerivesSerialize = !isRequest,
    structDerivesDeserialize = isRequest,
    isOverrideStruct = false,
    hasDefault = false,
    hasBareDefault = hasDefault,
    hasCustomDefault = false,
    hasRequiredNullableAttr = false,
    hasDoubleOptionAttr = false,
    hasPatchNullableAttr = false,
    serde = null,
  } = {},
) {
  const effectiveDefault = serde?.hasDefault ?? (hasBareDefault || hasCustomDefault)
  const effectiveBareDefault =
    serde != null ? serde.hasBareDefault && !serde.hasCustomDefault : hasBareDefault && !hasCustomDefault
  const effectiveCustomDefault = serde?.hasCustomDefault ?? hasCustomDefault
  const effectiveSkipIsNone =
    serde != null ? serde.hasSkipSerializingIf && serdeFnMatches(serde.skipSerializingIf, 'is_none') : false
  const effectiveSkipIsUnset =
    serde != null ? serde.hasSkipSerializingIf && serdeFnMatches(serde.skipSerializingIf, 'is_unset') : false
  const effectiveReqNull = serde?.isRequiredNullableDeserializer ?? hasRequiredNullableAttr
  const effectiveDoubleOpt = serde?.isDoubleOptionDeserializer ?? hasDoubleOptionAttr
  const effectivePatchNull = serde?.isPatchNullableDeserializer ?? hasPatchNullableAttr

  if (effectiveCustomDefault || serde?.hasSerializeWith) return null

  const normalized = stripRustModulePath(rustType.replace(/\s+/g, ' ').trim())
  if (!normalized) return null

  const overrideInner = unwrapRustGeneric(normalized, 'OverrideField')
  if (overrideInner != null) {
    if (!isOverrideStruct || effectiveDefault || serde?.hasDeserializeWith || serde?.hasSerializeWith) return null
    if (structDerivesSerialize && !effectiveSkipIsUnset) return null
    const normInner = stripRustModulePath(overrideInner)
    const optInside = unwrapRustGeneric(normInner, 'Option')
    if (optInside != null) {
      const mapped = rustIpcTypeToExpectedTs(optInside)
      return mapped == null ? null : { optional: true, type: `${mapped} | null`, nullable: true }
    }
    const mapped = rustIpcTypeToExpectedTs(normInner)
    return mapped == null ? null : { optional: true, type: mapped, nullable: false }
  }

  const optInner = unwrapRustGeneric(normalized, 'Option')
  if (optInner != null) {
    const normInner = stripRustModulePath(optInner)
    const reqNullInside = unwrapRustGeneric(normInner, 'RequiredNullable')
    if (reqNullInside != null || effectivePatchNull) {
      if (!isRequest || reqNullInside == null || !effectivePatchNull || !effectiveBareDefault) return null
      if (structDerivesSerialize && !effectiveSkipIsNone) return null
      const mapped = rustIpcTypeToExpectedTs(reqNullInside)
      return mapped == null ? null : { optional: true, type: `${mapped} | null`, nullable: true }
    }
    const nestedOpt = unwrapRustGeneric(normInner, 'Option')
    if (nestedOpt != null || effectiveDoubleOpt) {
      if (!isRequest || nestedOpt == null || !effectiveDoubleOpt || !effectiveBareDefault) return null
      if (structDerivesSerialize && !effectiveSkipIsNone) return null
      const mapped = rustIpcTypeToExpectedTs(nestedOpt)
      return mapped == null ? null : { optional: true, type: `${mapped} | null`, nullable: true }
    }
    if (effectiveReqNull) {
      if (effectiveDefault) return null
      const mapped = rustIpcTypeToExpectedTs(normInner)
      return mapped == null ? null : { optional: false, type: `${mapped} | null`, nullable: true }
    }
    if (isRequest) {
      const mapped = rustIpcTypeToExpectedTs(normInner)
      return mapped == null ? null : { optional: true, type: mapped, nullable: false }
    }
    if (effectiveDefault || structDerivesDeserialize) return null
    const mapped = rustIpcTypeToExpectedTs(normInner)
    return mapped == null ? null : { optional: false, type: `${mapped} | null`, nullable: true }
  }

  if (effectiveDoubleOpt || effectivePatchNull || effectiveReqNull) return null

  const reqNullInner = unwrapRustGeneric(normalized, 'RequiredNullable')
  if (reqNullInner != null) {
    if (effectiveDefault) return null
    const mapped = rustIpcTypeToExpectedTs(reqNullInner)
    return mapped == null ? null : { optional: false, type: `${mapped} | null`, nullable: true }
  }

  if (effectiveDefault) return null
  const mapped = rustIpcTypeToExpectedTs(normalized)
  return mapped == null ? null : { optional: false, type: mapped, nullable: false }
}

/**
 * Map a Rust shared-IPC type expression to its exact expected TypeScript wire type.
 * Returns `null` if the Rust type cannot be mapped cleanly.
 */
export function rustIpcTypeToExpectedTs(rustType) {
  const normalized = stripRustModulePath(rustType.replace(/\s+/g, ' ').trim())
  if (!normalized) return null

  const optInner = unwrapRustGeneric(normalized, 'Option')
  if (optInner != null) {
    const normInner = stripRustModulePath(optInner)
    const reqNullInside = unwrapRustGeneric(normInner, 'RequiredNullable')
    const nestedOpt = unwrapRustGeneric(normInner, 'Option')
    const mapped = rustIpcTypeToExpectedTs(reqNullInside ?? nestedOpt ?? normInner)
    if (mapped == null) return null
    return `${mapped} | null`
  }

  const reqNullInner = unwrapRustGeneric(normalized, 'RequiredNullable')
  if (reqNullInner != null) {
    const mapped = rustIpcTypeToExpectedTs(reqNullInner)
    if (mapped == null) return null
    return `${mapped} | null`
  }

  const vecInner = unwrapRustGeneric(normalized, 'Vec')
  if (vecInner != null) {
    const mapped = rustIpcTypeToExpectedTs(vecInner)
    if (mapped == null) return null
    return splitTopLevelType(mapped, '|').length > 1 ? `(${mapped})[]` : `${mapped}[]`
  }

  const mapInner = unwrapRustGeneric(normalized, 'BTreeMap') ?? unwrapRustGeneric(normalized, 'HashMap')
  if (mapInner != null) {
    const args = splitTopLevelType(mapInner, ',')
    if (args.length !== 2) return null
    const valueTs = rustIpcTypeToExpectedTs(args[1])
    if (valueTs == null) return null
    if (stripRustModulePath(args[0]) === 'String') {
      return `Record<string, ${valueTs}>`
    }
    const keyTs = rustIpcTypeToExpectedTs(args[0])
    if (keyTs == null || !/^[A-Z][A-Za-z0-9_]*$/.test(keyTs)) return null
    return `Partial<Record<${keyTs}, ${valueTs}>>`
  }

  if (normalized === 'String') return 'string'
  if (normalized === 'bool') return 'boolean'
  if (/^(?:[iu](?:8|16|32|64|size)|f(?:32|64))$/.test(normalized)) return 'number'
  if (normalized === 'Decimal') return 'DecimalString'
  if (normalized === 'I64String') return 'I64String'
  if (normalized === 'Value') return 'unknown'
  if (normalized === 'ApiFormat') return 'ProviderApiFormat'
  if (normalized === 'CredentialKind') return 'ProviderCredentialKind'
  if (normalized === 'TransportProfile') return 'ProviderTransportProfile'
  if (/^[A-Z][A-Za-z0-9_]*$/.test(normalized)) return normalized
  return null
}

/**
 * Exact set-wise comparison of top-level TypeScript union branches (rejecting
 * widened unions like `DecimalString | number`, dropped `| null`, empty
 * branches like `'a' | | 'b'`, or duplicates).
 */
export function tsTypeMatchesExpected(actualTs, expectedTs) {
  const actualParts = splitTopLevelType(actualTs, '|').map((part) => part.replace(/\s+/g, ' ').trim())
  const expectedParts = splitTopLevelType(expectedTs, '|').map((part) => part.replace(/\s+/g, ' ').trim())
  if (actualParts.length === 0 || actualParts.some((part) => part === '')) return false
  if (actualParts.length !== expectedParts.length) return false
  if (new Set(actualParts).size !== actualParts.length) return false
  const allowJsonValueForUnknown = expectedParts.includes('unknown') && !expectedParts.includes('JsonValue')
  const normalizedActual = allowJsonValueForUnknown
    ? actualParts.map((part) => (part === 'JsonValue' ? 'unknown' : part))
    : actualParts
  const sortedActual = [...normalizedActual].sort()
  const sortedExpected = [...expectedParts].sort()
  return sortedActual.every((part, index) => part === sortedExpected[index])
}

function convertEnumCase(name, mode) {
  if (!mode) return name
  const words = tokenizeIdentifier(name)
  if (mode === 'snake_case') return words.join('_')
  if (mode === 'SCREAMING_SNAKE_CASE') return words.map((w) => w.toUpperCase()).join('_')
  if (mode === 'kebab-case') return words.join('-')
  if (mode === 'lowercase') return name.toLowerCase()
  if (mode === 'camelCase') return name[0].toLowerCase() + name.slice(1)
  return name
}

export function rustEnumDeclarations(source) {
  const declarations = []
  const pattern = /^[ \t]*((?:#\[[^\]]*\][ \t]*(?:\r?\n[ \t]*)?)*)(pub(?:\([^)]*\))?\s+)?enum\s+(\w+)\b/gm
  for (const match of source.matchAll(pattern)) {
    const attributes = match[1]
    const isPublic = match[2] != null
    const name = match[3]
    const body = blockAfter(source.slice(match.index), new RegExp(`\\benum\\s+${name}\\b[^\\{]*\\{`))
    if (body == null) continue
    const renameAll = attributes.match(/rename_all\s*=\s*"([^"]+)"/)?.[1] ?? null
    const variants = []
    for (const rawItem of splitTopLevelType(stripRustComments(body), ',')) {
      const item = rawItem.trim()
      if (!item) continue
      const vm = item.match(/^((?:#\[[^\]]*\]\s*)*)([A-Z]\w*)\b([\s\S]*)$/)
      if (!vm) continue
      const [, vAttrs, vName, trailing] = vm
      const rest = trailing.trim()
      const hasData = rest.startsWith('(') || rest.startsWith('{')
      const explicitRename = vAttrs.match(/rename\s*=\s*"([^"]+)"/)?.[1] ?? null
      variants.push({ name: vName, wireName: explicitRename ?? convertEnumCase(vName, renameAll), hasData })
    }
    declarations.push({ attributes, isPublic, name, renameAll, variants })
  }
  return declarations
}

export function rustTypeAliasDeclarations(source) {
  const aliases = []
  const pattern = /^[ \t]*(pub(?:\([^)]*\))?\s+)?type\s+(\w+)\s*=\s*([^;\r\n]+);/gm
  for (const match of source.matchAll(pattern)) {
    aliases.push({
      isPublic: match[1] != null,
      name: match[2],
      target: match[3].replace(/\s+/g, ' ').trim(),
    })
  }
  return aliases
}

function stripTsComments(source) {
  let out = ''
  let i = 0
  let quote = null
  while (i < source.length) {
    if (quote == null && source[i] === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (quote == null && source[i] === '/' && source[i + 1] === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (quote == null && (source[i] === '"' || source[i] === "'" || source[i] === '`')) {
      quote = source[i]
      out += source[i]
      i += 1
      continue
    }
    if (quote != null) {
      if (source[i] === '\\' && i + 1 < source.length) {
        out += source[i] + source[i + 1]
        i += 2
        continue
      }
      if (source[i] === quote) quote = null
      out += source[i]
      i += 1
      continue
    }
    out += source[i]
    i += 1
  }
  return out
}

export function typescriptTypeAliases(source) {
  const clean = stripTsComments(source.replace(/\r\n/g, '\n'))
  const aliases = new Map()
  const pattern = /^[ \t]*export\s+type\s+(\w+)(?:<[^>\r\n]*>)?\s*=\s*/gm
  for (const match of clean.matchAll(pattern)) {
    const name = match[1]
    const start = match.index + match[0].length
    let depth = 0
    let end = clean.length
    for (let i = start; i < clean.length; i += 1) {
      const ch = clean[i]
      if (ch === '{' || ch === '(' || ch === '[' || ch === '<') depth += 1
      else if (ch === '}' || ch === ')' || ch === ']' || ch === '>') depth = Math.max(0, depth - 1)
      if (depth === 0 && ch === '\n') {
        let nextIdx = i + 1
        while (
          nextIdx < clean.length &&
          (clean[nextIdx] === ' ' || clean[nextIdx] === '\t' || clean[nextIdx] === '\n')
        ) {
          nextIdx += 1
        }
        const rest = clean.slice(nextIdx)
        if (
          !rest ||
          (!rest.startsWith('|') &&
            !rest.startsWith('&') &&
            /^(?:export|interface|type|const|let|var|function|class|import|declare)\b/.test(rest))
        ) {
          end = i
          break
        }
      }
    }
    aliases.set(name, clean.slice(start, end).replace(/\s+/g, ' ').trim())
  }
  return aliases
}

export function typescriptStringUnionValues(expr) {
  const parts = splitTopLevelType(expr, '|')
  if (parts.length === 0) return null
  const values = []
  for (const part of parts) {
    const lit = part.match(/^['"]([^'"]+)['"]$/)
    if (!lit) return null
    values.push(lit[1])
  }
  return values
}

/**
 * Find JSON decoding chains that reinterpret malformed first-party input as an
 * empty/default value. Deliberate optional probes that merely return `None`
 * are not matched.
 */
export function forbiddenJsonFallbacks(source) {
  const findings = []
  const emptyValue = String.raw`(?:(?:serde_json::)?json!\s*\(\s*[\{\[]\s*[\}\]]\s*\)|(?:Vec|HashMap|BTreeMap|String)::new\s*\(\s*\)|(?:Default|Option)::default\s*\(\s*\)|(?:serde_json::)?Value::Null)`
  const patterns = [
    /serde_json::from_(?:str|slice|value)\s*(?:::<[^;\r\n]+?>)?\s*\([^()\r\n]*\)\s*\.unwrap_or_default\s*\(\s*\)/g,
    /serde_json::from_(?:str|slice|value)\s*(?:::<[^;\r\n]+?>)?\s*\([^()\r\n]*\)\s*\.ok\s*\(\s*\)[^;]{0,500}?\.unwrap_or_default\s*\(\s*\)/g,
    new RegExp(
      String.raw`serde_json::from_(?:str|slice|value)\s*(?:::<[^;\r\n]+?>)?\s*\([^()\r\n]*\)\s*\.unwrap_or\s*\(\s*${emptyValue}\s*\)`,
      'g',
    ),
    new RegExp(
      String.raw`serde_json::from_(?:str|slice|value)\s*(?:::<[^;\r\n]+?>)?\s*\([^()\r\n]*\)\s*\.unwrap_or_else\s*\(\s*\|_\|\s*${emptyValue}\s*\)`,
      'g',
    ),
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      findings.push({
        index: match.index,
        line: source.slice(0, match.index).split(/\r?\n/).length,
        text: match[0],
      })
    }
  }
  return findings.sort((left, right) => left.index - right.index)
}

// ── SeaORM 一侧 ────────────────────────────────────────────────────────────────
//
// 下面这些与事务调用图共用同一套近似解析（抹掉注释与字符串、函数切分、`use` 展开），
// 所以 SQL 字符串里的 `Statement` 字样和文档注释里的示例都骗不到它们。

/**
 * 源文件里的字符串字面量内容，跳过注释（`blank` 抹掉的恰是规则要读的东西：
 * 迁移的 DDL、`db/sql.rs` 的 SQL、PG 渲染的语句都住在字符串里，而注释里的示例
 * 不算数）。`index` 是字面量起始偏移，用来报行号。
 */
export function rustStringLiterals(source) {
  const literals = []
  const n = source.length
  let i = 0
  while (i < n) {
    const char = source[i]
    const next = source[i + 1]
    if (char === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1
      continue
    }
    if (char === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1
          i += 2
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1
          i += 2
        } else i += 1
      }
      continue
    }
    const raw = /^b?r(#*)"/.exec(source.slice(i, i + 40))
    if (raw) {
      const start = i + raw[0].length
      const close = `"${raw[1]}`
      const end = source.indexOf(close, start)
      literals.push({ text: source.slice(start, end < 0 ? n : end), index: i })
      i = end < 0 ? n : end + close.length
      continue
    }
    if (char === '"') {
      let j = i + 1
      while (j < n && source[j] !== '"') j += source[j] === '\\' ? 2 : 1
      literals.push({ text: source.slice(i + 1, j), index: i })
      i = j + 1
      continue
    }
    if (char === "'") {
      // 字符字面量 `'x'`；否则是生命周期 `'a`，原样走过。
      const literal = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/.exec(source.slice(i, i + 12))
      i += literal ? literal[0].length : 1
      continue
    }
    i += 1
  }
  return literals
}

/**
 * `schema.snapshot.sql` 里 `CREATE TABLE "table" ( … )` 的括号内文本。
 *
 * 表由 sea-query 渲染在一行上，但 CHECK 子句保留原文、会跨行，所以不能按行取；
 * 括号配对要跳过引号里的内容——金额格式的 CHECK 里有 `'*[^0-9.]*'` 这样的字面量。
 */
export function sqlCreateTableBody(sql, table) {
  const match = new RegExp(`CREATE TABLE "${table}"\\s*\\(`).exec(sql)
  if (!match) return null
  const open = match.index + match[0].length - 1
  let depth = 0
  let quote = null
  for (let index = open; index < sql.length; index += 1) {
    const char = sql[index]
    if (quote != null) {
      if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return sql.slice(open + 1, index)
    }
  }
  return null
}

/** 表体里某列的 DEFAULT 字面量（去掉引号）；没有 DEFAULT 或没有这列时为 null。 */
export function sqlColumnDefault(tableBody, column) {
  const match = new RegExp(`"${column}"\\s+\\w+(?:\\s+NOT NULL)?\\s+DEFAULT\\s+(?:'([^']*)'|([^\\s,]+))`).exec(
    tableBody,
  )
  if (!match) return null
  return match[1] ?? match[2]
}

/**
 * 金额列的 canonical TEXT CHECK（迁移 49 引入、基线原样保留）：列声明为 text，且有
 * `CHECK (col IS NULL OR col = '0' OR (typeof(col) = 'text' AND …))`。显式检查
 * storage class，是因为 SQLite 的 TEXT 亲和不拒绝数字：没有 typeof 那一句，`0.5`
 * 这样的 REAL 也进得去，之后读出来的就是二进制浮点。
 */
export function hasCanonicalDecimalCheck(tableBody, column) {
  const declared = new RegExp(`"${column}"\\s+text\\b`).test(tableBody)
  const check = new RegExp(
    `CHECK\\s*\\(\\s*${column}\\s+IS\\s+NULL\\s+OR\\s+${column}\\s*=\\s*'0'\\s+OR\\s*\\(\\s*typeof\\(${column}\\)\\s*=\\s*'text'\\s+AND`,
  )
  return declared && check.test(tableBody)
}

/**
 * 把测试代码抹成空白，偏移不变：`#[cfg(test)] mod x { … }` 整块，以及 `#[cfg(test)]`、
 * `#[test]`、`#[tokio::test]` 标的函数。注释和字符串也一并抹掉（见 blank）。
 * 之后的正则看到的就只有生产代码。
 */
export function rustProductionText(source) {
  const text = blank(source)
  const out = text.split('')
  const wipe = (from, to) => {
    for (let index = from; index < to; index += 1) if (out[index] !== '\n') out[index] = ' '
  }
  const modules = /#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g
  let match
  while ((match = modules.exec(text))) {
    const open = match.index + match[0].length - 1
    const close = matching(text, open)
    if (close > 0) wipe(match.index, close + 1)
  }
  for (const fn of functions(text)) if (fn.test) wipe(fn.at, fn.body[1] + 1)
  return out.join('')
}

/**
 * 整个文件都是测试代码的那些：`tests.rs`、`*_tests.rs`，以及被某处 `#[cfg(test)] mod x;`
 * 声明进来的文件（`db/sea/poc.rs` 就是这样进来的）。声明在 `mod.rs`/`lib.rs` 里时子文件
 * 与它同目录，声明在 `foo.rs` 里时在 `foo/` 下。
 */
export function rustTestOnlyFiles(paths, readSource) {
  const files = new Set()
  for (const path of paths) {
    const base = path.slice(path.lastIndexOf('/') + 1)
    if (base === 'tests.rs' || base.endsWith('_tests.rs')) files.add(path)
    const source = readSource(path)
    if (source == null) continue
    const dir = path.slice(0, path.lastIndexOf('/'))
    const childDir = ['mod.rs', 'lib.rs', 'main.rs'].includes(base) ? dir : `${dir}/${base.slice(0, -3)}`
    for (const match of blank(source).matchAll(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g)) {
      files.add(`${childDir}/${match[1]}.rs`)
      files.add(`${childDir}/${match[1]}/mod.rs`)
    }
  }
  return files
}

const ENTITY_ITEM = /(?:^|::)entity::(?:\w+::)*(Model|ActiveModel|Entity|Column)$/

/**
 * 实体的 `Model` / `ActiveModel` / `Entity` / `Column` 被裸导入进来的 `use`。实体只在
 * `db/entity/` 下声明（另一条规则钉住），所以它们的路径一定经过 `entity::` 这一段——
 * `introspect::Column` 那种同名的别物就不会误报。`use entity::conversation;` 之后写
 * `conversation::Entity` 是允许的写法：实体名在每个用处都看得见。
 */
export function bareEntityImports(productionText) {
  const findings = []
  for (const [name, path] of useAliases(productionText)) {
    const item = ENTITY_ITEM.exec(path)?.[1]
    if (item) findings.push({ name, path, item })
  }
  return findings
}

/** `type X = …::Model;` 这类给实体起的别名：实体类型不离开 db/entity，经 sea/ops 的函数签名暴露。 */
export function entityTypeAliases(productionText) {
  return [
    ...productionText.matchAll(
      /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?type\s+(\w+)(?:<[^>]*>)?\s*=\s*((?:\w+::)+(?:Model|ActiveModel|Entity))\s*;/gm,
    ),
  ].map((match) => ({ name: match[1], target: match[2], line: lineOf(productionText, match.index) }))
}

const DECIMAL_TYPE = /^(?:Option<)?(?:[\w:]+::)?Decimal>?$/
const SQL_BOOL_TYPE = /^(?:Option<)?(?:[\w:]+::)?SqlBool>?$/
const EPOCH_MS_TYPE = /^(?:Option<)?(?:[\w:]+::)?EpochMs>?$/

/**
 * `db/entity/` 下一个文件里的实体规则。
 *
 * - `Model` / `ActiveModel` 不派生 Serialize / Deserialize：实体不是 wire 契约，出去要经 InfoResponse。
 * - `DerivePartialModel` 的结构体以 Projection 结尾，一眼能看出它只是列的子集。
 * - 列类型：金额列 Decimal、0/1 标志列 SqlBool、`*_at` 列 EpochMs，别处不得出现 bool——
 *   sqlx 把任何非零整数读成 true，SqlBool 存在的理由就是在边界上拒绝 2。
 */
export function seaEntityProblems(source) {
  const text = rustProductionText(source)
  const problems = []
  for (const { attributes, name } of rustStructDeclarations(text)) {
    if ((name === 'Model' || name === 'ActiveModel') && /\b(?:Serialize|Deserialize)\b/.test(attributes)) {
      problems.push(`${name} 不得派生 Serialize / Deserialize：实体不是 wire 契约，经 InfoResponse 出去`)
    }
    if (/\bDerivePartialModel\b/.test(attributes) && !name.endsWith('Projection')) {
      problems.push(`${name} 派生了 DerivePartialModel，名字必须以 Projection 结尾`)
    }
    if (!/\bDeriveEntityModel\b/.test(attributes)) continue
    for (const [field, type] of rustStructFields(text, name) ?? []) {
      if (isMoneyLeafField(field)) {
        if (!DECIMAL_TYPE.test(type)) {
          problems.push(`${name}.${field} 是金额列，必须是 Decimal / Option<Decimal>，当前为 ${type}`)
        }
      } else if (isBooleanField(field)) {
        if (!SQL_BOOL_TYPE.test(type)) {
          problems.push(`${name}.${field} 是 0/1 标志列，必须是 SqlBool / Option<SqlBool>，当前为 ${type}`)
        }
      } else if (field.endsWith('_at')) {
        if (!EPOCH_MS_TYPE.test(type)) {
          problems.push(`${name}.${field} 是时间列，必须是 EpochMs / Option<EpochMs>，当前为 ${type}`)
        }
      } else if (/\bbool\b/.test(type)) {
        problems.push(`${name}.${field} 不得用 bool：sqlx 把任何非零整数读成 true，用 SqlBool`)
      }
    }
  }
  return problems
}

/**
 * `SqlBool::from_stored` 必须恰好是 `0 =>`、`1 =>`、`_ => None` 三个分支——这是 SeaORM 侧
 * 那一道严格 0/1 转换：每个持久化布尔经它到达 IPC。
 */
export function sqlBoolProblems(source) {
  const problems = []
  if (!/pub struct SqlBool\(bool\);/.test(source)) {
    problems.push('缺少 SeaORM 侧的严格 0/1 标志类型 pub struct SqlBool(bool)')
  }
  if (!/pub type EpochMs = i64;/.test(source)) problems.push('缺少 pub type EpochMs = i64')
  const body = source.match(/fn from_stored\(raw: i32\) -> Option<Self>\s*\{([\s\S]*?)\n\s*\}/)?.[1]
  if (body == null) {
    problems.push('SqlBool 缺少 fn from_stored(raw: i32) -> Option<Self>')
    return problems
  }
  const arms = [...body.matchAll(/^\s*(\S+)\s*=>\s*([^,\r\n]+),?\s*$/gm)].map((match) => [match[1], match[2].trim()])
  const expected = [
    ['0', 'Some(Self::FALSE)'],
    ['1', 'Some(Self::TRUE)'],
    ['_', 'None'],
  ]
  if (JSON.stringify(arms) !== JSON.stringify(expected)) {
    const actual = arms.map((arm) => arm.join(' => ')).join('；') || '（没认出分支）'
    problems.push(
      `SqlBool::from_stored 必须恰好是 0 => Some(Self::FALSE)、1 => Some(Self::TRUE)、_ => None，当前为 ${actual}`,
    )
  }
  return problems
}
