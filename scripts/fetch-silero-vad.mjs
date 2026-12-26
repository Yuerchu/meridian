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
const ANDROID_DEST = path.join(ROOT, 'src-tauri/gen/android/app/src/main/assets/vad/silero_vad.onnx')
const DESKTOP_DEST = path.join(ROOT, 'src-tauri/resources/silero_vad.onnx')
const DESTS = [ANDROID_DEST, DESKTOP_DEST]
const URL =
  process.env.MERIDIAN_SILERO_VAD_URL ??
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx'

async function isReady(dest) {
  try {
    const info = await stat(dest)
    return info.isFile() && info.size > 100_000 ? info.size : 0
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return 0
  }
}

async function main() {
  const checkOnly = process.argv.includes('--check')
  const sizes = await Promise.all(DESTS.map(isReady))
  if (sizes.every((s) => s > 0)) {
    for (let i = 0; i < DESTS.length; i++) {
      console.log(
        `silero_vad.onnx ready (${(sizes[i] / 1024 / 1024).toFixed(2)} MB) at ${path.relative(ROOT, DESTS[i])}`,
      )
    }
    return
  }

  // If one copy is already present locally (e.g. Android staged first), mirror
  // it to the missing destination without hitting the network again.
  const existingIdx = sizes.findIndex((s) => s > 0)
  if (existingIdx !== -1 && !checkOnly) {
    const src = DESTS[existingIdx]
    const { copyFile } = await import('node:fs/promises')
    for (let i = 0; i < DESTS.length; i++) {
      if (sizes[i] === 0) {
        await mkdir(path.dirname(DESTS[i]), { recursive: true })
        await copyFile(src, DESTS[i])
        console.log(
          `Mirrored silero_vad.onnx (${(sizes[existingIdx] / 1024 / 1024).toFixed(2)} MB) -> ${path.relative(ROOT, DESTS[i])}`,
        )
      }
    }
    return
  }

  if (checkOnly) {
    for (let i = 0; i < DESTS.length; i++) {
      if (sizes[i] === 0) {
        console.error(
          `Missing Silero VAD v5 model at ${path.relative(ROOT, DESTS[i])}; run: node scripts/fetch-silero-vad.mjs`,
        )
      }
    }
    process.exit(1)
  }

  await mkdir(path.dirname(ANDROID_DEST), { recursive: true })
  const tmp = `${ANDROID_DEST}.part`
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
    await rename(tmp, ANDROID_DEST)
    const { copyFile } = await import('node:fs/promises')
    await mkdir(path.dirname(DESKTOP_DEST), { recursive: true })
    await copyFile(ANDROID_DEST, DESKTOP_DEST)
    console.log(`Staged silero_vad.onnx (${(info.size / 1024 / 1024).toFixed(2)} MB) -> Android & Windows resources`)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
