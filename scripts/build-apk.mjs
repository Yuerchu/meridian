#!/usr/bin/env node
/**
 * Build an Android APK locally with zero manual NDK env setup.
 *
 * Usage:
 *   pnpm apk debug [--target aarch64|armv7|i686|x86_64] [--split-per-abi]
 *   pnpm apk release [--target aarch64|armv7|i686|x86_64] [--split-per-abi]
 *
 * `debug` builds use `applicationIdSuffix = ".dev"` (`cn.yuxiaoqiu.meridian.dev`,
 * app label "Meridian Dev") so they install cleanly side-by-side with a
 * production release APK (`cn.yuxiaoqiu.meridian`).
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const ANDROID_DIR = join(ROOT, 'src-tauri', 'gen', 'android')
const APK_OUT_DIR = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk')
const VAD_ASSET = join(ANDROID_DIR, 'app', 'src', 'main', 'assets', 'vad', 'silero_vad.onnx')

const TARGET_MAP = {
  aarch64: {
    triple: 'aarch64-linux-android',
    clangPrefix: 'aarch64-linux-android',
    envKey: 'aarch64_linux_android',
    linkerEnv: 'CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER',
  },
  armv7: {
    triple: 'armv7-linux-androideabi',
    clangPrefix: 'armv7a-linux-androideabi',
    envKey: 'armv7_linux_androideabi',
    linkerEnv: 'CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER',
  },
  i686: {
    triple: 'i686-linux-android',
    clangPrefix: 'i686-linux-android',
    envKey: 'i686_linux_android',
    linkerEnv: 'CARGO_TARGET_I686_LINUX_ANDROID_LINKER',
  },
  x86_64: {
    triple: 'x86_64-linux-android',
    clangPrefix: 'x86_64-linux-android',
    envKey: 'x86_64_linux_android',
    linkerEnv: 'CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER',
  },
}

function usageAndExit(code = 1) {
  console.error(
    [
      'Usage: pnpm apk <debug|release> [--target aarch64|armv7|i686|x86_64] [--split-per-abi]',
      '',
      'Examples:',
      '  pnpm apk debug                  # Builds cn.yuxiaoqiu.meridian.dev (aarch64 debug APK)',
      '  pnpm apk release                # Builds cn.yuxiaoqiu.meridian (aarch64 release APK)',
    ].join('\n'),
  )
  process.exit(code)
}

function parseArgs(argv) {
  let mode = null
  let target = 'aarch64'
  let splitPerAbi = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      usageAndExit(0)
    } else if (arg === 'debug' || arg === 'release') {
      if (mode !== null) {
        console.error(`Error: build mode already set to "${mode}", unexpected "${arg}"`)
        usageAndExit(1)
      }
      mode = arg
    } else if (arg === '--target' || arg === '-t') {
      target = argv[++i]
      if (!target || !(target in TARGET_MAP)) {
        console.error(`Error: unsupported --target "${target ?? ''}"`)
        usageAndExit(1)
      }
    } else if (arg === '--split-per-abi') {
      splitPerAbi = true
    } else {
      console.error(`Error: unknown argument "${arg}"`)
      usageAndExit(1)
    }
  }

  if (!mode) {
    usageAndExit(1)
  }
  return { mode, target, splitPerAbi }
}

function detectAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    process.platform === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : null,
    join(homedir(), 'Android', 'Sdk'),
  ].filter(Boolean)

  for (const dir of candidates) {
    if (existsSync(dir)) return dir
  }
  throw new Error(`Android SDK not found. Set ANDROID_HOME (checked: ${candidates.join(', ')})`)
}

function detectNdk(sdkDir) {
  const envNdk = process.env.NDK_HOME || process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_LATEST_HOME
  if (envNdk && existsSync(envNdk)) return envNdk

  const ndkRoot = join(sdkDir, 'ndk')
  if (!existsSync(ndkRoot)) {
    throw new Error(`Android NDK directory not found under ${ndkRoot}. Install an NDK or set NDK_HOME.`)
  }
  const versions = readdirSync(ndkRoot)
    .filter((entry) => statSync(join(ndkRoot, entry)).isDirectory())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (versions.length === 0) {
    throw new Error(`No NDK versions installed under ${ndkRoot}.`)
  }
  return join(ndkRoot, versions[versions.length - 1])
}

function detectPrebuiltHostTag() {
  if (process.platform === 'win32') return 'windows-x86_64'
  if (process.platform === 'darwin') return 'darwin-x86_64'
  return 'linux-x86_64'
}

function findNewestApk(dir, mode) {
  if (!existsSync(dir)) return null
  const results = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.apk') &&
        entry.name.includes(`-${mode}`) &&
        !entry.name.startsWith('Meridian_')
      ) {
        results.push({ path: full, mtimeMs: statSync(full).mtimeMs })
      }
    }
  }
  walk(dir)
  results.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return results[0]?.path ?? null
}

function runOrDie(cmd, args, env) {
  let res
  if (cmd === 'pnpm' && process.env.npm_execpath) {
    res = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
    })
  } else {
    res = spawnSync(cmd, args, {
      cwd: ROOT,
      env,
      stdio: 'inherit',
      shell: process.platform === 'win32' && cmd !== process.execPath,
    })
  }
  if (res.error) throw res.error
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

function findAapt2(sdkDir) {
  const buildToolsDir = join(sdkDir, 'build-tools')
  if (!existsSync(buildToolsDir)) return null
  const versions = readdirSync(buildToolsDir)
    .filter((entry) => statSync(join(buildToolsDir, entry)).isDirectory())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    const candidate = join(buildToolsDir, versions[i], exe)
    if (existsSync(candidate)) return candidate
  }
  return null
}

function verifyApkPackageId(sdkDir, apkPath, expectedAppId) {
  const aapt2 = findAapt2(sdkDir)
  if (!aapt2) return
  const res = spawnSync(aapt2, ['dump', 'badging', apkPath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (res.status !== 0) return
  const match = res.stdout.match(/^package:\s+name='([^']+)'/m)
  const actualAppId = match?.[1]
  if (actualAppId && actualAppId !== expectedAppId) {
    throw new Error(`APK package ID mismatch: expected "${expectedAppId}", got "${actualAppId}" (${apkPath})`)
  }
}

function main() {
  const { mode, target, splitPerAbi } = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const version = pkg.version

  if (!existsSync(VAD_ASSET)) {
    console.log('[apk] Silero VAD v5 asset missing; fetching...')
    runOrDie(process.execPath, [join(ROOT, 'scripts', 'fetch-silero-vad.mjs')], process.env)
  }

  const sdkDir = detectAndroidSdk()
  const ndkDir = detectNdk(sdkDir)
  const hostTag = detectPrebuiltHostTag()
  const toolchainBin = join(ndkDir, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin')
  if (!existsSync(toolchainBin)) {
    throw new Error(`NDK toolchain bin directory not found: ${toolchainBin}`)
  }

  const targetCfg = TARGET_MAP[target]
  const isWin = process.platform === 'win32'
  const apiLevel = '24'
  const clang = join(toolchainBin, `${targetCfg.clangPrefix}${apiLevel}-clang${isWin ? '.cmd' : ''}`)
  const clangxx = join(toolchainBin, `${targetCfg.clangPrefix}${apiLevel}-clang++${isWin ? '.cmd' : ''}`)
  const llvmAr = join(toolchainBin, `llvm-ar${isWin ? '.exe' : ''}`)

  const env = { ...process.env }
  // Never leave SHERPA_ONNX_LIB_DIR set: sherpa-onnx-sys handles Android prebuilts itself.
  delete env.SHERPA_ONNX_LIB_DIR
  env.ANDROID_HOME = sdkDir
  env.ANDROID_SDK_ROOT = sdkDir
  env.NDK_HOME = ndkDir
  env.ANDROID_NDK_HOME = ndkDir
  env.TAURI_SKIP_GRADLE_RUST_BUILD = '1'
  env[`CC_${targetCfg.envKey}`] = clang
  env[`CXX_${targetCfg.envKey}`] = clangxx
  env[`AR_${targetCfg.envKey}`] = llvmAr
  env[targetCfg.linkerEnv] = clang

  const appId = mode === 'debug' ? 'cn.yuxiaoqiu.meridian.dev' : 'cn.yuxiaoqiu.meridian'
  console.log(`[apk] Mode: ${mode} (${appId})`)
  console.log(`[apk] Target: ${target} (${targetCfg.triple})`)
  console.log(`[apk] SDK: ${sdkDir}`)
  console.log(`[apk] NDK: ${ndkDir}`)

  const tauriArgs = ['tauri', 'android', 'build']
  if (mode === 'debug') tauriArgs.push('--debug')
  tauriArgs.push('--target', target, '--apk')
  if (splitPerAbi) tauriArgs.push('--split-per-abi')

  // Remove stale AGP output APK before assembling so Gradle's incremental
  // ZFile updater does not bloat the debug APK with dead zip padding.
  const staleApk = findNewestApk(APK_OUT_DIR, mode)
  if (staleApk) {
    rmSync(staleApk, { force: true })
  }

  runOrDie('pnpm', tauriArgs, env)

  const builtApk = findNewestApk(APK_OUT_DIR, mode)
  if (!builtApk) {
    throw new Error(`Build finished, but no ${mode} APK was found under ${APK_OUT_DIR}`)
  }

  verifyApkPackageId(sdkDir, builtApk, appId)

  const suffix = mode === 'debug' ? '-dev' : ''
  const namedApk = join(APK_OUT_DIR, `Meridian_${version}${suffix}_${target}-${mode}.apk`)
  copyFileSync(builtApk, namedApk)
  const sizeMb = (statSync(namedApk).size / (1024 * 1024)).toFixed(2)

  console.log('')
  console.log(`[apk] Done! Verified Package ID: ${appId}`)
  console.log(`[apk] APK (${sizeMb} MB): ${namedApk}`)
}

main()
