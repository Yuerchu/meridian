package cn.yuxiaoqiu.meridian.phone

import android.os.Binder
import android.os.IBinder
import android.os.IInterface
import android.os.Parcel

/**
 * Pure-Kotlin Android Binder interface for [ShizukuShellService].
 *
 * Written directly on [Binder]/[IInterface] rather than `.aidl` because
 * Android's `aidl.exe` embeds raw Windows paths (`C:\Users\...\universal\...`)
 * in generated Java comments, which `javac` rejects as illegal `\u` unicode
 * escapes. Wire semantics are identical to AIDL, including Shizuku's reserved
 * `destroy` transaction code (`16777114`).
 */
interface IPhoneShellService : IInterface {
  fun getUid(): Int
  fun execShell(command: String): String
  fun captureDisplayPng(displayId: Int): ByteArray
  fun ensureVirtualDisplay(width: Int, height: Int, densityDpi: Int): Int
  fun releaseVirtualDisplay()
  fun destroy()

  abstract class Stub : Binder(), IPhoneShellService {
    init {
      attachInterface(this, DESCRIPTOR)
    }

    override fun asBinder(): IBinder = this

    override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
      when (code) {
        INTERFACE_TRANSACTION -> {
          reply?.writeString(DESCRIPTOR)
          return true
        }
        TRANSACTION_GET_UID -> {
          data.enforceInterface(DESCRIPTOR)
          val result = getUid()
          reply?.writeNoException()
          reply?.writeInt(result)
          return true
        }
        TRANSACTION_EXEC_SHELL -> {
          data.enforceInterface(DESCRIPTOR)
          val command = data.readString().orEmpty()
          val result = execShell(command)
          reply?.writeNoException()
          reply?.writeString(result)
          return true
        }
        TRANSACTION_CAPTURE_DISPLAY_PNG -> {
          data.enforceInterface(DESCRIPTOR)
          val displayId = data.readInt()
          val result = captureDisplayPng(displayId)
          reply?.writeNoException()
          reply?.writeByteArray(result)
          return true
        }
        TRANSACTION_ENSURE_VIRTUAL_DISPLAY -> {
          data.enforceInterface(DESCRIPTOR)
          val width = data.readInt()
          val height = data.readInt()
          val densityDpi = data.readInt()
          val result = ensureVirtualDisplay(width, height, densityDpi)
          reply?.writeNoException()
          reply?.writeInt(result)
          return true
        }
        TRANSACTION_RELEASE_VIRTUAL_DISPLAY -> {
          data.enforceInterface(DESCRIPTOR)
          releaseVirtualDisplay()
          reply?.writeNoException()
          return true
        }
        TRANSACTION_DESTROY -> {
          data.enforceInterface(DESCRIPTOR)
          destroy()
          reply?.writeNoException()
          return true
        }
      }
      return super.onTransact(code, data, reply, flags)
    }

    private class Proxy(private val remote: IBinder) : IPhoneShellService {
      override fun asBinder(): IBinder = remote

      override fun getUid(): Int {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          remote.transact(TRANSACTION_GET_UID, data, reply, 0)
          reply.readException()
          reply.readInt()
        } finally {
          reply.recycle()
          data.recycle()
        }
      }

      override fun execShell(command: String): String {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          data.writeString(command)
          remote.transact(TRANSACTION_EXEC_SHELL, data, reply, 0)
          reply.readException()
          reply.readString().orEmpty()
        } finally {
          reply.recycle()
          data.recycle()
        }
      }

      override fun captureDisplayPng(displayId: Int): ByteArray {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          data.writeInt(displayId)
          remote.transact(TRANSACTION_CAPTURE_DISPLAY_PNG, data, reply, 0)
          reply.readException()
          reply.createByteArray() ?: ByteArray(0)
        } finally {
          reply.recycle()
          data.recycle()
        }
      }

      override fun ensureVirtualDisplay(width: Int, height: Int, densityDpi: Int): Int {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          data.writeInt(width)
          data.writeInt(height)
          data.writeInt(densityDpi)
          remote.transact(TRANSACTION_ENSURE_VIRTUAL_DISPLAY, data, reply, 0)
          reply.readException()
          reply.readInt()
        } finally {
          reply.recycle()
          data.recycle()
        }
      }

      override fun releaseVirtualDisplay() {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          remote.transact(TRANSACTION_RELEASE_VIRTUAL_DISPLAY, data, reply, 0)
          reply.readException()
        } finally {
          reply.recycle()
          data.recycle()
        }
      }

      override fun destroy() {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
          data.writeInterfaceToken(DESCRIPTOR)
          remote.transact(TRANSACTION_DESTROY, data, reply, 0)
          reply.readException()
        } finally {
          reply.recycle()
          data.recycle()
        }
      }
    }

    companion object {
      private const val DESCRIPTOR = "cn.yuxiaoqiu.meridian.phone.IPhoneShellService"
      private const val TRANSACTION_GET_UID = IBinder.FIRST_CALL_TRANSACTION + 0
      private const val TRANSACTION_EXEC_SHELL = IBinder.FIRST_CALL_TRANSACTION + 1
      private const val TRANSACTION_CAPTURE_DISPLAY_PNG = IBinder.FIRST_CALL_TRANSACTION + 2
      private const val TRANSACTION_ENSURE_VIRTUAL_DISPLAY = IBinder.FIRST_CALL_TRANSACTION + 3
      private const val TRANSACTION_RELEASE_VIRTUAL_DISPLAY = IBinder.FIRST_CALL_TRANSACTION + 4
      // Shizuku reserved transaction code for UserService teardown.
      private const val TRANSACTION_DESTROY = 16777114

      fun asInterface(binder: IBinder?): IPhoneShellService? {
        if (binder == null) return null
        val local = binder.queryLocalInterface(DESCRIPTOR)
        if (local is IPhoneShellService) return local
        return Proxy(binder)
      }
    }
  }
}
