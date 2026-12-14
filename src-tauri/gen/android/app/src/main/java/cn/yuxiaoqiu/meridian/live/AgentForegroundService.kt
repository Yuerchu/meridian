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

/**
 * Special-use foreground service that keeps the Rust tokio runtime alive while
 * the user switches away from Meridian, and anchors the Android 16 Live Update
 * notification ([LiveUpdateManager.ID_AGENT_LIVE]).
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
    val notification = latestNotification ?: LiveUpdateManager.buildLiveNotification(
      context = this,
      conversationId = "",
      phase = "starting",
      shortText = "运行中",
      title = "Meridian",
      detail = "正在后台运行…",
      stepIndex = 1,
    )
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(
        LiveUpdateManager.ID_AGENT_LIVE,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
      )
    } else {
      startForeground(LiveUpdateManager.ID_AGENT_LIVE, notification)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    isRunning = false
    latestNotification = null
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
    @Volatile
    private var isRunning: Boolean = false

    @Volatile
    private var latestNotification: Notification? = null

    fun startOrUpdate(context: Context, notification: Notification) {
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

    fun stop(context: Context) {
      latestNotification = null
      if (!isRunning) return
      context.stopService(Intent(context, AgentForegroundService::class.java))
    }
  }
}
