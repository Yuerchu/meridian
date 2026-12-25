package cn.yuxiaoqiu.meridian.live

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Foreground service that:
 * 1. Keeps the Rust tokio runtime alive while the user switches away from
 *    Meridian and anchors the Android 16 Live Update notification
 *    ([LiveUpdateManager.ID_AGENT_LIVE]).
 * 2. Holds `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION` (API 34+) while the user
 *    has granted optional screen-projection fallback for Phone Use.
 */
class AgentForegroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    isRunning = true
    acquireWakeLock()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_ENABLE_MEDIA_PROJECTION -> mediaProjectionHeld = true
      ACTION_DISABLE_MEDIA_PROJECTION -> {
        mediaProjectionHeld = false
        if (!turnActive && !microphoneHeld) {
          stopSelf()
          return START_NOT_STICKY
        }
      }
      ACTION_ENABLE_MICROPHONE -> microphoneHeld = true
      ACTION_DISABLE_MICROPHONE -> {
        microphoneHeld = false
        if (!turnActive && !mediaProjectionHeld) {
          stopSelf()
          return START_NOT_STICKY
        }
      }
    }

    val notification = latestNotification ?: LiveUpdateManager.buildLiveNotification(
      context = this,
      conversationId = "",
      phase = if (mediaProjectionHeld && !turnActive) "running_tool" else "starting",
      shortText = if (microphoneHeld && !turnActive) "语音聆听" else if (mediaProjectionHeld && !turnActive) "截屏兜底" else "运行中",
      title = "Meridian",
      detail = if (microphoneHeld && !turnActive) {
        "语音助手正在聆听（可随时喊“停”中止）"
      } else if (mediaProjectionHeld && !turnActive) {
        "屏幕投影截屏兜底已就绪（可在权限管理中随时停止）"
      } else {
        "正在后台运行…"
      },
      stepIndex = 1,
    )

    val startedOk = try {
      if (Build.VERSION.SDK_INT >= 34) {
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        if (mediaProjectionHeld) {
          types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        }
        if (microphoneHeld) {
          types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        }
        startForeground(LiveUpdateManager.ID_AGENT_LIVE, notification, types)
      } else {
        startForeground(LiveUpdateManager.ID_AGENT_LIVE, notification)
      }
      true
    } catch (_: Throwable) {
      false
    }

    if (intent?.action == ACTION_ENABLE_MEDIA_PROJECTION) {
      if (!startedOk) {
        mediaProjectionHeld = false
      }
      drainProjectionReadyCallbacks(startedOk)
    }

    return START_NOT_STICKY
  }

  override fun onDestroy() {
    isRunning = false
    turnActive = false
    mediaProjectionHeld = false
    microphoneHeld = false
    latestNotification = null
    drainProjectionReadyCallbacks(false)
    releaseWakeLock()
    super.onDestroy()
  }

  private fun acquireWakeLock() {
    try {
      val pm = getSystemService(PowerManager::class.java) ?: return
      val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Meridian::AgentLiveTurn")
      lock.setReferenceCounted(false)
      // Bounded safety ceiling so an abnormal crash can never hold CPU awake forever.
      lock.acquire(30L * 60L * 1000L)
      wakeLock = lock
    } catch (_: Exception) {
      wakeLock = null
    }
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Exception) {
    } finally {
      wakeLock = null
    }
  }

  companion object {
    private const val ACTION_ENABLE_MEDIA_PROJECTION = "cn.yuxiaoqiu.meridian.action.ENABLE_MEDIA_PROJECTION"
    private const val ACTION_DISABLE_MEDIA_PROJECTION = "cn.yuxiaoqiu.meridian.action.DISABLE_MEDIA_PROJECTION"
    private const val ACTION_ENABLE_MICROPHONE = "cn.yuxiaoqiu.meridian.action.ENABLE_MICROPHONE"
    private const val ACTION_DISABLE_MICROPHONE = "cn.yuxiaoqiu.meridian.action.DISABLE_MICROPHONE"

    @Volatile
    internal var isRunning: Boolean = false
      private set

    @Volatile
    private var turnActive: Boolean = false

    @Volatile
    private var mediaProjectionHeld: Boolean = false

    @Volatile
    private var microphoneHeld: Boolean = false

    @Volatile
    private var latestNotification: Notification? = null

    private val projectionReadyCallbacks = CopyOnWriteArrayList<(Boolean) -> Unit>()

    private fun drainProjectionReadyCallbacks(ok: Boolean) {
      val snapshot = projectionReadyCallbacks.toList()
      projectionReadyCallbacks.clear()
      for (cb in snapshot) {
        try {
          cb(ok)
        } catch (_: Throwable) {
        }
      }
    }

    fun startOrUpdate(context: Context, notification: Notification) {
      turnActive = true
      latestNotification = notification
      if (isRunning) {
        if (LiveUpdateManager.canPostNotifications(context)) {
          NotificationManagerCompat.from(context).notify(LiveUpdateManager.ID_AGENT_LIVE, notification)
        }
        return
      }
      val intent = Intent(context, AgentForegroundService::class.java)
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (_: Exception) {
        // Android 12+ may refuse starting a foreground service strictly from
        // background if the activity was already paused; still surface the
        // Live Update notification so the user never goes blind.
        if (LiveUpdateManager.canPostNotifications(context)) {
          NotificationManagerCompat.from(context).notify(LiveUpdateManager.ID_AGENT_LIVE, notification)
        }
      }
    }

    /**
     * Promote this foreground service to include `FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION`
     * before calling `MediaProjectionManager.getMediaProjection(...)` (Android 14+ requirement).
     */
    fun ensureMediaProjectionForeground(context: Context, onReady: (Boolean) -> Unit) {
      projectionReadyCallbacks.add(onReady)
      val intent = Intent(context, AgentForegroundService::class.java).apply {
        action = ACTION_ENABLE_MEDIA_PROJECTION
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (_: Throwable) {
        drainProjectionReadyCallbacks(false)
      }
    }

    fun onMediaProjectionStopped(context: Context) {
      mediaProjectionHeld = false
      if (!isRunning) return
      if (!turnActive) {
        latestNotification = null
        context.stopService(Intent(context, AgentForegroundService::class.java))
        return
      }
      // Agent turn is still active: downgrade FGS type back to SPECIAL_USE alone.
      val intent = Intent(context, AgentForegroundService::class.java).apply {
        action = ACTION_DISABLE_MEDIA_PROJECTION
      }
      try {
        context.startService(intent)
      } catch (_: Throwable) {
      }
    }

    fun ensureMicrophoneForeground(context: Context) {
      val intent = Intent(context, AgentForegroundService::class.java).apply {
        action = ACTION_ENABLE_MICROPHONE
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (_: Throwable) {
      }
    }

    fun onMicrophoneStopped(context: Context) {
      microphoneHeld = false
      if (!isRunning) return
      if (!turnActive && !mediaProjectionHeld) {
        latestNotification = null
        context.stopService(Intent(context, AgentForegroundService::class.java))
        return
      }
      val intent = Intent(context, AgentForegroundService::class.java).apply {
        action = ACTION_DISABLE_MICROPHONE
      }
      try {
        context.startService(intent)
      } catch (_: Throwable) {
      }
    }

    fun stop(context: Context): Boolean {
      turnActive = false
      latestNotification = null
      if (!isRunning) return true
      if (mediaProjectionHeld || microphoneHeld) {
        val intent = Intent(context, AgentForegroundService::class.java).apply {
          action = if (mediaProjectionHeld) ACTION_ENABLE_MEDIA_PROJECTION else ACTION_ENABLE_MICROPHONE
        }
        try {
          context.startService(intent)
        } catch (_: Throwable) {
        }
        return false
      }
      context.stopService(Intent(context, AgentForegroundService::class.java))
      return true
    }
  }
}
