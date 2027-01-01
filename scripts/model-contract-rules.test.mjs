import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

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
  sqlColumnDefault,
  sqlCreateTableBody,
  tokenizeIdentifier,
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

test('extracts Rust fields without truncating nested generic types', () => {
  const source = `
    /// A whole-struct comparison in prose must not become a declaration.
    #[derive(Debug, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct McpServerUpdateRequest {
      #[serde(default)]
      env: Option<Option<BTreeMap<String, String>>>,
      args: Option<Option<Vec<String>>>,
    }
  `
  assert.deepEqual(
    [...rustStructFields(source, 'McpServerUpdateRequest')],
    [
      ['env', 'Option<Option<BTreeMap<String, String>>>'],
      ['args', 'Option<Option<Vec<String>>>'],
    ],
  )
  assert.deepEqual(rustStructDeclarations(source), [
    {
      attributes: '#[derive(Debug, serde::Deserialize)]\n    #[serde(deny_unknown_fields)]\n    ',
      isPublic: true,
      name: 'McpServerUpdateRequest',
    },
  ])
  assert.equal(rustStructFields(source, 'comparison'), null)
})

test('extracts TypeScript fields through comments and nested object braces', () => {
  const source = `
    export interface ExampleInfoResponse {
      /** The provider's object; braces in prose { do not end the interface. } */
      env: Record<string, string> | null
      values?: string[] | null
    }
  `
  assert.deepEqual(
    [...typescriptInterfaceFields(source, 'ExampleInfoResponse')],
    [
      ['env', 'Record<string, string> | null'],
      ['values', 'string[] | null'],
    ],
  )
  assert.deepEqual(
    [...typescriptInterfaceFieldDeclarations(source, 'ExampleInfoResponse')],
    [
      ['env', { optional: false, type: 'Record<string, string> | null' }],
      ['values', { optional: true, type: 'string[] | null' }],
    ],
  )
})

test('extracts Tauri command parameters without splitting generic types', () => {
  const source = `
    #[tauri::command]
    pub async fn create_example(
      app: tauri::AppHandle,
      request: ExampleCreateRequest,
      state: tauri::State<'_, BTreeMap<String, String>>,
    ) -> Result<(), String> {
      Ok(())
    }
  `
  assert.deepEqual(rustTauriCommandDeclarations(source), [
    {
      name: 'create_example',
      parameters: [
        { name: 'app', type: 'tauri::AppHandle' },
        { name: 'request', type: 'ExampleCreateRequest' },
        { name: 'state', type: "tauri::State<'_, BTreeMap<String, String>>" },
      ],
    },
  ])
})

test('finds a Tauri command through long instrumentation attributes', () => {
  const padding = 'field_name = tracing::field::Empty,\n'.repeat(20)
  const source = `
#[tauri::command]
#[tracing::instrument(skip_all, fields(${padding}))]
pub async fn chat(app: tauri::AppHandle, request: ChatRequest) -> Result<(), String> {
    Ok(())
}`

  assert.deepEqual(rustTauriCommandDeclarations(source), [
    {
      name: 'chat',
      parameters: [
        { name: 'app', type: 'tauri::AppHandle' },
        { name: 'request', type: 'ChatRequest' },
      ],
    },
  ])
})

test('recognises monetary leaves but not capability or accounting metadata', () => {
  for (const field of [
    'input_price',
    'total_cost',
    'balance_alert_threshold',
    'amount',
    'window_cost',
    'baseline_cost',
    'usage_min_cost',
    'total_balance',
  ]) {
    assert.equal(isMoneyLeafField(field), true, field)
  }
  for (const field of ['balance', 'billing_mode', 'unpriced_messages', 'pricing_tiers']) {
    assert.equal(isMoneyLeafField(field), false, field)
  }
})

test('a duration or a flag is not an amount however the rest of the name reads', () => {
  // Renaming these away from the domain's own word to satisfy the heuristic
  // costs clarity and buys nothing: neither can hold money.
  for (const field of [
    'balance_interval_minutes',
    'usage_check_interval_minutes',
    'usage_cooldown_minutes',
    'baseline_windows',
    'cost_timeout_secs',
    'balance_watch_enabled',
    'has_balance',
    'is_balance_low',
  ]) {
    assert.equal(isMoneyLeafField(field), false, field)
  }
  // The exclusions must not swallow a real amount that happens to sit beside
  // one of those words.
  for (const field of ['balance_threshold', 'cache_read_price', 'tool_cost']) {
    assert.equal(isMoneyLeafField(field), true, field)
  }
})

test('recognises public boolean field conventions', () => {
  for (const field of [
    'is_enabled',
    'has_model',
    'can_retry_without_sandbox',
    'supports_tools',
    'thinking_enabled',
    'accept_edits',
    'fast_mode',
    'opted_out',
    'retry_without_sandbox',
    'truncated',
  ]) {
    assert.equal(isBooleanField(field), true, field)
  }
  for (const field of ['enabled_tools', 'sort_order', 'island', 'supports']) {
    assert.equal(isBooleanField(field), false, field)
  }
})

test('finds malformed JSON fallbacks to empty/default values', () => {
  const source = `
    let a = serde_json::from_str::<Value>(arguments).unwrap_or_default();
    let b = serde_json::from_str::<Value>(arguments)
      .ok()
      .and_then(read)
      .unwrap_or_default();
    let c = serde_json::from_value(value).unwrap_or_else(|_| json!({}));
    let d = serde_json::from_slice(bytes).unwrap_or(Value::Null);
  `
  assert.equal(forbiddenJsonFallbacks(source).length, 4)
})

test('does not reject explicit errors or non-contract optional probes', () => {
  const source = `
    let value = serde_json::from_str::<Wire>(raw).map_err(|error| error.to_string())?;
    let owner = serde_json::from_str::<Value>(raw).ok().and_then(read_generation);
    let values = maybe.map(|value| serde_json::from_value(value).unwrap()).unwrap_or_default();
  `
  assert.deepEqual(forbiddenJsonFallbacks(source), [])
})

test('string literals are read while comments, lifetimes and char literals are skipped', () => {
  const source = `// "SELECT * FROM comments"
/* r#"SELECT * FROM block comments"# */
let a = "SELECT id FROM t";
let b = r#"ALTER TABLE "skills" ADD COLUMN x_note TEXT"#;
let c = br##"raw with "quotes" inside"##;
let d = "escaped \\"quote\\" stays";
let life: &'a str = 'x';
let newline = '\\n';`
  assert.deepEqual(
    rustStringLiterals(source).map((literal) => literal.text),
    [
      'SELECT id FROM t',
      'ALTER TABLE "skills" ADD COLUMN x_note TEXT',
      'raw with "quotes" inside',
      'escaped \\"quote\\" stays',
    ],
  )
  // The offsets are the literal's own, so a finding can report the line the SQL is on.
  const b = rustStringLiterals(source)[1]
  assert.equal(source.slice(b.index, b.index + 2), 'r#')
})

// ── SeaORM 一侧 ────────────────────────────────────────────────────────────────

const SNAPSHOT = `-- header
CREATE TABLE "providers" ( "id" text NOT NULL PRIMARY KEY, "api_format" text NOT NULL DEFAULT 'chat_completions', "sort_order" integer NOT NULL DEFAULT 0, "catalog_id" text );

CREATE TABLE "model_configs" ( "id" text NOT NULL PRIMARY KEY, "input_price" text, "output_price" text, CHECK (input_price IS NULL OR input_price = '0' OR (
            typeof(input_price) = 'text'
            AND input_price NOT GLOB '*[^0-9.]*'
        )), CHECK (output_price IS NULL OR output_price = '0' OR (
            length(output_price) > 0
        )) );

CREATE INDEX "idx" ON "model_configs" ("input_price");
`

