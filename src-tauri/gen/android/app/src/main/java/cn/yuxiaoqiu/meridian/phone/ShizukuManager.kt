package cn.yuxiaoqiu.meridian.phone

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.IBinder
import cn.yuxiaoqiu.meridian.BuildConfig
import rikka.shizuku.Shizuku
import rikka.shizuku.ShizukuProvider
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * App-process coordinator for Shizuku authorization and binding to
 * [ShizukuShellService]. Shizuku itself is the single source of truth for
 * authorization state (`Shizuku.checkSelfPermission()`).
 */
object ShizukuManager {
  const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"

  private val permReqSeq = AtomicInteger(42001)
  private val bindLock = Any()
  private val listenersRegistered = AtomicBoolean(false)

  @Volatile
  private var boundService: IPhoneShellService? = null

  @Volatile
  private var boundConnection: ServiceConnection? = null

  private val userServiceArgs: Shizuku.UserServiceArgs by lazy {
    Shizuku.UserServiceArgs(
      ComponentName(BuildConfig.APPLICATION_ID, ShizukuShellService::class.java.name)
    )
      .daemon(false)
      .processNameSuffix("shizuku_phone")
      .debuggable(BuildConfig.DEBUG)
      .version(BuildConfig.VERSION_CODE)
  }

  fun init() {
    ensureListeners()
  }

  private fun ensureListeners() {
    if (listenersRegistered.compareAndSet(false, true)) {
      try {
        Shizuku.addBinderReceivedListenerSticky {
          // Binder arrived from ShizukuProvider; subsequent isRunning()/isGranted()
          // checks now see the live binder immediately.
        }
        Shizuku.addBinderDeadListener {
          synchronized(bindLock) {
            boundService = null
            boundConnection = null
          }
        }
      } catch (_: Throwable) {
        listenersRegistered.set(false)
      }
    }
  }

  fun isInstalled(context: Context): Boolean {
    return try {
      val pm = context.packageManager
      if (Build.VERSION.SDK_INT >= 33) {
        pm.getPackageInfo(SHIZUKU_PACKAGE, PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        pm.getPackageInfo(SHIZUKU_PACKAGE, 0)
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun isRunning(): Boolean {
    ensureListeners()
    return try {
      Shizuku.pingBinder()
    } catch (_: Throwable) {
      false
    }
  }

  fun isGranted(): Boolean {
    if (!isRunning()) return false
    return try {
      !Shizuku.isPreV11() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
    } catch (_: Throwable) {
      false
    }
  }

  fun getUid(): Int? {
    if (!isGranted()) return null
    return try {
      Shizuku.getUid()
    } catch (_: Throwable) {
      null
    }
  }

  fun requestPermissionBlocking(context: Context? = null): Boolean {
    ensureListeners()
    if (!isRunning() && context != null) {
      // If Shizuku was started after Meridian launched, actively request the
      // binder once before concluding Shizuku is not running.
      try {
        ShizukuProvider.requestBinderForNonProviderProcess(context.applicationContext)
        Thread.sleep(250L)
      } catch (_: Throwable) {
      }
    }
    if (!isRunning()) {
      throw IllegalStateException("Shizuku 服务未运行：请先打开 Shizuku 并启动服务（支持无线调试或 Root 模式），再点「请求授权」。")
    }
    if (Shizuku.isPreV11()) {
      throw IllegalStateException("Shizuku v11 or newer is required.")
    }
    if (Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED) {
      return true
    }

    val reqCode = permReqSeq.incrementAndGet()
    val latch = CountDownLatch(1)
    val grantedRef = AtomicBoolean(false)
    val listener = Shizuku.OnRequestPermissionResultListener { code, grantResult ->
      if (code == reqCode) {
        grantedRef.set(grantResult == PackageManager.PERMISSION_GRANTED)
        latch.countDown()
      }
    }

    Shizuku.addRequestPermissionResultListener(listener)
    try {
      Shizuku.requestPermission(reqCode)
      latch.await(60, TimeUnit.SECONDS)
      return grantedRef.get() || isGranted()
    } finally {
      Shizuku.removeRequestPermissionResultListener(listener)
    }
  }

  fun requireService(): IPhoneShellService {
    if (!isGranted()) {
      throw IllegalStateException(
        "Shizuku permission is not granted or Shizuku is disconnected. " +
          "Re-authorize Shizuku or switch backend in Meridian Settings -> Permissions."
      )
    }

    val existing = boundService
    if (existing != null && existing.asBinder().isBinderAlive) {
      return existing
    }

    synchronized(bindLock) {
      val again = boundService
      if (again != null && again.asBinder().isBinderAlive) {
        return again
      }

      val latch = CountDownLatch(1)
      val ref = AtomicReference<IPhoneShellService?>(null)
      val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
          val iface = IPhoneShellService.Stub.asInterface(service)
          boundService = iface
          ref.set(iface)
          latch.countDown()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
          synchronized(bindLock) {
            if (boundConnection === this) {
              boundService = null
              boundConnection = null
            }
          }
        }
      }

      boundConnection = conn
      Shizuku.bindUserService(userServiceArgs, conn)
      if (!latch.await(8, TimeUnit.SECONDS)) {
        try { Shizuku.unbindUserService(userServiceArgs, conn, true) } catch (_: Throwable) { }
        boundService = null
        boundConnection = null
        throw IllegalStateException("Timed out binding Meridian Shizuku UserService.")
      }
      return ref.get()
        ?: throw IllegalStateException("Shizuku UserService connected with null binder.")
    }
  }

  fun releaseVirtualDisplayIfBound() {
    val svc = boundService
    if (svc != null && svc.asBinder().isBinderAlive) {
      try {
        svc.releaseVirtualDisplay()
      } catch (_: Throwable) {
      }
    }
  }

  fun unbind() {
    releaseVirtualDisplayIfBound()
    synchronized(bindLock) {
      val conn = boundConnection
      boundService = null
      boundConnection = null
      if (conn != null && isRunning()) {
        try {
          Shizuku.unbindUserService(userServiceArgs, conn, true)
        } catch (_: Throwable) {
        }
      }
    }
  }
}
