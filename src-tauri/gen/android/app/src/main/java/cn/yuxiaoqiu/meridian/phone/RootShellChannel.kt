package cn.yuxiaoqiu.meridian.phone

import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Explicit-opt-in `su` execution channel for Rooted devices (Magisk / KernelSU
 * / APatch).
 *
 * Single source of truth & zero silent popups:
 * - Never invokes `su` during startup or passive status polling; [cachedGrant]
 *   stays `null` until the user explicitly triggers [probeAndRequestRoot].
 * - Once active, every command runs through `su -c` so revoking Root in the
 *   user's Root manager takes effect immediately and fails closed.
 */
object RootShellChannel {
  private val cachedGrant = AtomicReference<Boolean?>(null)

  data class ShellResult(
    val exitCode: Int,
    val stdout: String,
    val stderr: String,
  )

  fun lastKnownGrant(): Boolean? = cachedGrant.get()

  /**
   * Explicitly probe `su -c id` (triggers Magisk/KernelSU/APatch authorization
   * prompt if undecided). Only called from user-initiated button press.
   */
  fun probeAndRequestRoot(): Boolean {
    return try {
      val res = execRaw("id", timeoutSec = 30)
      val ok = res.exitCode == 0 && res.stdout.contains("uid=0")
      cachedGrant.set(ok)
      ok
    } catch (_: Throwable) {
      cachedGrant.set(false)
      false
    }
  }

  fun exec(command: String): ShellResult {
    val res = execRaw(command, timeoutSec = 15)
    if (res.exitCode != 0 && isPermissionDenied(res.stderr)) {
      cachedGrant.set(false)
      throw IllegalStateException(
        "Root (`su`) permission was denied or revoked in your Root manager. " +
          "Re-grant Root or switch backend in Meridian Settings -> Permissions."
      )
    }
    return res
  }

  fun execBytes(command: String): ByteArray {
    val proc = try {
      ProcessBuilder("su", "-c", command).start()
    } catch (t: Throwable) {
      cachedGrant.set(false)
      throw IllegalStateException("`su` binary is unavailable: ${t.message}", t)
    }
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(15, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      throw IllegalStateException("Root command timed out after 15s.")
    }
    outThread.join(2000)
    errThread.join(2000)
    val bytes = stdoutBuf.toByteArray()
    val stderr = stderrBuf.toString("UTF-8").trim()
    if (proc.exitValue() != 0 || bytes.isEmpty()) {
      if (isPermissionDenied(stderr)) {
        cachedGrant.set(false)
      }
      throw IllegalStateException("Root command failed (exit=${proc.exitValue()}): $stderr")
    }
    return bytes
  }

  private fun execRaw(command: String, timeoutSec: Long): ShellResult {
    val proc = ProcessBuilder("su", "-c", command).start()
    val stdoutBuf = ByteArrayOutputStream()
    val stderrBuf = ByteArrayOutputStream()
    val outThread = Thread { proc.inputStream.copyTo(stdoutBuf) }.apply { start() }
    val errThread = Thread { proc.errorStream.copyTo(stderrBuf) }.apply { start() }
    val finished = proc.waitFor(timeoutSec, TimeUnit.SECONDS)
    if (!finished) {
      proc.destroyForcibly()
      outThread.join(500)
      errThread.join(500)
      return ShellResult(-1, stdoutBuf.toString("UTF-8"), "timed out after ${timeoutSec}s")
    }
    outThread.join(2000)
    errThread.join(2000)
    return ShellResult(
      exitCode = proc.exitValue(),
      stdout = stdoutBuf.toString("UTF-8"),
      stderr = stderrBuf.toString("UTF-8"),
    )
  }

  private fun isPermissionDenied(stderr: String): Boolean {
    val lower = stderr.lowercase()
    return lower.contains("permission denied") ||
      lower.contains("not allowed") ||
      lower.contains("denied")
  }
}