test('a CREATE TABLE body is cut by quote-aware paren matching, across lines', () => {
  const body = sqlCreateTableBody(SNAPSHOT, 'model_configs')
  assert.ok(body.startsWith(' "id" text NOT NULL PRIMARY KEY'))
  // The `(` inside '*[^0-9.]*' and the `)` closing a CHECK must not end the body early.
  assert.ok(body.trimEnd().endsWith('length(output_price) > 0\n        ))'))
  assert.equal(sqlCreateTableBody(SNAPSHOT, 'messages'), null)
})

test('the canonical decimal CHECK needs the text column, the NULL / zero arms and the typeof guard', () => {
  const body = sqlCreateTableBody(SNAPSHOT, 'model_configs')
  assert.equal(hasCanonicalDecimalCheck(body, 'input_price'), true)
  // output_price has a CHECK but no `typeof(...) = 'text'`: a REAL 0.5 would pass it.
  assert.equal(hasCanonicalDecimalCheck(body, 'output_price'), false)
  assert.equal(hasCanonicalDecimalCheck(body, 'cache_read_price'), false)
})

test('a column default is read without its quotes, and a column without one is null', () => {
  const body = sqlCreateTableBody(SNAPSHOT, 'providers')
  assert.equal(sqlColumnDefault(body, 'api_format'), 'chat_completions')
  assert.equal(sqlColumnDefault(body, 'sort_order'), '0')
  assert.equal(sqlColumnDefault(body, 'catalog_id'), null)
  assert.equal(sqlColumnDefault(body, 'missing'), null)
})

