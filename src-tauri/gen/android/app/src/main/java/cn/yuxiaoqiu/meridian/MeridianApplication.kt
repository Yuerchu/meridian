package cn.yuxiaoqiu.meridian

import android.app.Application
import android.content.Context
import android.os.Build
import cn.yuxiaoqiu.meridian.phone.RootShellChannel
import cn.yuxiaoqiu.meridian.phone.ShizukuManager
import cn.yuxiaoqiu.meridian.voice.VoiceAssistBridge
import java.io.File
import java.util.concurrent.Executors

/**
 * Process-wide Android entry point.
 *
 * Ensures `libmeridian_lib.so`, the process-wide `AndroidJvmHandle`, Android
 * Keystore credential builder (without leaving `ndk-context` occupied), and
 * the bundled Silero VAD v5 ONNX model are ready before any Activity or
 * Service (`MainActivity`, `MeridianVoiceInteractionService`,
 * `MeridianA11yService`) touches Rust.
 */
class MeridianApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    try {
      System.loadLibrary("meridian_lib")
      VoiceAssistBridge.nativeInitProcess(applicationContext)
    } catch (_: Throwable) {
      // MainActivity / VoiceInteractionSession surface initialization errors if native load fails.
    }
    ShizukuManager.init()
    assetSyncExecutor.execute {
      ensureSileroVadSynced(applicationContext)
      RootShellChannel.ensureProbedIfOptedIn(applicationContext)
    }
  }

  companion object {
    private val vadSyncLock = Any()
    private val assetSyncExecutor = Executors.newSingleThreadExecutor { r ->
      Thread(r, "meridian-vad-asset-sync").apply { isDaemon = true }
    }

    /**
     * Exact match for Tauri v2's `app.path().app_data_dir()` on Android
     * (`PathPlugin.getDataDir` -> `Context.dataDir` on API 24+), so headless
     * Voice Assist boots and windowed `MainActivity` boots always open the
     * exact same SQLite DB and `asr_models/` directory.
     */
    fun appDataDir(context: Context): File =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        context.dataDir
      } else {
        File(context.applicationInfo.dataDir)
      }

    fun ensureSileroVadSynced(context: Context) {
      synchronized(vadSyncLock) {
        val assetPath = "vad/silero_vad.onnx"
        val destDir = File(appDataDir(context), "asr_models")
        val destFile = File(destDir, "silero_vad.onnx")
        try {
          val expectedSize = context.assets.openFd(assetPath).use { it.length }
          if (destFile.isFile && destFile.length() == expectedSize && expectedSize > 0L) {
            return
          }
        } catch (_: Throwable) {
          // Compressed asset; fall back to streaming copy if missing or empty.
          if (destFile.isFile && destFile.length() > 100_000L) {
            return
          }
        }

        try {
          context.assets.open(assetPath).use { input ->
            if (!destDir.exists()) {
              destDir.mkdirs()
            }
            val tmp = File(destDir, "silero_vad.onnx.tmp")
            tmp.outputStream().use { output ->
              input.copyTo(output)
            }
            if (tmp.length() > 0L) {
              if (destFile.exists()) {
                destFile.delete()
              }
              tmp.renameTo(destFile)
            } else {
              tmp.delete()
            }
          }
        } catch (_: Throwable) {
          // Asset may be absent in minimal builds without running fetch-silero-vad.mjs.
        }
      }
    }
  }
}
