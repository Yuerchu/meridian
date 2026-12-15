import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkIpcSurface, parseCommandTable, renderIpcSurfaceTs } from './check-ipc-surface.mjs'

function makeFixture(overrides = {}) {
  // Build a 105-command minimal table so the parser floor check passes.
  const fillerTable = []
  const fillerApi = []
  const fillerApp = []
  for (let i = 0; i < 100; i++) {
    fillerTable.push(`            async commands::chat => get_item_${i}(),`)
    fillerApi.push(`    getItem${i}: () => invoke<void>('get_item_${i}'),`)
    fillerApp.push(`api.chat.getItem${i}()`)
  }

  const extraTable = overrides.extraTable ?? ''
  const extraApi = overrides.extraApi ?? ''
  const extraApp = overrides.extraApp ?? ''
  const hookContent = overrides.hookContent ?? 'api.chat.getItem0()'

  const commandTableSource = `
macro_rules! with_all_commands {
    ($callback:ident) => {
        $callback! {
${fillerTable.join('\n')}
            #[cfg(not(target_os = "android"))]
            async commands::board => list_board_tasks(),
            #[cfg(not(target_os = "android"))]
            local commands::hooks => start_hooks(),
            #[cfg(target_os = "android")]
            async commands::voice => invoke_voice_transcription(),
${extraTable}
        }
    };
}
#[cfg(test)]
mod tests {
    // async commands::fake => a(),
}
`

  const apiSource = `
export const api = {
  chat: {
${fillerApi.join('\n')}
  },
  board: {
    listTasks: () => invoke<void>('list_board_tasks'),
  },
  hooks: {
    start: () => invoke<void>('start_hooks'),
  },
  voice: {
    transcribePcm: () => invoke<void>('invoke_voice_transcription'),
  },
${extraApi}
}
`

  const commands = parseCommandTable(commandTableSource)
  const generatedSource = overrides.generatedSource ?? renderIpcSurfaceTs(commands)
  const srcFiles = new Map([
    ['src/api.ts', apiSource],
    ['src/hooks/use-global-event-listener.ts', hookContent],
    [
      'src/app.tsx',
      `${fillerApp.join('\n')}\napi.board.listTasks()\napi.hooks.start()\napi.voice.transcribePcm()\n${extraApp}`,
    ],
  ])
  if (overrides.extraSrcFile) {
    srcFiles.set(overrides.extraSrcFile[0], overrides.extraSrcFile[1])
  }

  return {
    commandTableSource,
    apiSource,
    generatedSource,
    srcFiles,
    reservedBackendOnly: overrides.reservedBackendOnly ?? new Set(),
    reservedUnusedApi: overrides.reservedUnusedApi ?? new Set(),
    alwaysMountedAndroidFiles: ['src/hooks/use-global-event-listener.ts'],
  }
}

describe('check-ipc-surface', () => {
  it('classifies all / desktop_and_remote / desktop_only / android_only accurately', () => {
    const fixture = makeFixture()
    const parsed = parseCommandTable(fixture.commandTableSource)
    assert.equal(parsed.get('get_item_0')?.surface, 'all')
    assert.equal(parsed.get('list_board_tasks')?.surface, 'desktop_and_remote')
    assert.equal(parsed.get('start_hooks')?.surface, 'desktop_only')
    assert.equal(parsed.get('invoke_voice_transcription')?.surface, 'android_only')
    assert.equal(checkIpcSurface(fixture).violations.length, 0)
  })

  it('rejects frontend calls to commands missing from command_table.rs', () => {
    const fixture = makeFixture({
      extraApi: `  ghost: {\n    run: () => invoke<void>('get_ghost_thing'),\n  },`,
      extraApp: 'api.ghost.run()',
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('get_ghost_thing') && v.includes('not registered')))
  })

  it('rejects raw invoke() calls outside src/api.ts', () => {
    const fixture = makeFixture({
      extraSrcFile: ['src/components/bad.tsx', `invoke('get_item_0')`],
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('src/components/bad.tsx') && v.includes('raw invoke')))
  })

  it('rejects backend commands never invoked by the frontend', () => {
    const fixture = makeFixture({
      extraTable: '            async commands::dead => get_dead_command(),',
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('get_dead_command') && v.includes('never invoked')))
  })

  it('rejects api.ts wrappers with zero production callers', () => {
    const fixture = makeFixture({
      extraTable: '            async commands::unused => get_unused_wrapper(),',
      extraApi: `  unused: {\n    get: () => invoke<void>('get_unused_wrapper'),\n  },`,
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('api.unused.get') && v.includes('no production caller')))
  })

  it('rejects stale ratchet entries once a command becomes used', () => {
    const fixture = makeFixture({
      reservedUnusedApi: new Set(['get_item_0']),
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('stale RESERVED_UNUSED_API_COMMANDS') && v.includes('get_item_0')))
  })

  it('rejects always-mounted Android hooks invoking desktop-gated commands', () => {
    const fixture = makeFixture({
      hookContent: 'api.board.listTasks()',
    })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(
      violations.some((v) => v.includes('list_board_tasks') && v.includes('compiled out on Standalone Android')),
    )
  })

  it('rejects stale ipc-surface.generated.ts', () => {
    const fixture = makeFixture({ generatedSource: '// stale' })
    const { violations } = checkIpcSurface(fixture)
    assert.ok(violations.some((v) => v.includes('ipc-surface.generated.ts') && v.includes('out of date')))
  })
})
