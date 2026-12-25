package cn.yuxiaoqiu.meridian.phone

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * App-process RPC client for [RootDaemonMain].
 *
 * Spawns one persistent `su` -> `app_process` UID-0 daemon using Meridian's own
 * APK (`applicationInfo.sourceDir`) as `CLASSPATH` and speaks line-delimited
 * JSON-RPC over its private stdin/stdout pipes. Automatically restarts if the
 * daemon exits, and fails closed if Root is revoked.
 */
object RootDaemonClient {
  private val rpcLock = Any()
  private val reqSeq = AtomicLong(1L)
  private val readExecutor = Executors.newSingleThreadExecutor { r ->
    Thread(r, "meridian-root-daemon-io").apply { isDaemon = true }
  }

  @Volatile
  private var process: Process? = null
  private var writer: BufferedWriter? = null
  private var reader: BufferedReader? = null

  fun isRunning(): Boolean {
    val p = process ?: return false
    return try {
      p.isAlive
    } catch (_: Throwable) {
      false
    }
  }

  fun ensureVirtualDisplay(context: Context, width: Int, height: Int, dpi: Int): Int {
    val data = call(
      context,
      "ensure_virtual_display",
      JSONObject().apply {
        put("width", width)
        put("height", height)
        put("dpi", dpi)
      },
      timeoutSec = 10L,
    )
    return data.getInt("display_id")
  }

  fun releaseVirtualDisplayIfRunning() {
    synchronized(rpcLock) {
      if (!isRunning()) return
      try {
        sendRpcLocked("release_virtual_display", JSONObject(), timeoutSec = 4L)
      } catch (_: Throwable) {
      }
    }
  }

  fun captureScreenJson(context: Context, displayId: Int, maxWidth: Int): String {
    val data = call(
      context,
      "capture_screen",
      JSONObject().apply {
        put("display_id", displayId)
        put("max_width", maxWidth)
      },
      timeoutSec = 12L,
    )
    return data.toString()
  }

  /**
   * Returns either pre-parsed UI nodes (`JSONArray`) from live `UiAutomation`
   * (~15ms, zero `waitForIdle`), or falls back to parsing `uiautomator` XML.
   */
  fun inspectUiTree(
    context: Context,
    displayId: Int,
    maxNodes: Int,
    clickableOnly: Boolean,
  ): Pair<JSONArray?, String?> {
    val data = call(
      context,
      "inspect_ui_tree",
      JSONObject().apply {
        put("display_id", displayId)
        put("max_nodes", maxNodes)
        put("clickable_only", clickableOnly)
      },
      timeoutSec = 6L,
    )
    val nodes = data.optJSONArray("nodes")
    if (nodes != null) return nodes to null
    val xml = data.optString("xml", "")
    return null to xml.ifBlank { null }
  }

  fun execShell(context: Context, command: String, timeoutSec: Long = 15L): RootShellChannel.ShellResult {
    val data = call(
      context,
      "exec_shell",
      JSONObject().apply {
        put("command", command)
        put("timeout_sec", timeoutSec)
      },
      timeoutSec = timeoutSec + 3L,
    )
    return RootShellChannel.ShellResult(
      exitCode = data.optInt("exit_code", -1),
      stdout = data.optString("stdout", ""),
      stderr = data.optString("stderr", ""),
    )
  }

  fun shutdown() {
    synchronized(rpcLock) {
      try {
        if (isRunning()) {
          sendRpcLocked("shutdown", JSONObject(), timeoutSec = 2L)
        }
      } catch (_: Throwable) {
      } finally {
        destroyLocked()
      }
    }
  }

  private fun call(
    context: Context,
    method: String,
    params: JSONObject,
    timeoutSec: Long,
  ): JSONObject {
    synchronized(rpcLock) {
      ensureStartedLocked(context)
      return try {
        sendRpcLocked(method, params, timeoutSec)
      } catch (firstErr: Throwable) {
        if (!isRunning()) {
          // Daemon died between calls; restart once and retry.
          destroyLocked()
          ensureStartedLocked(context)
          sendRpcLocked(method, params, timeoutSec)
        } else {
          throw firstErr
        }
      }
    }
  }

