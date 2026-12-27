package cn.yuxiaoqiu.meridian

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed Android Keystore + BiometricPrompt.CryptoObject bridge for
 * Meridian vault encryption (#57 Phase 4).
 *
 * Keys are generated inside AndroidKeyStore (preferring StrongBox on API 28+,
 * falling back cleanly to TEE) with `setUserAuthenticationRequired(true)` and
 * `setInvalidatedByBiometricEnrollment(true)`.
 */
object BiometricVaultBridge {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_IV_LEN = 12
  private const val GCM_TAG_BITS = 128

  @JvmStatic
  fun probeAvailability(context: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
      return "Biometric hardware unlock requires Android 9 (API 28) or newer."
    }
    val manager = BiometricManager.from(context)
    return when (manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)) {
      BiometricManager.BIOMETRIC_SUCCESS -> "available"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ->
        "No strong biometrics enrolled on this device (enroll fingerprint or face in Android Settings)."
      BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE ->
        "This device does not have strong biometric hardware."
      BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE ->
        "Biometric hardware is currently unavailable."
      BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED ->
        "A security update is required before biometrics can be used."
      else -> "Strong biometric authentication is not available on this device."
    }
  }

  @JvmStatic
  fun enroll(
    reqId: Int,
    keyAlias: String,
    secretBase64: String,
    title: String,
    subtitle: String,
  ) {
    val activity = MainActivity.instance
    if (activity == null) {
      dispatchError(reqId, "MainActivity is not active for biometric enrollment.")
      return
    }
    activity.runOnUiThread {
      try {
        val secretBytes = Base64.decode(secretBase64, Base64.DEFAULT)
        val secretKey = generateHardwareKey(keyAlias)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setSubtitle(subtitle)
          .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
          .setNegativeButtonText("Cancel")
          .build()

        val executor = ContextCompat.getMainExecutor(activity)
        val prompt = BiometricPrompt(
          activity,
          executor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              try {
                val authedCipher = result.cryptoObject?.cipher
                  ?: throw IllegalStateException("BiometricPrompt returned null CryptoObject cipher")
                val ciphertext = authedCipher.doFinal(secretBytes)
                val iv = authedCipher.iv
                secretBytes.fill(0)
                if (iv == null || iv.size != GCM_IV_LEN) {
                  throw IllegalStateException("Unexpected GCM IV length ${iv?.size ?: 0}")
                }
                val combined = ByteArray(GCM_IV_LEN + ciphertext.size)
                System.arraycopy(iv, 0, combined, 0, GCM_IV_LEN)
                System.arraycopy(ciphertext, 0, combined, GCM_IV_LEN, ciphertext.size)
                val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)
                activity.nativeOnBiometricResult(reqId, encoded, null)
              } catch (e: Exception) {
                secretBytes.fill(0)
                deleteKey(keyAlias)
                activity.nativeOnBiometricResult(reqId, null, "Hardware biometric encryption failed: ${e.message}")
              }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              secretBytes.fill(0)
              deleteKey(keyAlias)
              activity.nativeOnBiometricResult(reqId, null, errString.toString())
            }
          },
        )
        prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) {
        deleteKey(keyAlias)
        activity.nativeOnBiometricResult(reqId, null, "Failed to start biometric enrollment: ${e.message}")
      }
    }
  }

  @JvmStatic
  fun unlock(
    reqId: Int,
    keyAlias: String,
    wrappedBase64: String,
    title: String,
    subtitle: String,
  ) {
    val activity = MainActivity.instance
    if (activity == null) {
      dispatchError(reqId, "MainActivity is not active for biometric unlock.")
      return
    }
    activity.runOnUiThread {
      try {
        val combined = Base64.decode(wrappedBase64, Base64.DEFAULT)
        if (combined.size <= GCM_IV_LEN) {
          activity.nativeOnBiometricResult(reqId, null, "Corrupt Android biometric slot payload.")
          return@runOnUiThread
        }
        val iv = combined.copyOfRange(0, GCM_IV_LEN)
        val ciphertext = combined.copyOfRange(GCM_IV_LEN, combined.size)

        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val secretKey = ks.getKey(keyAlias, null) as? SecretKey
          ?: run {
            activity.nativeOnBiometricResult(
              reqId,
              null,
              "Android Keystore key not found or invalidated (use Recovery Key or passphrase).",
            )
            return@runOnUiThread
          }

        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setSubtitle(subtitle)
          .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
          .setNegativeButtonText("Cancel")
          .build()

        val executor = ContextCompat.getMainExecutor(activity)
        val prompt = BiometricPrompt(
          activity,
          executor,
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              try {
                val authedCipher = result.cryptoObject?.cipher
                  ?: throw IllegalStateException("BiometricPrompt returned null CryptoObject cipher")
                val plaintext = authedCipher.doFinal(ciphertext)
                val encoded = Base64.encodeToString(plaintext, Base64.NO_WRAP)
                plaintext.fill(0)
                activity.nativeOnBiometricResult(reqId, encoded, null)
              } catch (e: Exception) {
                activity.nativeOnBiometricResult(reqId, null, "Hardware biometric decryption failed: ${e.message}")
              }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              activity.nativeOnBiometricResult(reqId, null, errString.toString())
            }
          },
        )
        prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) {
        activity.nativeOnBiometricResult(
          reqId,
          null,
          "Biometric key could not be initialized (new biometrics may have invalidated it; use Recovery Key or passphrase): ${e.message}",
        )
      }
    }
  }

  @JvmStatic
  fun deleteKey(keyAlias: String) {
    try {
      val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
      if (ks.containsAlias(keyAlias)) {
        ks.deleteEntry(keyAlias)
      }
    } catch (_: Exception) {
      // Best-effort cleanup.
    }
  }

  private fun generateHardwareKey(alias: String): SecretKey {
    deleteKey(alias)
    val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val baseBuilder = { useStrongBox: Boolean ->
      val builder = KeyGenParameterSpec.Builder(
        alias,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setKeySize(256)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setUserAuthenticationRequired(true)
        .setInvalidatedByBiometricEnrollment(true)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
      }
      if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        builder.setIsStrongBoxBacked(true)
      }
      builder.build()
    }

    return try {
      keyGen.init(baseBuilder(true))
      keyGen.generateKey()
    } catch (_: StrongBoxUnavailableException) {
      keyGen.init(baseBuilder(false))
      keyGen.generateKey()
    }
  }

  private fun dispatchError(reqId: Int, message: String) {
    MainActivity.instance?.nativeOnBiometricResult(reqId, null, message)
  }
}