test('production text keeps offsets and drops test modules, test functions, strings and comments', () => {
  const source = `use sea_orm::Statement; // Statement::from_string in a comment
fn live() { let _ = "Statement::from_string"; }
#[cfg(test)]
mod tests { fn t() { Statement::from_string(x); } }
#[tokio::test]
async fn gated() { Statement::from_sql_and_values(x); }
fn tail() { conn.execute_unprepared(sql); }`
  const text = rustProductionText(source)
  assert.equal(text.length, source.length)
  assert.equal(/Statement::from_string|from_sql_and_values/.test(text), false)
  assert.equal(/execute_unprepared\(/.test(text), true)
})

test('whole-file test code is the tests.rs / *_tests.rs names and what a cfg(test) mod declares', () => {
  const files = {
    'core/src/db/sea/mod.rs': '#[cfg(test)]\nmod poc;\npub mod bridge;',
    'core/src/db/sea/poc.rs': '',
    'core/src/db/sea/bridge.rs': '',
    'core/src/db/sea/bridge_tests.rs': '',
    'core/src/db/sea/tests.rs': '',
    'core/src/agent.rs': '#[cfg(test)] mod fixtures;',
  }
  const set = rustTestOnlyFiles(Object.keys(files), (path) => files[path])
  assert.deepEqual([...set].filter((path) => path in files).sort(), [
    'core/src/db/sea/bridge_tests.rs',
    'core/src/db/sea/poc.rs',
    'core/src/db/sea/tests.rs',
  ])
  assert.equal(set.has('core/src/agent/fixtures.rs'), true, 'a non-mod.rs parent declares into its own directory')
  assert.equal(set.has('core/src/db/sea/bridge.rs'), false)
})

test('a bare entity item import is found, a module import or a same-named non-entity item is not', () => {
  const flagged = rustProductionText(`
    use crate::db::entity::conversation::{Entity, Model as ConvModel};
    use meridian_core::db::entity::provider::ActiveModel;
  `)
  assert.deepEqual(
    bareEntityImports(flagged).map(({ item, path }) => [item, path]),
    [
      ['Entity', 'crate::db::entity::conversation::Entity'],
      ['Model', 'crate::db::entity::conversation::Model'],
      ['ActiveModel', 'meridian_core::db::entity::provider::ActiveModel'],
    ],
  )
  const fine = rustProductionText(`
    use crate::db::entity::{conversation, provider};
    use super::introspect::{Column, ForeignKey};
    use sea_orm::entity::prelude::*;
    #[cfg(test)]
    mod tests { use crate::db::entity::conversation::Model; }
  `)
  assert.deepEqual(bareEntityImports(fine), [])
})

test('an alias for an entity type is found wherever it is written', () => {
  const text = rustProductionText(`
    pub type Conversation = crate::db::entity::conversation::Entity;
    type Row = conversation::Model;
    pub(crate) type Active<'a> = conversation::ActiveModel;
    pub type Pool = sea_orm::DatabaseConnection;
    type ListResponse = Vec<ConversationInfoResponse>;
  `)
  assert.deepEqual(
    entityTypeAliases(text).map(({ name, target }) => [name, target]),
    [
      ['Conversation', 'crate::db::entity::conversation::Entity'],
      ['Row', 'conversation::Model'],
      ['Active', 'conversation::ActiveModel'],
    ],
  )
})

test('an entity Model obeys the column type rules, and a correct one has no findings', () => {
  const good = `
    use sea_orm::entity::prelude::*;
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "model_configs")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: String,
        pub input_price: Option<Decimal>,
        pub is_enabled: SqlBool,
        pub auto_compact_enabled: Option<crate::db::types::SqlBool>,
        pub created_at: EpochMs,
        pub deleted_at: Option<EpochMs>,
        pub temperature: Option<f64>,
    }
    #[derive(DerivePartialModel)]
    #[sea_orm(entity = "Entity")]
    pub struct TitleProjection { pub id: String }
  `
  assert.deepEqual(seaEntityProblems(good), [])

  const bad = `
    #[derive(Clone, Debug, DeriveEntityModel, serde::Serialize)]
    #[sea_orm(table_name = "model_configs")]
    pub struct Model {
        pub input_price: Option<f64>,
        pub is_enabled: i32,
        pub has_model: bool,
        pub created_at: Option<i64>,
        pub archived: bool,
    }
    #[derive(DerivePartialModel)]
    pub struct Title { pub id: String }
    #[derive(Deserialize)]
    pub struct ActiveModel {}
  `
  assert.deepEqual(seaEntityProblems(bad), [
    'Model 不得派生 Serialize / Deserialize：实体不是 wire 契约，经 InfoResponse 出去',
    'Model.input_price 是金额列，必须是 Decimal / Option<Decimal>，当前为 Option<f64>',
    'Model.is_enabled 是 0/1 标志列，必须是 SqlBool / Option<SqlBool>，当前为 i32',
    'Model.has_model 是 0/1 标志列，必须是 SqlBool / Option<SqlBool>，当前为 bool',
    'Model.created_at 是时间列，必须是 EpochMs / Option<EpochMs>，当前为 Option<i64>',
    'Model.archived 不得用 bool：sqlx 把任何非零整数读成 true，用 SqlBool',
    'Title 派生了 DerivePartialModel，名字必须以 Projection 结尾',
    'ActiveModel 不得派生 Serialize / Deserialize：实体不是 wire 契约，经 InfoResponse 出去',
  ])
})

test('SqlBool::from_stored has to be exactly the three arms', () => {
  const header = 'pub type EpochMs = i64;\npub struct SqlBool(bool);\nimpl SqlBool {\n'
  const strict = `${header}    fn from_stored(raw: i32) -> Option<Self> {
        match raw {
            0 => Some(Self::FALSE),
            1 => Some(Self::TRUE),
            _ => None,
        }
    }
}`
  assert.deepEqual(sqlBoolProblems(strict), [])
  const lenient = strict.replace('_ => None', '_ => Some(Self::TRUE)')
  assert.match(
    sqlBoolProblems(lenient)[0],
    /必须恰好是 0 => .*当前为 0 => Some\(Self::FALSE\)；1 => Some\(Self::TRUE\)；_ => Some\(Self::TRUE\)/,
  )
  const extra = strict.replace('            1 =>', '            2 => Some(Self::TRUE),\n            1 =>')
  assert.equal(sqlBoolProblems(extra).length, 1)
  assert.match(sqlBoolProblems(strict.replace('pub struct SqlBool(bool);', ''))[0], /缺少 SeaORM 侧/)
  assert.match(sqlBoolProblems(`${header}}`)[0], /缺少 fn from_stored/)
})

test('tokenizes snake_case and PascalCase identifiers and flags closed-source channel tokens', () => {
  assert.deepEqual(tokenizeIdentifier('qq_id'), ['qq', 'id'])
  assert.deepEqual(tokenizeIdentifier('onebot_id'), ['onebot', 'id'])
  assert.deepEqual(tokenizeIdentifier('OneBotXxx'), ['one', 'bot', 'xxx'])
  assert.deepEqual(tokenizeIdentifier('QQGroupId'), ['qq', 'group', 'id'])
  assert.deepEqual(tokenizeIdentifier('VoiceCorpusEntry'), ['voice', 'corpus', 'entry'])

  for (const bad of [
    'qq_id',
    'onebot_id',
    'allow_onebot',
    'OneBotXxx',
    'QQGroupId',
    'VoiceCorpusEntry',
    'voice_corpus_path',
  ]) {
    assert.equal(hasForbiddenChannelIdentifier(bad), true, bad)
  }
  for (const ok of ['allow_computer', 'request', 'queue_id', 'one_time_code', 'voice_model', 'device_token']) {
    assert.equal(hasForbiddenChannelIdentifier(ok), false, ok)
  }
})

test('maps Rust shared-IPC types to exact TypeScript types and rejects widened or non-null drift', () => {
  assert.equal(rustIpcTypeToExpectedTs('Decimal'), 'DecimalString')
  assert.equal(rustIpcTypeToExpectedTs('crate::decimal::Decimal'), 'DecimalString')
  assert.equal(rustIpcTypeToExpectedTs('Option<Decimal>'), 'DecimalString | null')
  assert.equal(rustIpcTypeToExpectedTs('I64String'), 'I64String')
  assert.equal(rustIpcTypeToExpectedTs('Option<I64String>'), 'I64String | null')
  assert.equal(rustIpcTypeToExpectedTs('RequiredNullable<I64String>'), 'I64String | null')
  assert.equal(rustIpcTypeToExpectedTs('RequiredNullable<String>'), 'string | null')
  assert.equal(rustIpcTypeToExpectedTs('Vec<DeviceInfoResponse>'), 'DeviceInfoResponse[]')
  assert.equal(rustIpcTypeToExpectedTs('serde_json::Value'), 'unknown')

  assert.equal(tsTypeMatchesExpected('DecimalString', 'DecimalString'), true)
  assert.equal(tsTypeMatchesExpected('DecimalString | number', 'DecimalString'), false)
  assert.equal(tsTypeMatchesExpected('DecimalString', 'DecimalString | null'), false)
  assert.equal(tsTypeMatchesExpected('DecimalString | null', 'DecimalString | null'), true)
  assert.equal(tsTypeMatchesExpected('null | DecimalString', 'DecimalString | null'), true)
  assert.equal(tsTypeMatchesExpected('I64String | null', 'I64String | null'), true)
  assert.equal(tsTypeMatchesExpected('number | null', 'I64String | null'), false)
  assert.equal(tsTypeMatchesExpected('I64String | number | null', 'I64String | null'), false)
})

test('parses Rust enums, type aliases, and multiline TS type aliases cleanly', () => {
  const rust = `
    #[derive(Debug, Serialize, Deserialize)]
    #[serde(rename_all = "snake_case")]
    pub enum ServerRole {
        Operator,
        Member,
    }
    pub type DeviceListResponse = Vec<DeviceInfoResponse>;
  `
  assert.deepEqual(
    rustEnumDeclarations(rust).map(({ name, variants }) => ({ name, wire: variants.map((v) => v.wireName) })),
    [{ name: 'ServerRole', wire: ['operator', 'member'] }],
  )
  assert.deepEqual(rustTypeAliasDeclarations(rust), [
    { isPublic: true, name: 'DeviceListResponse', target: 'Vec<DeviceInfoResponse>' },
  ])

  const ts = `
    export type CreditTransactionKind =
      'consumption' | 'cost_adjustment' | 'grant'

    export type DeviceListResponse = DeviceInfoResponse[]
  `
  const aliases = typescriptTypeAliases(ts)
  assert.deepEqual(typescriptStringUnionValues(aliases.get('CreditTransactionKind')), [
    'consumption',
    'cost_adjustment',
    'grant',
  ])
  assert.equal(aliases.get('DeviceListResponse'), 'DeviceInfoResponse[]')
})

test('handles Fable minors: leading-pipe TS unions, :: paths, field serde(rename), and data-carrying enums', () => {
  // Minor 2: multiline leading-pipe union accepted (even across block comments);
  // double/middle/trailing empty branch rejected.
  const leadingPipe = typescriptTypeAliases(`
    export type LeadingUnion =
      | 'alpha'
      /** Comment before final variant */
      | 'beta'

    export interface NextShape {
      id: string
    }
  `)
  assert.deepEqual(typescriptStringUnionValues(leadingPipe.get('LeadingUnion')), ['alpha', 'beta'])
  assert.equal(typescriptStringUnionValues("| | 'alpha'"), null)
  assert.equal(typescriptStringUnionValues("'alpha' | | 'beta'"), null)
  assert.equal(typescriptStringUnionValues("'alpha' |"), null)
  assert.equal(tsTypeMatchesExpected('| DecimalString | null', 'DecimalString | null'), true)
  assert.equal(tsTypeMatchesExpected('DecimalString | | null', 'DecimalString | null'), false)

  // Minor 3: leading `::` and fully-qualified std::option::Option paths.
  assert.equal(rustIpcTypeToExpectedTs('std::option::Option<Decimal>'), 'DecimalString | null')
  assert.equal(rustIpcTypeToExpectedTs('::std::option::Option<::meridian_decimal::Decimal>'), 'DecimalString | null')
  assert.equal(rustIpcTypeToExpectedTs('::std::vec::Vec<::std::string::String>'), 'string[]')
  assert.deepEqual(
    rustIpcFieldExpectation('::std::option::Option<::meridian_decimal::Decimal>', { isRequest: false }),
    {
      optional: false,
      type: 'DecimalString | null',
      nullable: true,
    },
  )
  assert.deepEqual(rustIpcFieldExpectation('Option<String>', { isRequest: true }), {
    optional: true,
    type: 'string',
    nullable: false,
  })
  assert.deepEqual(
    rustIpcFieldExpectation('Option<Option<String>>', {
      isRequest: true,
      hasDefault: true,
      hasDoubleOptionAttr: true,
    }),
    {
      optional: true,
      type: 'string | null',
      nullable: true,
    },
  )

  // Minor 1: field serde(rename) and data-carrying enum variants are explicitly flagged.
  const renamedStruct = rustStructFieldDeclarations(
    `
    pub struct RenamedRequest {
      #[serde(rename = "type")]
      pub kind: String,
    }
    `,
    'RenamedRequest',
  )
  assert.equal(renamedStruct.get('kind').hasFieldRename, true)

  const dataEnum = rustEnumDeclarations(`
    pub enum MixedEnum {
      Unit,
      Tuple(String),
      Struct { x: i32 },
    }
  `)
  assert.deepEqual(
    dataEnum[0].variants.map((v) => [v.name, v.hasData]),
    [
      ['Unit', false],
      ['Tuple', true],
      ['Struct', true],
    ],
  )
})

test('fails closed on shared IPC serde invariants (R1 three-state, R2 default on required-null, R3 all rename forms, R4 response skip)', () => {
  // R1: Option<Option<T>> and Option<RequiredNullable<T>> require BOTH exact type shape AND serde attributes.
  const doubleOptValid = rustStructFieldDeclarations(
    `
    pub struct UpdateRequest {
      #[serde(default, deserialize_with = "double_option")]
      pub provider_id: Option<Option<String>>,
      pub bare_nested: Option<Option<String>>,
      #[serde(deserialize_with = "double_option")]
      pub missing_default: Option<Option<String>>,
      #[serde(default)]
      pub missing_deser: Option<Option<String>>,
      #[serde(default, deserialize_with = "double_option")]
      pub wrong_shape: Option<String>,
    }
    `,
    'UpdateRequest',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('UpdateRequest.provider_id', doubleOptValid.get('provider_id'), { isRequest: true }),
    [],
  )
  assert.deepEqual(
    rustIpcFieldExpectation('Option<Option<String>>', {
      isRequest: true,
      serde: doubleOptValid.get('provider_id').serde,
    }),
    { optional: true, type: 'string | null', nullable: true },
  )
  for (const badField of ['bare_nested', 'missing_default', 'missing_deser', 'wrong_shape']) {
    const decl = doubleOptValid.get(badField)
    assert.ok(
      validateSharedIpcFieldSerde(`UpdateRequest.${badField}`, decl, { isRequest: true }).length > 0,
      `${badField} must fail validation`,
    )
    assert.equal(
      rustIpcFieldExpectation(decl.type, { isRequest: true, serde: decl.serde }),
      null,
      `${badField} expectation must fail closed`,
    )
  }

  const patchNullStruct = rustStructFieldDeclarations(
    `
    pub struct PatchRequest {
      #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "patch_nullable")]
      pub label: Option<RequiredNullable<String>>,
      pub bare_patch: Option<RequiredNullable<String>>,
      #[serde(deserialize_with = "patch_nullable")]
      pub missing_default: Option<RequiredNullable<String>>,
      #[serde(default, deserialize_with = "patch_nullable")]
      pub missing_skip_ser: Option<RequiredNullable<String>>,
      #[serde(default, deserialize_with = "patch_nullable")]
      pub wrong_patch_shape: Option<String>,
    }
    `,
    'PatchRequest',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('PatchRequest.label', patchNullStruct.get('label'), {
      isRequest: true,
      structDerivesSerialize: true,
    }),
    [],
  )
  assert.deepEqual(
    rustIpcFieldExpectation('Option<RequiredNullable<String>>', {
      isRequest: true,
      serde: patchNullStruct.get('label').serde,
    }),
    { optional: true, type: 'string | null', nullable: true },
  )
  for (const badField of ['bare_patch', 'missing_default', 'wrong_patch_shape']) {
    const decl = patchNullStruct.get(badField)
    assert.ok(
      validateSharedIpcFieldSerde(`PatchRequest.${badField}`, decl, { isRequest: true, structDerivesSerialize: false })
        .length > 0,
      `${badField} must fail validation`,
    )
    assert.equal(
      rustIpcFieldExpectation(decl.type, { isRequest: true, serde: decl.serde }),
      null,
      `${badField} expectation must fail closed`,
    )
  }
  assert.ok(
    validateSharedIpcFieldSerde('PatchRequest.missing_skip_ser', patchNullStruct.get('missing_skip_ser'), {
      isRequest: true,
      structDerivesSerialize: true,
    }).some((m) => m.includes('skip_serializing_if')),
  )

  // R2: required-nullable and required fields reject #[serde(default)] (both inline and split attrs).
  const reqNullStruct = rustStructFieldDeclarations(
    `
    pub struct BindingRequest {
      #[serde(deserialize_with = "deserialize_required_nullable")]
      pub good_anchor: Option<String>,
      #[serde(default, deserialize_with = "deserialize_required_nullable")]
      pub bad_inline_default: Option<String>,
      #[serde(default)]
      #[serde(deserialize_with = "deserialize_required_nullable")]
      pub bad_split_default: Option<String>,
      #[serde(default)]
      pub bad_req_null_wrapper: RequiredNullable<String>,
      #[serde(default = "default_name")]
      pub bad_plain_default: String,
    }
    `,
    'BindingRequest',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('BindingRequest.good_anchor', reqNullStruct.get('good_anchor'), { isRequest: true }),
    [],
  )
  for (const badField of ['bad_inline_default', 'bad_split_default', 'bad_req_null_wrapper', 'bad_plain_default']) {
    const decl = reqNullStruct.get(badField)
    assert.ok(
      validateSharedIpcFieldSerde(`BindingRequest.${badField}`, decl, { isRequest: true }).some((m) =>
        m.includes('serde(default)'),
      ),
      `${badField} must reject serde(default)`,
    )
    assert.equal(
      rustIpcFieldExpectation(decl.type, { isRequest: true, serde: decl.serde }),
      null,
      `${badField} expectation must fail closed`,
    )
  }

  // R3: all serde(rename ...) forms are detected (rename =, deserialize, serialize, bidirectional).
  for (const attr of [
    '#[serde(rename = "label")]',
    '#[serde(rename(deserialize = "label"))]',
    '#[serde(rename(serialize = "label"))]',
    '#[serde(rename(serialize = "out_label", deserialize = "in_label"))]',
    '#[serde(default, rename(deserialize = "label"))]',
  ]) {
    const parsed = parseRustSerdeFieldAttributes(attr)
    assert.equal(parsed.hasFieldRename, true, `${attr} must set hasFieldRename`)
  }
  const renameForms = rustStructFieldDeclarations(
    `
    pub struct CreateRequest {
      #[serde(rename(deserialize = "label"))]
      pub name: String,
      #[serde(rename(serialize = "s", deserialize = "d"))]
      pub title: String,
    }
    `,
    'CreateRequest',
  )
  assert.ok(
    validateSharedIpcFieldSerde('CreateRequest.name', renameForms.get('name'), { isRequest: true }).some((m) =>
      m.includes('serde(rename)'),
    ),
  )
  assert.ok(
    validateSharedIpcFieldSerde('CreateRequest.title', renameForms.get('title'), { isRequest: true }).some((m) =>
      m.includes('serde(rename)'),
    ),
  )

  // R4: required response fields reject skip_serializing_if, skip_serializing, and skip.
  const respStruct = rustStructFieldDeclarations(
    `
    pub struct SampleInfoResponse {
      pub ok_nullable: Option<String>,
      #[serde(skip_serializing_if = "Option::is_none")]
      pub bad_skip_if: Option<String>,
      #[serde(skip_serializing)]
      pub bad_skip_ser: Option<String>,
      #[serde(skip)]
      pub bad_skip: Option<String>,
    }
    `,
    'SampleInfoResponse',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('SampleInfoResponse.ok_nullable', respStruct.get('ok_nullable'), { isRequest: false }),
    [],
  )
  for (const [field, expectedText] of [
    ['bad_skip_if', 'skip_serializing_if'],
    ['bad_skip_ser', 'skip_serializing'],
    ['bad_skip', 'serde(skip)'],
  ]) {
    assert.ok(
      validateSharedIpcFieldSerde(`SampleInfoResponse.${field}`, respStruct.get(field), { isRequest: false }).some(
        (m) => m.includes(expectedText),
      ),
      `${field} must reject ${expectedText}`,
    )
  }
})

test('fails closed on R5 custom default, R6 serializable double_option, and R7 deserializable response Option<T>', () => {
  // R5: distinguish bare `default` from custom `default = "fn"`; three-state fields only accept bare `default`.
  const bareParsed = parseRustSerdeFieldAttributes('#[serde(default, deserialize_with = "double_option")]')
  assert.equal(bareParsed.hasBareDefault, true)
  assert.equal(bareParsed.hasCustomDefault, false)

  const customParsed = parseRustSerdeFieldAttributes(
    '#[serde(default = "clear_provider", deserialize_with = "double_option")]',
  )
  assert.equal(customParsed.hasBareDefault, false)
  assert.equal(customParsed.hasCustomDefault, true)
  assert.equal(customParsed.hasDefault, true)

  const customThreeState = rustStructFieldDeclarations(
    `
    pub struct CustomDefaultRequest {
      #[serde(default = "clear_provider", deserialize_with = "double_option")]
      pub provider_id: Option<Option<String>>,
      #[serde(default = "clear_label", skip_serializing_if = "Option::is_none", deserialize_with = "patch_nullable")]
      pub label: Option<RequiredNullable<String>>,
      #[serde(default = "fallback_name")]
      pub name: Option<String>,
    }
    `,
    'CustomDefaultRequest',
  )
  for (const field of ['provider_id', 'label', 'name']) {
    const decl = customThreeState.get(field)
    assert.ok(
      validateSharedIpcFieldSerde(`CustomDefaultRequest.${field}`, decl, { isRequest: true }).some((m) =>
        m.includes('default = "..."'),
      ),
      `${field} must reject custom default function`,
    )
    assert.equal(
      rustIpcFieldExpectation(decl.type, { isRequest: true, serde: decl.serde }),
      null,
      `${field} expectation must fail closed on custom default`,
    )
  }

  // R6: double_option on a Serialize-deriving struct requires skip_serializing_if = "Option::is_none";
  // Deserialize-only structs do not require it.
  const doubleOptSer = rustStructFieldDeclarations(
    `
    pub struct SerializableUpdateRequest {
      #[serde(default, deserialize_with = "double_option")]
      pub missing_skip: Option<Option<String>>,
      #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "double_option")]
      pub with_skip: Option<Option<String>>,
    }
    `,
    'SerializableUpdateRequest',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('SerializableUpdateRequest.missing_skip', doubleOptSer.get('missing_skip'), {
      isRequest: true,
      structDerivesSerialize: false,
      structDerivesDeserialize: true,
    }),
    [],
  )
  assert.ok(
    validateSharedIpcFieldSerde('SerializableUpdateRequest.missing_skip', doubleOptSer.get('missing_skip'), {
      isRequest: true,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
    }).some((m) => m.includes('skip_serializing_if = "Option::is_none"')),
  )
  assert.equal(
    rustIpcFieldExpectation('Option<Option<String>>', {
      isRequest: true,
      structDerivesSerialize: true,
      serde: doubleOptSer.get('missing_skip').serde,
    }),
    null,
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('SerializableUpdateRequest.with_skip', doubleOptSer.get('with_skip'), {
      isRequest: true,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
    }),
    [],
  )
  assert.deepEqual(
    rustIpcFieldExpectation('Option<Option<String>>', {
      isRequest: true,
      structDerivesSerialize: true,
      serde: doubleOptSer.get('with_skip').serde,
    }),
    { optional: true, type: 'string | null', nullable: true },
  )

  // R7: Response structs deriving Deserialize require deserialize_required_nullable on Option<T>;
  // Serialize-only Response structs do not.
  const deserResp = rustStructFieldDeclarations(
    `
    pub struct DeviceInfoResponse {
      pub revoked_at: Option<i64>,
      #[serde(deserialize_with = "deserialize_required_nullable")]
      pub last_seen_at: Option<i64>,
    }
    `,
    'DeviceInfoResponse',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('DeviceInfoResponse.revoked_at', deserResp.get('revoked_at'), {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: false,
    }),
    [],
  )
  assert.ok(
    validateSharedIpcFieldSerde('DeviceInfoResponse.revoked_at', deserResp.get('revoked_at'), {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
    }).some((m) => m.includes('deserialize_required_nullable')),
  )
  assert.equal(
    rustIpcFieldExpectation('Option<i64>', {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
      serde: deserResp.get('revoked_at').serde,
    }),
    null,
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('DeviceInfoResponse.last_seen_at', deserResp.get('last_seen_at'), {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
    }),
    [],
  )
  assert.deepEqual(
    rustIpcFieldExpectation('Option<i64>', {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
      serde: deserResp.get('last_seen_at').serde,
    }),
    { optional: false, type: 'number | null', nullable: true },
  )
})

test('validates OverrideField patch structs fail-closed and maps typed map keys and provider registry aliases', () => {
  const overrides = rustStructFieldDeclarations(
    `
    pub struct ProviderCapabilityOverrides {
      #[serde(skip_serializing_if = "OverrideField::is_unset")]
      supports_tools: OverrideField<bool>,
      #[serde(skip_serializing_if = "OverrideField::is_unset")]
      default_effort: OverrideField<Option<ThinkingEffort>>,
      missing_skip: OverrideField<bool>,
      #[serde(default, skip_serializing_if = "OverrideField::is_unset")]
      bad_field_default: OverrideField<bool>,
      #[serde(deserialize_with = "double_option", skip_serializing_if = "OverrideField::is_unset")]
      bad_deserialize_with: OverrideField<bool>,
      #[serde(deserialize_with = r#"decode_default"#, skip_serializing_if = "OverrideField::is_unset")]
      bad_raw_deserialize_with: OverrideField<bool>,
      #[serde(serialize_with = "encode_as_text", skip_serializing_if = "OverrideField::is_unset")]
      bad_serialize_with: OverrideField<bool>,
      #[serde(serialize_with = r#"encode_as_text"#, skip_serializing_if = "OverrideField::is_unset")]
      bad_raw_serialize_with: OverrideField<bool>,
    }
    `,
    'ProviderCapabilityOverrides',
  )
  assert.deepEqual(
    validateSharedIpcFieldSerde('ProviderCapabilityOverrides.supports_tools', overrides.get('supports_tools'), {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: true,
      isOverrideStruct: true,
    }),
    [],
  )
  assert.deepEqual(
    rustIpcFieldExpectation('OverrideField<bool>', {
      structDerivesSerialize: true,
      isOverrideStruct: true,
      serde: overrides.get('supports_tools').serde,
    }),
    { optional: true, type: 'boolean', nullable: false },
  )
  assert.deepEqual(
    rustIpcFieldExpectation('OverrideField<Option<ThinkingEffort>>', {
      structDerivesSerialize: true,
      isOverrideStruct: true,
      serde: overrides.get('default_effort').serde,
    }),
    { optional: true, type: 'ThinkingEffort | null', nullable: true },
  )
  // Missing OverrideField::is_unset on serializable override struct -> fail closed.
  assert.ok(
    validateSharedIpcFieldSerde('ProviderCapabilityOverrides.missing_skip', overrides.get('missing_skip'), {
      structDerivesSerialize: true,
      isOverrideStruct: true,
    }).some((m) => m.includes('OverrideField::is_unset')),
  )
  assert.equal(
    rustIpcFieldExpectation('OverrideField<bool>', {
      structDerivesSerialize: true,
      isOverrideStruct: true,
      serde: overrides.get('missing_skip').serde,
    }),
    null,
  )
  // OverrideField outside a valid all-OverrideField struct -> fail closed.
  assert.ok(
    validateSharedIpcFieldSerde('MixedStruct.supports_tools', overrides.get('supports_tools'), {
      structDerivesSerialize: true,
      isOverrideStruct: false,
    }).some((m) => m.includes('不是合法的全 OverrideField 补丁对象')),
  )
  assert.equal(
    rustIpcFieldExpectation('OverrideField<bool>', {
      structDerivesSerialize: true,
      isOverrideStruct: false,
      serde: overrides.get('supports_tools').serde,
    }),
    null,
  )
  // Field-level serde(default) on OverrideField -> fail closed.
  assert.ok(
    validateSharedIpcFieldSerde('ProviderCapabilityOverrides.bad_field_default', overrides.get('bad_field_default'), {
      structDerivesSerialize: true,
      isOverrideStruct: true,
    }).some((m) => m.includes('禁止字段级 serde(default)')),
  )
  // R1: Custom serde(deserialize_with) — both plain and raw Rust string literals — fail closed.
  assert.equal(overrides.get('bad_deserialize_with').serde.hasDeserializeWith, true)
  assert.equal(overrides.get('bad_deserialize_with').serde.deserializeWith, 'double_option')
  assert.equal(overrides.get('bad_raw_deserialize_with').serde.hasDeserializeWith, true)
  assert.equal(overrides.get('bad_raw_deserialize_with').serde.deserializeWith, null)
  for (const fieldName of ['bad_deserialize_with', 'bad_raw_deserialize_with']) {
    assert.ok(
      validateSharedIpcFieldSerde(`ProviderCapabilityOverrides.${fieldName}`, overrides.get(fieldName), {
        structDerivesSerialize: true,
        isOverrideStruct: true,
      }).some((m) => m.includes('deserialize_with')),
    )
    assert.equal(
      rustIpcFieldExpectation('OverrideField<bool>', {
        structDerivesSerialize: true,
        isOverrideStruct: true,
        serde: overrides.get(fieldName).serde,
      }),
      null,
    )
  }
  // R2: Custom serde(serialize_with) — both plain and raw Rust string literals — fail closed.
  assert.equal(overrides.get('bad_serialize_with').serde.hasSerializeWith, true)
  assert.equal(overrides.get('bad_serialize_with').serde.serializeWith, 'encode_as_text')
  assert.equal(overrides.get('bad_raw_serialize_with').serde.hasSerializeWith, true)
  assert.equal(overrides.get('bad_raw_serialize_with').serde.serializeWith, null)
  for (const fieldName of ['bad_serialize_with', 'bad_raw_serialize_with']) {
    assert.ok(
      validateSharedIpcFieldSerde(`ProviderCapabilityOverrides.${fieldName}`, overrides.get(fieldName), {
        structDerivesSerialize: true,
        isOverrideStruct: true,
      }).some((m) => m.includes('serialize_with')),
    )
    assert.equal(
      rustIpcFieldExpectation('OverrideField<bool>', {
        structDerivesSerialize: true,
        isOverrideStruct: true,
        serde: overrides.get(fieldName).serde,
      }),
      null,
    )
  }

  // Typed enum map keys & provider registry aliases & JsonValue equivalence (including nullable unions).
  assert.equal(rustIpcTypeToExpectedTs('BTreeMap<ApiFormat, String>'), 'Partial<Record<ProviderApiFormat, string>>')
  assert.equal(rustIpcTypeToExpectedTs('CredentialKind'), 'ProviderCredentialKind')
  assert.equal(rustIpcTypeToExpectedTs('TransportProfile'), 'ProviderTransportProfile')
  assert.equal(tsTypeMatchesExpected('JsonValue', 'unknown'), true)
  assert.equal(tsTypeMatchesExpected('JsonValue | null', 'unknown | null'), true)
  assert.equal(tsTypeMatchesExpected('null | JsonValue', 'unknown | null'), true)
  assert.equal(tsTypeMatchesExpected('JsonValue | unknown', 'unknown | null'), false)
  assert.equal(tsTypeMatchesExpected('unknown', 'JsonValue'), false)
})

test('allows simple bidirectional snake_case field rename and rejects asymmetric, raw, camelCase, or duplicate renames', () => {
  const fields = rustStructFieldDeclarations(
    `
    pub struct ToolCallInfoResponse {
      #[serde(rename = "type")]
      pub kind: ToolCallKind,
      #[serde(rename(deserialize = "label"))]
      pub asym_de: String,
      #[serde(rename(serialize = "label"))]
      pub asym_ser: String,
      #[serde(rename(serialize = "label", deserialize = "label"))]
      pub asym_both: String,
      #[serde(rename = r#"type"#)]
      pub raw_str: String,
      #[serde(rename = "camelCase")]
      pub camel_key: String,
      #[serde(rename = "a", rename = "b")]
      pub dup_rename: String,
    }
    `,
    'ToolCallInfoResponse',
  )
  assert.equal(fields.get('kind').serde.fieldRename, 'type')
  assert.equal(fields.get('kind').serde.hasUnsupportedFieldRename, false)
  assert.deepEqual(
    validateSharedIpcFieldSerde('ToolCallInfoResponse.kind', fields.get('kind'), {
      isRequest: false,
      structDerivesSerialize: true,
      structDerivesDeserialize: false,
    }),
    [],
  )

  for (const badField of ['asym_de', 'asym_ser', 'asym_both', 'raw_str', 'camel_key', 'dup_rename']) {
    const decl = fields.get(badField)
    assert.equal(decl.serde.fieldRename, null, `${badField} must not yield fieldRename`)
    assert.equal(decl.serde.hasUnsupportedFieldRename, true, `${badField} must flag hasUnsupportedFieldRename`)
    assert.ok(
      validateSharedIpcFieldSerde(`ToolCallInfoResponse.${badField}`, decl, {
        isRequest: false,
        structDerivesSerialize: true,
        structDerivesDeserialize: false,
      }).some((m) => m.includes('serde(rename)')),
      `${badField} must fail validateSharedIpcFieldSerde`,
    )
  }
})

test('validates closed integer enums strictly across From/TryFrom match arms and TS numeric literal unions', () => {
  const validSource = `
    #[derive(Debug, Clone, Copy, Serialize, Deserialize)]
    #[serde(try_from = "i32", into = "i32")]
    pub enum MessageRating {
      Negative,
      Positive,
    }
    impl TryFrom<i32> for MessageRating {
      type Error = String;
      fn try_from(value: i32) -> Result<Self, Self::Error> {
        match value {
          -1 => Ok(Self::Negative),
          1 => Ok(Self::Positive),
          _ => Err(format!("invalid {value}")),
        }
      }
    }
    impl From<MessageRating> for i32 {
      fn from(rating: MessageRating) -> Self {
        match rating {
          MessageRating::Negative => -1,
          MessageRating::Positive => 1,
        }
      }
    }
  `
  const [validDecl] = rustEnumDeclarations(validSource)
  assert.deepEqual(rustIntegerEnumWireValues(validSource, validDecl), [-1, 1])
  assert.deepEqual(typescriptNumberUnionValues('-1 | 1'), [-1, 1])
  assert.deepEqual(typescriptNumberUnionValues('| -1\n| 1'), [-1, 1])
  assert.equal(typescriptNumberUnionValues('1 | 1'), null)
  assert.equal(typescriptNumberUnionValues('number'), null)
  assert.equal(typescriptNumberUnionValues("'-1' | '1'"), null)

  // Multi-pattern arm `0 | 1 => Ok(...)` must fail closed.
  const multiPattern = validSource.replace('1 => Ok(Self::Positive),', '0 | 1 => Ok(Self::Positive),')
  assert.equal(rustIntegerEnumWireValues(multiPattern, rustEnumDeclarations(multiPattern)[0]), null)

  // Range arm `1..=2 => Ok(...)` must fail closed.
  const rangePattern = validSource.replace('1 => Ok(Self::Positive),', '1..=2 => Ok(Self::Positive),')
  assert.equal(rustIntegerEnumWireValues(rangePattern, rustEnumDeclarations(rangePattern)[0]), null)

  // Missing catch-all Err arm must fail closed.
  const noFallback = validSource.replace('_ => Err(format!("invalid {value}")),', '')
  assert.equal(rustIntegerEnumWireValues(noFallback, rustEnumDeclarations(noFallback)[0]), null)

  // Non-JS-safe integer width `i64` must fail closed.
  const wideInt = validSource.replaceAll('i32', 'i64')
  assert.equal(rustIntegerEnumWireValues(wideInt, rustEnumDeclarations(wideInt)[0]), null)

  // Mismatched From vs TryFrom values must fail closed.
  const mismatch = validSource.replace('MessageRating::Positive => 1,', 'MessageRating::Positive => 2,')
  assert.equal(rustIntegerEnumWireValues(mismatch, rustEnumDeclarations(mismatch)[0]), null)
})

test('parses tagged data-carrying enums, rejects unsupported container/variant attrs, and parses TS discriminated unions', () => {
  const rustSource = `
    #[derive(Debug, Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
    pub enum ApprovalDecisionInput {
      Approve {},
      Deny { reason: RequiredNullable<String> },
      Respond { response: String },
    }

    #[derive(Debug, Deserialize)]
    #[serde(tag = "kind", rename_all_fields = "camelCase", deny_unknown_fields)]
    pub enum BadContainerAttr {
      A { some_field: String },
    }

    #[derive(Debug, Deserialize)]
    #[serde(tag = "kind", deny_unknown_fields)]
    pub enum BadVariantAttr {
      #[serde(alias = "ok")]
      Ok {},
      #[serde(rename(deserialize = "no"))]
      No {},
    }
  `
  const [good, badContainer, badVariant] = rustEnumDeclarations(rustSource)
  assert.equal(good.serde.tag, 'kind')
  assert.equal(good.serde.hasDenyUnknownFields, true)
  assert.equal(good.serde.hasUnsupportedContainerAttr, false)
  assert.equal(good.variants[0].kind, 'struct')
  assert.equal(good.variants[0].wireName, 'approve')
  assert.equal(badContainer.serde.hasUnsupportedContainerAttr, true)
  assert.equal(badVariant.variants[0].hasUnsupportedVariantAttr, true)
  assert.equal(badVariant.variants[1].hasUnsupportedRename, true)

  const tsSource = `
    export type MessageFileUploadSource =
      | {
          kind: 'path'
          file_path: string
        }
      | {
          kind: 'bytes'
          file_name: string
          data_base64: string
        }

    export type PreferenceKey = 'shell' | 'sandbox.enabled'
    export interface PreferenceValueByKey {
      shell: ShellType | null
      'sandbox.enabled': SandboxMode | null
    }
    export type PreferenceInfoResponse<K extends PreferenceKey = PreferenceKey> = {
      [P in K]: { key: P; value: PreferenceValueByKey[P] }
    }[K]
    export interface PreferenceReadRequest<K extends PreferenceKey = PreferenceKey> {
      key: K
    }
  `
  const aliases = typescriptTypeAliases(tsSource)
  const uploadVariants = parseTsDiscriminatedUnion(aliases.get('MessageFileUploadSource'), 'kind', {
    tsAliases: aliases,
    tsSource,
    aliasName: 'MessageFileUploadSource',
  })
  assert.deepEqual([...uploadVariants.keys()], ['path', 'bytes'])
  assert.deepEqual([...uploadVariants.get('bytes').keys()], ['file_name', 'data_base64'])

  const prefVariants = parseTsDiscriminatedUnion(aliases.get('PreferenceInfoResponse'), 'key', {
    tsAliases: aliases,
    tsSource,
    aliasName: 'PreferenceInfoResponse',
  })
  assert.deepEqual([...prefVariants.keys()], ['shell', 'sandbox.enabled'])
  assert.equal(prefVariants.get('sandbox.enabled').get('value').type, 'SandboxMode | null')

  assert.equal(typescriptInterfaceGenericBounds(tsSource, 'PreferenceReadRequest').get('K'), 'PreferenceKey')

  // Rejects optional tag, duplicate tag, and empty middle branch.
  assert.equal(parseTsDiscriminatedUnion("{ kind?: 'a' }", 'kind'), null)
  assert.equal(parseTsDiscriminatedUnion("{ kind: 'a' } | { kind: 'a'; x: string }", 'kind'), null)
  assert.equal(parseTsDiscriminatedUnion("{ kind: 'a' } | | { kind: 'b' }", 'kind'), null)
})

test('enforces 5-way preference key consistency across Key, as_str, Update, Response, into_storage, and decode_preference', () => {
  const realCore = readFileSync(new URL('../src-tauri/crates/core/src/ipc/preference.rs', import.meta.url), 'utf8')
  const realShell = readFileSync(new URL('../src-tauri/src/commands/preference.rs', import.meta.url), 'utf8')
  assert.deepEqual(validatePreferenceKeyConsistency(realCore, realShell), [])

  const coreBase = `
    #[derive(Debug, Clone, Copy, Deserialize, Serialize)]
    pub enum PreferenceKey {
      #[serde(rename = "shell")]
      Shell,
      #[serde(rename = "sandbox.enabled")]
      SandboxMode,
      #[serde(rename = "autoreview.model")]
      AutoReviewModel,
    }
    impl PreferenceKey {
      pub const fn as_str(self) -> &'static str {
        match self {
          Self::Shell => "shell",
          Self::SandboxMode => "sandbox.enabled",
          Self::AutoReviewModel => "autoreview.model",
        }
      }
    }
    #[derive(Debug, Deserialize)]
    #[serde(tag = "key", deny_unknown_fields)]
    pub enum PreferenceUpdateRequest {
      #[serde(rename = "shell")]
      Shell { value: ShellType },
      #[serde(rename = "sandbox.enabled")]
      SandboxMode { value: SandboxMode },
      #[serde(rename = "autoreview.model")]
      AutoReviewModel { value: RequiredNullable<PreferenceModelSelectionRequest> },
    }
    #[derive(Debug, Serialize)]
    #[serde(tag = "key", content = "value")]
    pub enum PreferenceInfoResponse {
      #[serde(rename = "shell")]
      Shell(Option<ShellType>),
      #[serde(rename = "sandbox.enabled")]
      SandboxMode(Option<SandboxMode>),
      #[serde(rename = "autoreview.model")]
      AutoReviewModel(Option<PreferenceModelSelectionInfoResponse>),
    }
  `
  const shellBase = `
    fn decode_preference(key: PreferenceKey, raw: Option<String>) -> Result<PreferenceInfoResponse, String> {
      Ok(match key {
        PreferenceKey::Shell => PreferenceInfoResponse::Shell(None),
        PreferenceKey::SandboxMode => {
          PreferenceInfoResponse::SandboxMode(None)
        }
        PreferenceKey::AutoReviewModel => PreferenceInfoResponse::AutoReviewModel(None),
      })
    }
    fn into_storage(request: PreferenceUpdateRequest) -> Result<(PreferenceKey, Option<String>), String> {
      Ok(match request {
        PreferenceUpdateRequest::Shell { value } => {
          let v = value;
          (PreferenceKey::Shell, Some(v.into()))
        }
        PreferenceUpdateRequest::SandboxMode { value } => (PreferenceKey::SandboxMode, Some(value.as_str().into())),
        PreferenceUpdateRequest::AutoReviewModel { value } => (
          PreferenceKey::AutoReviewModel,
          encode_model_selection(PreferenceKey::AutoReviewModel, value.0)?,
        ),
      })
    }
  `
  assert.deepEqual(validatePreferenceKeyConsistency(coreBase, shellBase), [])

  // 1. Missing variant in PreferenceUpdateRequest
  const missingUpdate = coreBase.replace(
    '#[serde(rename = "sandbox.enabled")]\n      SandboxMode { value: SandboxMode },',
    '',
  )
  assert.ok(
    validatePreferenceKeyConsistency(missingUpdate, shellBase).some((m) =>
      m.includes('PreferenceUpdateRequest 缺少变体 SandboxMode'),
    ),
  )

  // 2. Wire key drift in PreferenceInfoResponse
  const driftedResp = coreBase.replace(
    '#[serde(rename = "sandbox.enabled")]\n      SandboxMode(Option<SandboxMode>),',
    '#[serde(rename = "sandbox.mode")]\n      SandboxMode(Option<SandboxMode>),',
  )
  assert.ok(
    validatePreferenceKeyConsistency(driftedResp, shellBase).some((m) =>
      m.includes('PreferenceInfoResponse::SandboxMode wire key 不一致'),
    ),
  )

  // 3. Wire key drift in PreferenceKey::as_str
  const driftedAsStr = coreBase.replace('Self::SandboxMode => "sandbox.enabled",', 'Self::SandboxMode => "sandbox",')
  assert.ok(
    validatePreferenceKeyConsistency(driftedAsStr, shellBase).some((m) =>
      m.includes('PreferenceKey::as_str::SandboxMode wire key 不一致'),
    ),
  )

  // 4a. Cross-wired key in into_storage tuple
  const crossStorage = shellBase.replace(
    '(PreferenceKey::SandboxMode, Some(value.as_str().into()))',
    '(PreferenceKey::Shell, Some(value.as_str().into()))',
  )
  assert.ok(
    validatePreferenceKeyConsistency(coreBase, crossStorage).some((m) =>
      m.includes('into_storage::SandboxMode 误映射到 PreferenceKey::Shell'),
    ),
  )

  // 4b. Cross-wired helper arg in into_storage arm body
  const crossHelper = shellBase.replace(
    'encode_model_selection(PreferenceKey::AutoReviewModel, value.0)?',
    'encode_model_selection(PreferenceKey::Shell, value.0)?',
  )
  assert.ok(
    validatePreferenceKeyConsistency(coreBase, crossHelper).some((m) =>
      m.includes('into_storage::AutoReviewModel 分支体内引用了不匹配的 PreferenceKey::Shell'),
    ),
  )

  // 5. Cross-wired decode_preference arm
  const crossDecode = shellBase.replace(
    'PreferenceKey::SandboxMode => {\n          PreferenceInfoResponse::SandboxMode(None)',
    'PreferenceKey::SandboxMode => {\n          PreferenceInfoResponse::Shell(None)',
  )
  assert.ok(
    validatePreferenceKeyConsistency(coreBase, crossDecode).some((m) =>
      m.includes('decode_preference::SandboxMode 误返回 PreferenceInfoResponse::Shell'),
    ),
  )
})

test('meridian#258 R1/R2/R3: rejects transformed integer-enum scrutinees, whitespace in tag/content, and raw/unparseable fields', () => {
  // R1: From/TryFrom match must directly match the untouched parameter.
  const validIntEnum = `
    #[derive(Debug, Clone, Copy, Serialize, Deserialize)]
    #[serde(try_from = "i32", into = "i32")]
    pub enum MessageRating {
      Negative,
      Positive,
    }
    impl TryFrom<i32> for MessageRating {
      type Error = String;
      fn try_from(value: i32) -> Result<Self, Self::Error> {
        match value {
          -1 => Ok(Self::Negative),
          1 => Ok(Self::Positive),
          _ => Err(format!("invalid {value}")),
        }
      }
    }
    impl From<MessageRating> for i32 {
      fn from(rating: MessageRating) -> Self {
        match rating {
          MessageRating::Negative => -1,
          MessageRating::Positive => 1,
        }
      }
    }
  `
  const [validDecl] = rustEnumDeclarations(validIntEnum)
  assert.deepEqual(rustIntegerEnumWireValues(validIntEnum, validDecl), [-1, 1])

  const transformedScrutinee = validIntEnum.replace('match value {', 'match value.signum() {')
  assert.equal(rustIntegerEnumWireValues(transformedScrutinee, rustEnumDeclarations(transformedScrutinee)[0]), null)

  const preTransformed = validIntEnum.replace('match value {', 'let value = value.signum();\n        match value {')
  assert.equal(rustIntegerEnumWireValues(preTransformed, rustEnumDeclarations(preTransformed)[0]), null)

  const postTransformedFrom = validIntEnum.replace(
    'MessageRating::Positive => 1,\n        }',
    'MessageRating::Positive => 1,\n        } * 1',
  )
  assert.equal(rustIntegerEnumWireValues(postTransformedFrom, rustEnumDeclarations(postTransformedFrom)[0]), null)

  // R2: serde tag / content must not trim whitespace away.
  const [badTag, badContent, badRenameAll] = rustEnumDeclarations(`
    #[derive(Serialize)]
    #[serde(tag = "type ", rename_all = "snake_case")]
    pub enum BadTagSpace {
      ImageUrl { image_url: String },
    }
    #[derive(Serialize)]
    #[serde(tag = "key", content = " value")]
    pub enum BadContentSpace {
      Shell(Option<String>),
    }
    #[derive(Serialize)]
    #[serde(rename_all = "snake_case ")]
    pub enum BadRenameAllSpace {
      Alpha,
    }
  `)
  assert.equal(badTag.serde.tag, null)
  assert.equal(badTag.serde.hasUnsupportedContainerAttr, true)
  assert.equal(badContent.serde.content, null)
  assert.equal(badContent.serde.hasUnsupportedContainerAttr, true)
  assert.equal(badRenameAll.serde.renameAll, null)
  assert.equal(badRenameAll.serde.hasUnsupportedRenameAll, true)

  // R3: raw identifiers (r#type) are mapped to their wire key ("type") and unparseable fields fail closed.
  const [enumWithRawAndBad] = rustEnumDeclarations(`
    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
    pub enum ApprovalDecisionInput {
      Approve { r#type: String },
      Broken { unexpected_macro!(x) },
    }
  `)
  assert.equal(enumWithRawAndBad.variants[0].fields.get('type')?.type, 'String')
  assert.equal(enumWithRawAndBad.variants[0].fields.get('type')?.isRawIdent, true)
  assert.deepEqual(enumWithRawAndBad.variants[0].unparseableFields, [])
  assert.equal(enumWithRawAndBad.variants[1].unparseableFields.length, 1)

  const structWithRaw = rustStructFieldDeclarations(
    `
    pub struct RawFieldStruct {
      pub r#type: String,
    }
    `,
    'RawFieldStruct',
  )
  assert.equal(structWithRaw.get('type')?.type, 'String')
  assert.equal(structWithRaw.get('type')?.isRawIdent, true)
  assert.deepEqual(structWithRaw.unparseableFields, [])

  const structWithUnparseable = rustStructFieldDeclarations(
    `
    pub struct BrokenFieldStruct {
      pub ok: String,
      weird_macro!(bar),
    }
    `,
    'BrokenFieldStruct',
  )
  assert.equal(structWithUnparseable.unparseableFields.length, 1)

  // Tuple structs followed by `impl` must not read the `impl` block as struct fields.
  assert.equal(
    rustStructFieldDeclarations(
      `
      pub struct I64String(pub i64);
      impl I64String {
        pub const fn get(self) -> i64 { self.0 }
      }
      `,
      'I64String',
    ),
    null,
  )
})

test('meridian#258 R4: tuple struct I64String keeps fieldDecls === null while branded export check runs before skip', () => {
  const ipcMod = readFileSync(new URL('../src-tauri/crates/core/src/ipc/mod.rs', import.meta.url), 'utf8')
  const typesTs = readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8')
  const guardSrc = readFileSync(new URL('./check-model-contracts.mjs', import.meta.url), 'utf8')

  const i64Decl = rustStructDeclarations(ipcMod).find((d) => d.name === 'I64String' && d.isPublic)
  assert.ok(i64Decl, 'I64String must be discovered as a public struct declaration')
  assert.equal(rustStructFieldDeclarations(ipcMod, 'I64String'), null)
  assert.match(typesTs, /export\s+type\s+\{\s*I64String\s*\}\s+from\s+['"]\.\/lib\/i64['"]/)

  const i64CheckIdx = guardSrc.indexOf("if (name === 'I64String')")
  const fieldDeclsSkipIdx = guardSrc.indexOf('if (fieldDecls == null) continue')
  assert.ok(i64CheckIdx > 0, 'check-model-contracts.mjs must check I64String branded export')
  assert.ok(fieldDeclsSkipIdx > 0, 'check-model-contracts.mjs must skip tuple structs after primitive checks')
  assert.ok(
    i64CheckIdx < fieldDeclsSkipIdx,
    'I64String branded export check must run before `if (fieldDecls == null) continue`',
  )
})