  private fun ensureStartedLocked(context: Context) {
    if (isRunning() && writer != null && reader != null) return
    destroyLocked()

    val apkPath = context.applicationInfo.sourceDir
      ?: throw IllegalStateException("Cannot resolve Meridian APK path for Root daemon.")
    val quotedApk = "'${apkPath.replace("'", "'\"'\"'")}'"
    val launchCmd = "CLASSPATH=$quotedApk app_process / cn.yuxiaoqiu.meridian.phone.RootDaemonMain"

    val proc = try {
      ProcessBuilder("su", "-c", launchCmd).start()
    } catch (t: Throwable) {
      throw IllegalStateException("Failed to launch Root app_process daemon: ${t.message}", t)
    }

    val w = BufferedWriter(OutputStreamWriter(proc.outputStream, Charsets.UTF_8))
    val r = BufferedReader(InputStreamReader(proc.inputStream, Charsets.UTF_8))
    // Drain stderr asynchronously so the child never blocks on a full stderr pipe.
    Thread({
      try {
        proc.errorStream.bufferedReader().forEachLine { /* keep pipe drained */ }
      } catch (_: Throwable) {
      }
    }, "meridian-root-daemon-err").apply {
      isDaemon = true
      start()
    }

    process = proc
    writer = w
    reader = r

    // Wait up to 6s for the ready JSON banner.
    val readyLine = try {
      readLineWithTimeout(r, 6L)
    } catch (t: Throwable) {
      destroyLocked()
      throw IllegalStateException("Root daemon failed to start within 6s: ${t.message}", t)
    }
    if (readyLine == null) {
      destroyLocked()
      throw IllegalStateException("Root daemon exited immediately (Root may be revoked).")
    }
    val banner = try {
      JSONObject(readyLine)
    } catch (t: Throwable) {
      destroyLocked()
      throw IllegalStateException("Root daemon emitted invalid startup banner: $readyLine", t)
    }
    if (!banner.optBoolean("ready", false)) {
      destroyLocked()
      throw IllegalStateException("Root daemon did not report ready: $readyLine")
    }
  }

  private fun sendRpcLocked(method: String, params: JSONObject, timeoutSec: Long): JSONObject {
    val w = writer ?: throw IllegalStateException("Root daemon writer unavailable.")
    val r = reader ?: throw IllegalStateException("Root daemon reader unavailable.")
    val id = reqSeq.getAndIncrement().toString()
    val payload = JSONObject().apply {
      put("id", id)
      put("method", method)
      put("params", params)
    }

    w.write(payload.toString())
    w.newLine()
    w.flush()

    val line = readLineWithTimeout(r, timeoutSec)
      ?: run {
        destroyLocked()
        throw IllegalStateException("Root daemon closed pipe while executing `$method`.")
      }

    val resp = JSONObject(line)
    if (!resp.optBoolean("ok", false)) {
      throw IllegalStateException(resp.optString("error", "Root daemon `$method` failed."))
    }
    return resp.optJSONObject("data") ?: JSONObject()
  }

  private fun readLineWithTimeout(r: BufferedReader, timeoutSec: Long): String? {
    val future = readExecutor.submit(Callable { r.readLine() })
    return try {
      future.get(timeoutSec, TimeUnit.SECONDS)
    } catch (t: Throwable) {
      future.cancel(true)
      throw t
    }
  }

  private fun destroyLocked() {
    try { writer?.close() } catch (_: Throwable) {}
    try { reader?.close() } catch (_: Throwable) {}
    try { process?.destroyForcibly() } catch (_: Throwable) {}
    writer = null
    reader = null
    process = null
  }
}
