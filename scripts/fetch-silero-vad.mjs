#!/usr/bin/env node
/**
 * Download and stage the Silero VAD v5 ONNX model (`silero_vad.onnx`) into the
 * Android APK assets directory (`src-tauri/gen/android/app/src/main/assets/vad/`)
 * so Meridian's system default voice assistant works out of the box on Android.
 */
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEST = path.join(ROOT, 'src-tauri/gen/android/app/src/main/assets/vad/silero_vad.onnx')
const URL =
  process.env.MERIDIAN_SILERO_VAD_URL ??
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx'

async function main() {
  const checkOnly = process.argv.includes('--check')
  try {
    const info = await stat(DEST)
    if (info.isFile() && info.size > 100_000) {
      console.log(`silero_vad.onnx ready (${(info.size / 1024 / 1024).toFixed(2)} MB) at ${path.relative(ROOT, DEST)}`)
      return
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }

  if (checkOnly) {
    console.error(`Missing Silero VAD v5 model at ${path.relative(ROOT, DEST)}; run: node scripts/fetch-silero-vad.mjs`)
    process.exit(1)
  }

  await mkdir(path.dirname(DEST), { recursive: true })
  const tmp = `${DEST}.part`
  console.log(`Downloading Silero VAD v5 from ${URL}...`)
  const res = await fetch(URL, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download silero_vad.onnx: HTTP ${res.status}`)
  }
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp))
    const info = await stat(tmp)
    if (info.size < 100_000) {
      throw new Error(`Downloaded silero_vad.onnx is unexpectedly small (${info.size} bytes)`)
    }
    await rename(tmp, DEST)
    console.log(`Staged silero_vad.onnx (${(info.size / 1024 / 1024).toFixed(2)} MB) -> ${path.relative(ROOT, DEST)}`)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
