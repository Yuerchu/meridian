import { INVOKE_RESPONSE_SCHEMA_COMMAND_COUNT, invokeResponseSchemaDocument } from './invoke-response-schema.generated'
import { assertInvokeResponse } from './invoke-response-schema'
import { demoLocalModel } from '@/dev/demo/local-model'

function validate(command: string, value: unknown, args?: Record<string, unknown>) {
  assertInvokeResponse(command, args, value)
}

describe('invoke response schema', () => {
  it('covers every invoke declared by api.ts', () => {
    expect(INVOKE_RESPONSE_SCHEMA_COMMAND_COUNT).toBe(278)
    expect(Object.keys(invokeResponseSchemaDocument.commands)).toHaveLength(278)
    expect(() => validate('toString', 'prototype value')).toThrow('No response schema is registered')
  })

  it('validates local model metadata and nested native enum boundaries', () => {
    const info = demoLocalModel('C:/Models/test.litertlm', 'gpu')
    expect(() => validate('test_local_model', info)).not.toThrow()
    expect(() => validate('get_provider_local_model', info)).not.toThrow()
    expect(() => validate('test_local_model', { ...info, resolved_backend: 'guessed' })).toThrow()
    expect(() =>
      validate('test_local_model', { ...info, modalities: [{ ...info.modalities[0], npu_brand: 'future-vendor' }] }),
    ).toThrow()
    expect(() => validate('test_local_model', { ...info, raw_metadata: '{}' })).toThrow()
    const { runtime_version: _version, ...missingVersion } = info
    expect(() => validate('test_local_model', missingVersion)).toThrow()
  })

  // A rebuilt queue takes its times and escalation kinds from this answer, so
  // both are part of the exact shape rather than something to default.
  it('requires the asked time and a known escalation kind on pending approvals', () => {
    const row = {
      approval_id: 'a',
      conversation_id: 'c',
      assistant_message_id: 'm',
      provider_call_id: 'p',
      tool_name: 'run_command',
      arguments: '{}',
      retry: { kind: 'settings_unreadable', reason: 'database is locked', origin_call_id: 'p' },
      acp_escalation: null,
      asked_at: 1_700_000_000_000,
      bubbled: false,
      parent_call_id: null,
      sub_conversation_id: null,
    }
    expect(() => validate('list_pending_approvals', [row])).not.toThrow()
    const { asked_at: _omitted, ...withoutTime } = row
    expect(() => validate('list_pending_approvals', [withoutTime])).toThrow()
    expect(() => validate('list_pending_approvals', [{ ...row, retry: { ...row.retry, kind: 'guessed' } }])).toThrow()
    expect(() => validate('list_provider_models', [])).not.toThrow()
    expect(() => validate('list_provider_models', [{ id: 'm', name: 'm', extra: 1 }])).toThrow()
  })

  it('validates composer draft responses exactly', () => {
    expect(() => validate('get_composer_draft', null)).not.toThrow()
    expect(() => validate('set_composer_draft', { applied: true, revision: 2 })).not.toThrow()
    expect(() => validate('delete_composer_draft', { applied: false, revision: 9, extra: 1 })).toThrow()
    expect(() => validate('get_composer_draft', { body: 'x' })).toThrow()
  })

  it('validates void and primitive responses instead of trusting a generic', () => {
    expect(() => validate('delete_conversation', null)).not.toThrow()
    expect(() => validate('delete_secret', true)).not.toThrow()
    expect(() => validate('open_acp_session', 'session-1')).not.toThrow()
    expect(() => validate('test_voice_echo', 42)).not.toThrow()

    expect(() => validate('delete_conversation', undefined)).toThrow('must be null')
    expect(() => validate('delete_secret', 1)).toThrow('must be a boolean')
    expect(() => validate('test_voice_echo', Number.NaN)).toThrow('must be a finite number')
  })

  it('rejects missing and unknown fields in nested entity responses', () => {
    const insets = { top: 0, right: 0, bottom: 12, left: 0, ime_bottom: 12 }
    expect(() => validate('get_window_insets', insets)).not.toThrow()
    expect(() => validate('get_window_insets', { ...insets, future: true })).toThrow('unknown field "future"')

    const { bottom: _bottom, ...missing } = insets
    expect(() => validate('get_window_insets', missing)).toThrow('bottom must be present')
  })

  it('keeps closed enums closed', () => {
    expect(() => validate('get_platform', 'windows')).not.toThrow()
    expect(() => validate('get_platform', 'unknown')).toThrow('does not match any allowed shape')
  })

  it('requires canonical decimal strings throughout nullable nested responses', () => {
    const balance = {
      is_available: true,
      accounts: [
        {
          currency: 'USD',
          total_balance: '12.34',
          granted_balance: null,
          topped_up_balance: '0',
        },
      ],
    }
    expect(() => validate('get_provider_balance', balance)).not.toThrow()
    expect(() => validate('get_provider_balance', null)).not.toThrow()
    expect(() =>
      validate('get_provider_balance', {
        ...balance,
        accounts: [{ ...balance.accounts[0], total_balance: '012.34' }],
      }),
    ).toThrow('canonical decimal string')
    expect(() =>
      validate('get_provider_balance', {
        ...balance,
        accounts: [{ ...balance.accounts[0], total_balance: 12.34 }],
      }),
    ).toThrow('canonical decimal string')
  })

  it('allows omitted optional fields but validates them when present', () => {
    const profile = {
      id: 'profile-1',
      name: 'Model One',
      canonical_id: null,
      capability_domain: 'chat',
      family: null,
      icon: null,
      routing_policy: 'sticky_manual',
      is_archived: false,
      context_window: 128_000,
      compact_threshold: 100_000,
      max_output_tokens: null,
      input_price: '1.25',
      output_price: '2.5',
      cache_read_price: null,
      cache_write_price: null,
      cache_write_1h_price: null,
      cache_ttl: null,
      pricing_tiers: [],
      capability_overrides: { supports_tools: true },
      derived_capabilities: null,
      capability_source: null,
      model_count: 1,
      created_at: 1,
      updated_at: 1,
    }
    const model = {
      id: 'config-1',
      provider_id: 'provider-1',
      model_id: 'model-1',
      profile,
      protocol_override: null,
      is_enabled: true,
      priority: 100,
      capability_overrides: null,
      overrides_pricing: false,
      input_price: null,
      output_price: null,
      cache_read_price: null,
      cache_write_price: null,
      cache_write_1h_price: null,
      pricing_tiers: [],
      server_tools: null,
      server_tool_price: null,
      effective_pricing: {
        input_price: '1.25',
        output_price: '2.5',
        cache_read_price: null,
        cache_write_price: null,
        cache_write_1h_price: null,
        pricing_tiers: [],
        server_tool_price: null,
      },
      created_at: 1,
      updated_at: 1,
    }
    expect(() => validate('get_model_config', model)).not.toThrow()
    expect(() =>
      validate('get_model_config', {
        ...model,
        profile: { ...profile, capability_overrides: { supports_tools: true, supports_thinking: undefined } },
      }),
    ).toThrow('must be a boolean')
    expect(() =>
      validate('get_model_config', {
        ...model,
        profile: { ...profile, capability_overrides: { supports_tools: true, future: true } },
      }),
    ).toThrow('unknown field "future"')
  })

  it('validates recursive JsonValue and string-keyed records without accepting non-JSON values', () => {
    const tool = {
      server_id: 'server-1',
      server_name: 'docs',
      qualified_name: 'docs.search',
      name: 'search',
      description: 'Search docs',
      input_schema: { type: 'object', properties: { query: { type: 'string' } } },
      enabled: true,
      definition_tokens: 120,
      resolved_policy: {
        scope: 'local_only',
        loading: 'deferred',
        approval: 'request_approve',
        needs_always_reapproval: false,
      },
    }
    expect(() => validate('list_mcp_tools', [tool])).not.toThrow()
    expect(() => validate('list_mcp_tools', [{ ...tool, input_schema: { value: undefined } }])).toThrow(
      'must be a JSON value',
    )

    const sparse = Array.from({ length: 1 })
    delete sparse[0]
    expect(() => validate('list_mcp_tools', sparse)).toThrow('dense JSON array')

    const customTool = {
      id: 'tool-1',
      name: 'lookup',
      description: 'Lookup',
      parameters_schema: { type: 'object', required: ['query'] },
      command: 'lookup',
      args_template: null,
      execution: { kind: 'executable', program: 'lookup', args: [{ kind: 'parameter', name: 'query' }] },
      working_directory: null,
      timeout_ms: null,
      permission: 'ask',
      is_enabled: true,
      sort_order: 0,
      created_at: 1,
      updated_at: 1,
    }
    expect(() => validate('list_custom_tools', [customTool])).not.toThrow()
    expect(() => validate('list_custom_tools', [{ ...customTool, execution: null, is_enabled: false }])).not.toThrow()
    expect(() =>
      validate('list_custom_tools', [
        {
          ...customTool,
          execution: {
            kind: 'script',
            script: 'echo',
            args: [{ kind: 'json', extra: true }],
          },
        },
      ]),
    ).toThrow()
    expect(() =>
      validate('list_custom_tools', [
        {
          ...customTool,
          execution: {
            kind: 'executable',
            program: 'lookup',
            args: ['untyped'],
          },
        },
      ]),
    ).toThrow()
    expect(() => validate('list_custom_tools', [{ ...customTool, parameters_schema: { invalid: 1n } }])).toThrow(
      'must be a JSON value',
    )
  })

  it('correlates get_preference response key and value type with the request key', () => {
    const shellArgs = { request: { key: 'shell' } }
    expect(() => validate('get_preference', { key: 'shell', value: 'cmd' }, shellArgs)).not.toThrow()
    expect(() => validate('get_preference', { key: 'shell', value: null }, shellArgs)).not.toThrow()
    expect(() => validate('get_preference', { key: 'shell', value: 'auto' }, shellArgs)).toThrow(
      'does not match any allowed shape',
    )
    expect(() => validate('get_preference', { key: 'sandbox.enabled', value: 'auto' }, shellArgs)).toThrow(
      'must equal requested key',
    )
    expect(() => validate('get_preference', { key: 'shell', value: 'cmd', future: true }, shellArgs)).toThrow(
      'exact object',
    )

    const modelArgs = { request: { key: 'autoreview.model' } }
    expect(() =>
      validate('get_preference', { key: 'autoreview.model', value: { provider_id: 'p1', model_id: 'm1' } }, modelArgs),
    ).not.toThrow()
    expect(() =>
      validate(
        'get_preference',
        { key: 'autoreview.model', value: { provider_id: 'p1', model_id: 'm1', future: true } },
        modelArgs,
      ),
    ).toThrow('unknown field "future"')
  })

  it('validates typed media generation params strictly and preserves full i64 seeds via canonical strings', () => {
    const valid = {
      id: 'gen-1',
      capability_domain: 'image_gen',
      logical_model_id: null,
      deployment_id: null,
      provider_id: null,
      remote_model_id: 'gpt-image-1',
      protocol_id: 'openai_images',
      prompt: 'a cat',
      params: {
        aspect_ratio: '16:9',
        size: null,
        quality: null,
        count: 2,
        resolution: null,
        duration_seconds: null,
        seed: '42',
        generate_audio: null,
      },
      status: 'succeeded',
      progress_pct: 100,
      upstream_job_id: null,
      assets: [],
      error_message: null,
      conversation_id: null,
      source: 'studio',
      created_at: 1,
      updated_at: 2,
      completed_at: 2,
    }
    expect(() => validate('get_media_generation', valid)).not.toThrow()
    expect(() => validate('get_media_generation', null)).not.toThrow()

    // Full signed 64-bit integer range survives JSON.parse losslessly as canonical strings.
    for (const seed of ['-9223372036854775808', '9223372036854775807', '9007199254740993', '42', '0', null]) {
      const parsed = JSON.parse(JSON.stringify({ ...valid, params: { ...valid.params, seed } }))
      expect(() => validate('get_media_generation', parsed)).not.toThrow()
      expect(parsed.params.seed).toBe(seed)
    }

    // Raw JSON numbers (including > 2^53 where JSON.parse silently rounds) must be rejected.
    for (const rawNumberJson of ['42', '9007199254740993', '9223372036854775807', '-9223372036854775808']) {
      const wire = JSON.stringify(valid).replace('"seed":"42"', `"seed":${rawNumberJson}`)
      const parsed = JSON.parse(wire)
      expect(() => validate('get_media_generation', parsed)).toThrow()
    }

    // Non-canonical and out-of-range i64 strings must be rejected.
    for (const badSeed of ['01', '-0', '+42', ' 42', '42.0', '9223372036854775808', '-9223372036854775809']) {
      expect(() => validate('get_media_generation', { ...valid, params: { ...valid.params, seed: badSeed } })).toThrow()
    }

    expect(() => validate('get_media_generation', { ...valid, params: '{' })).toThrow()
    expect(() => validate('get_media_generation', { ...valid, params: { ...valid.params, count: 'wrong' } })).toThrow()
    expect(() => validate('get_media_generation', { ...valid, params: { ...valid.params, extra: true } })).toThrow(
      'unknown field "extra"',
    )
    const { seed: _seed, ...missingSeed } = valid.params
    expect(() => validate('get_media_generation', { ...valid, params: missingSeed })).toThrow('seed must be present')
    const { params: _params, ...legacyParamsJson } = valid
    expect(() => validate('get_media_generation', { ...legacyParamsJson, params_json: '{}' })).toThrow()
  })
})
