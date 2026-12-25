package cn.yuxiaoqiu.meridian.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Process
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Low-latency native Android microphone capture (16 kHz mono PCM16, 32 ms /
 * 512-sample frames matching Silero VAD v5) with hardware Acoustic Echo
 * Cancellation (AEC) and Noise Suppression (NS) attached whenever available.
 *
 * Powers both the system default voice assistant (`VoiceInteractionSession`)
 * and the main composer hold-to-talk button, eliminating WebView `getUserMedia`
 * cold-start latency and base64 IPC overhead.
 */
object NativeAudioCapture {
  const val SAMPLE_RATE: Int = 16_000
  const val FRAME_SAMPLES: Int = 512 // 32 ms @ 16 kHz, exact Silero VAD v5 window

  private val running = AtomicBoolean(false)
  private val lock = Any()
  private var captureThread: Thread? = null

  fun hasMicPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED

  fun startAssistStream(context: Context, sessionId: Long) {
    startInternal(context) { pcm, read ->
      VoiceAssistBridge.nativeFeedPcm(sessionId, pcm, read)
    }
  }

  fun startPushToTalk(context: Context) {
    startInternal(context) { pcm, read ->
      VoiceAssistBridge.nativeFeedPushToTalkPcm(pcm, read)
    }
  }

  fun stop() {
    val threadToJoin: Thread?
    synchronized(lock) {
      running.set(false)
      threadToJoin = captureThread
      captureThread = null
    }
    if (threadToJoin != null && threadToJoin !== Thread.currentThread()) {
      try {
        threadToJoin.join(400)
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun startInternal(context: Context, onFrame: (ShortArray, Int) -> Unit) {
    if (!hasMicPermission(context)) {
      throw IllegalStateException("Microphone permission (RECORD_AUDIO) is not granted.")
    }
    stop()

    val minBuf = AudioRecord.getMinBufferSize(
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minBuf <= 0) {
      throw IllegalStateException("AudioRecord reported invalid minimum buffer size: $minBuf")
    }
    val bufferBytes = maxOf(minBuf * 2, FRAME_SAMPLES * 2 * 4)

    val record = AudioRecord(
      MediaRecorder.AudioSource.VOICE_RECOGNITION,
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      bufferBytes,
    )
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      throw IllegalStateException("Failed to initialize Android AudioRecord (16kHz mono PCM16).")
    }

    val aec = try {
      if (AcousticEchoCanceler.isAvailable()) {
        AcousticEchoCanceler.create(record.audioSessionId)?.apply { enabled = true }
      } else {
        null
      }
    } catch (_: Throwable) {
      null
    }

    val ns = try {
      if (NoiseSuppressor.isAvailable()) {
        NoiseSuppressor.create(record.audioSessionId)?.apply { enabled = true }
      } else {
        null
      }
    } catch (_: Throwable) {
      null
    }

    synchronized(lock) {
      running.set(true)
      val thread = Thread({
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
        val frame = ShortArray(FRAME_SAMPLES)
        try {
          record.startRecording()
          while (running.get()) {
            val read = record.read(frame, 0, frame.size)
            if (read > 0) {
              onFrame(frame, read)
            } else if (read < 0) {
              break
            }
          }
        } catch (_: Throwable) {
          // Terminates cleanly on permission revoke or audio focus preemption.
        } finally {
          try {
            if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
              record.stop()
            }
          } catch (_: Throwable) {
          }
          try {
            aec?.release()
          } catch (_: Throwable) {
          }
          try {
            ns?.release()
          } catch (_: Throwable) {
          }
          try {
            record.release()
          } catch (_: Throwable) {
          }
        }
      }, "meridian-audio-capture").apply { isDaemon = true }
      captureThread = thread
      thread.start()
    }
  }
}
