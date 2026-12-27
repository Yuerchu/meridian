//! Platform biometric and hardware-backed vault unlock adapters (#57 Phase 4).
//!
//! - **Windows**: Prefers hardware TPM 2.0 KSP (`MS_PLATFORM_CRYPTO_PROVIDER`,
//!   RSA-2048 OAEP-SHA256) gated by Windows Hello (`UserConsentVerifier`). When
//!   no usable TPM 2.0 is available, automatically falls back to user-scoped
//!   Windows DPAPI (`CryptProtectData`) + Windows Hello and discloses the
//!   protection tier (`OsDpapiFallback`) honestly in Settings.
//! - **Android**: Uses `BiometricVaultBridge.kt` (`androidx.biometric`
//!   `BiometricPrompt.CryptoObject` + hardware-backed Android Keystore
//!   StrongBox/TEE AES-256-GCM).
//! - **macOS / Linux**: Reports capability cleanly (Linux guides users to
//!   `PassphraseScrypt`; macOS Touch ID `SecAccessControl` slot is reserved for
//!   macOS bundle builds).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use meridian_core::secrets::{PlatformBiometricProvider, PlatformBiometricSlotDescriptor};
use rand::TryRng;
use rand::rngs::SysRng;
use zeroize::Zeroizing;

/// Honest hardware/OS protection tier disclosed to the user in Settings and on
/// the Lock Screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BiometricProtectionTier {
    /// Windows TPM 2.0 KSP (`MS_PLATFORM_CRYPTO_PROVIDER`) + Windows Hello.
    HardwareTpm,
    /// Android Keystore hardware-backed (StrongBox / TEE) + `BiometricPrompt.CryptoObject`.
    HardwareKeystore,
    /// macOS Secure Enclave / Keychain `SecAccessControl` Touch ID.
    #[allow(dead_code)]
    HardwareSecureEnclave,
    /// Windows Hello + user-scoped DPAPI fallback (no usable TPM 2.0 present).
    OsDpapiFallback,
    /// Platform biometric hardware unlock is unavailable on this host.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BiometricCapability {
    pub available: bool,
    pub provider: Option<PlatformBiometricProvider>,
    pub protection_tier: BiometricProtectionTier,
    pub tpm_present: bool,
    pub unavailable_reason: Option<String>,
}

pub struct EnrolledBiometricSlot {
    pub provider: PlatformBiometricProvider,
    pub key_id: String,
    pub wrapped_kek_b64: String,
    pub unwrapped_kek_secret: Zeroizing<[u8; 32]>,
}

pub fn protection_tier_for_provider(provider: PlatformBiometricProvider) -> BiometricProtectionTier {
    match provider {
        PlatformBiometricProvider::WindowsTpmHello => BiometricProtectionTier::HardwareTpm,
        PlatformBiometricProvider::WindowsDpapiHello => BiometricProtectionTier::OsDpapiFallback,
        PlatformBiometricProvider::AndroidBiometricKeystore => BiometricProtectionTier::HardwareKeystore,
        PlatformBiometricProvider::MacosTouchIdKeychain => BiometricProtectionTier::HardwareSecureEnclave,
    }
}

fn generate_slot_kek_secret() -> Result<Zeroizing<[u8; 32]>, String> {
    let mut secret = Zeroizing::new([0_u8; 32]);
    let mut rng = SysRng;
    rng.try_fill_bytes(&mut secret[..])
        .map_err(|e| format!("failed to read OS cryptographic randomness: {e}"))?;
    Ok(secret)
}

/// Probe current host biometric & TPM 2.0 hardware capability.
pub async fn probe_capability() -> BiometricCapability {
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(windows_impl::probe_capability_sync)
            .await
            .unwrap_or_else(|e| BiometricCapability {
                available: false,
                provider: None,
                protection_tier: BiometricProtectionTier::Unavailable,
                tpm_present: false,
                unavailable_reason: Some(format!("failed to probe Windows Hello capability: {e}")),
            })
    }

    #[cfg(target_os = "android")]
    {
        tokio::task::spawn_blocking(android_impl::probe_capability_sync)
            .await
            .unwrap_or_else(|e| BiometricCapability {
                available: false,
                provider: None,
                protection_tier: BiometricProtectionTier::Unavailable,
                tpm_present: false,
                unavailable_reason: Some(format!("failed to probe Android biometric capability: {e}")),
            })
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        BiometricCapability {
            available: false,
            provider: None,
            protection_tier: BiometricProtectionTier::Unavailable,
            tpm_present: false,
            unavailable_reason: Some(
                "Platform biometric unlock is not available on this OS build; use a local vault passphrase instead."
                    .into(),
            ),
        }
    }
}

/// Prompt the user via platform biometrics and enroll a new hardware/OS-wrapped
/// 256-bit slot KEK secret.
pub async fn enroll_slot(app: &tauri::AppHandle) -> Result<EnrolledBiometricSlot, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = windows_impl::main_window_hwnd_raw(app);
        tokio::task::spawn_blocking(move || windows_impl::enroll_slot_sync(hwnd))
            .await
            .map_err(|e| format!("Windows biometric enrollment worker failed: {e}"))?
    }

    #[cfg(target_os = "android")]
    {
        let _ = app;
        android_impl::enroll_slot().await
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = app;
        Err("Platform biometric unlock is not supported on this OS build.".into())
    }
}

/// Prompt the user via platform biometrics and unwrap the 256-bit slot KEK
/// secret from `slot`.
pub async fn unlock_slot(
    app: &tauri::AppHandle,
    slot: &PlatformBiometricSlotDescriptor,
) -> Result<Zeroizing<[u8; 32]>, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = windows_impl::main_window_hwnd_raw(app);
        let slot = slot.clone();
        tokio::task::spawn_blocking(move || windows_impl::unlock_slot_sync(hwnd, &slot))
            .await
            .map_err(|e| format!("Windows biometric unlock worker failed: {e}"))?
    }

    #[cfg(target_os = "android")]
    {
        let _ = app;
        android_impl::unlock_slot(slot).await
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, slot);
        Err("Platform biometric unlock is not supported on this OS build.".into())
    }
}

/// Best-effort deletion of the hardware-stored key when the user disables
/// biometric unlock or recovers their vault.
pub async fn delete_slot_key(slot: PlatformBiometricSlotDescriptor) {
    #[cfg(target_os = "windows")]
    {
        let _ = tokio::task::spawn_blocking(move || windows_impl::delete_slot_key_sync(&slot)).await;
    }

    #[cfg(target_os = "android")]
    {
        let _ = tokio::task::spawn_blocking(move || android_impl::delete_slot_key_sync(&slot)).await;
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = slot;
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::*;
    use std::ffi::c_void;
    use tauri::Manager;
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    };
    use windows::Win32::Foundation::{HLOCAL, HWND, LocalFree};
    use windows::Win32::Security::Cryptography::{
        BCRYPT_OAEP_PADDING_INFO, BCRYPT_RSA_ALGORITHM, BCRYPT_SHA256_ALGORITHM, CERT_KEY_SPEC, CRYPT_INTEGER_BLOB,
        CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData, MS_PLATFORM_CRYPTO_PROVIDER,
        NCRYPT_ALLOW_DECRYPT_FLAG, NCRYPT_FLAGS, NCRYPT_HANDLE, NCRYPT_KEY_HANDLE, NCRYPT_KEY_USAGE_PROPERTY,
        NCRYPT_LENGTH_PROPERTY, NCRYPT_OVERWRITE_KEY_FLAG, NCRYPT_PAD_OAEP_FLAG, NCRYPT_PROV_HANDLE,
        NCryptCreatePersistedKey, NCryptDecrypt, NCryptDeleteKey, NCryptEncrypt, NCryptFinalizeKey, NCryptFreeObject,
        NCryptOpenKey, NCryptOpenStorageProvider, NCryptSetProperty,
    };
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows::core::{HSTRING, PCWSTR};
    use windows_future::IAsyncOperation;
    use zeroize::Zeroize;

    struct ProvGuard(NCRYPT_PROV_HANDLE);
    impl Drop for ProvGuard {
        fn drop(&mut self) {
            if self.0.0 != 0 {
                unsafe {
                    let _ = NCryptFreeObject(NCRYPT_HANDLE(self.0.0));
                }
            }
        }
    }

    struct KeyGuard(NCRYPT_KEY_HANDLE);
    impl Drop for KeyGuard {
        fn drop(&mut self) {
            if self.0.0 != 0 {
                unsafe {
                    let _ = NCryptFreeObject(NCRYPT_HANDLE(self.0.0));
                }
            }
        }
    }

    pub(super) fn main_window_hwnd_raw(app: &tauri::AppHandle) -> Option<isize> {
        app.get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
    }

    pub(super) fn probe_tpm_ksp() -> bool {
        let mut hprov = NCRYPT_PROV_HANDLE::default();
        let ok = unsafe { NCryptOpenStorageProvider(&mut hprov, MS_PLATFORM_CRYPTO_PROVIDER, 0).is_ok() };
        if ok {
            let _guard = ProvGuard(hprov);
            true
        } else {
            false
        }
    }

    fn check_windows_hello_availability() -> Result<UserConsentVerifierAvailability, String> {
        let op = UserConsentVerifier::CheckAvailabilityAsync()
            .map_err(|e| format!("Windows Hello availability check failed: {e}"))?;
        op.join()
            .map_err(|e| format!("Windows Hello availability query failed: {e}"))
    }

    pub(super) fn probe_capability_sync() -> BiometricCapability {
        let tpm_present = probe_tpm_ksp();
        match check_windows_hello_availability() {
            Ok(UserConsentVerifierAvailability::Available) => {
                if tpm_present {
                    BiometricCapability {
                        available: true,
                        provider: Some(PlatformBiometricProvider::WindowsTpmHello),
                        protection_tier: BiometricProtectionTier::HardwareTpm,
                        tpm_present: true,
                        unavailable_reason: None,
                    }
                } else {
                    BiometricCapability {
                        available: true,
                        provider: Some(PlatformBiometricProvider::WindowsDpapiHello),
                        protection_tier: BiometricProtectionTier::OsDpapiFallback,
                        tpm_present: false,
                        unavailable_reason: None,
                    }
                }
            }
            Ok(other) => {
                let reason = match other {
                    UserConsentVerifierAvailability::DeviceNotPresent => {
                        "No Windows Hello biometric sensor or PIN verifier is present on this device."
                    }
                    UserConsentVerifierAvailability::NotConfiguredForUser => {
                        "Windows Hello is not configured for the current Windows account (set up a PIN, fingerprint, or face in Windows Settings)."
                    }
                    UserConsentVerifierAvailability::DisabledByPolicy => "Windows Hello is disabled by system policy.",
                    UserConsentVerifierAvailability::DeviceBusy => "Windows Hello biometric device is currently busy.",
                    _ => "Windows Hello is unavailable on this device.",
                };
                BiometricCapability {
                    available: false,
                    provider: None,
                    protection_tier: BiometricProtectionTier::Unavailable,
                    tpm_present,
                    unavailable_reason: Some(reason.into()),
                }
            }
            Err(err) => BiometricCapability {
                available: false,
                provider: None,
                protection_tier: BiometricProtectionTier::Unavailable,
                tpm_present,
                unavailable_reason: Some(err),
            },
        }
    }

    fn request_windows_hello(hwnd_raw: Option<isize>, message: &str) -> Result<(), String> {
        let msg = HSTRING::from(message);
        let result = if let Some(raw) = hwnd_raw.filter(|&v| v != 0) {
            let hwnd = HWND(raw as *mut c_void);
            match windows::core::factory::<UserConsentVerifier, IUserConsentVerifierInterop>() {
                Ok(interop) => {
                    let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
                        interop
                            .RequestVerificationForWindowAsync(hwnd, &msg)
                            .map_err(|e| format!("Windows Hello prompt failed: {e}"))?
                    };
                    op.join()
                        .map_err(|e| format!("Windows Hello verification failed: {e}"))?
                }
                Err(_) => UserConsentVerifier::RequestVerificationAsync(&msg)
                    .map_err(|e| format!("Windows Hello prompt failed: {e}"))?
                    .join()
                    .map_err(|e| format!("Windows Hello verification failed: {e}"))?,
            }
        } else {
            UserConsentVerifier::RequestVerificationAsync(&msg)
                .map_err(|e| format!("Windows Hello prompt failed: {e}"))?
                .join()
                .map_err(|e| format!("Windows Hello verification failed: {e}"))?
        };

        match result {
            UserConsentVerificationResult::Verified => Ok(()),
            UserConsentVerificationResult::Canceled => Err("Windows Hello verification was canceled.".into()),
            UserConsentVerificationResult::DeviceNotPresent => Err("Windows Hello device is not present.".into()),
            UserConsentVerificationResult::NotConfiguredForUser => {
                Err("Windows Hello is not configured for this Windows account.".into())
            }
            UserConsentVerificationResult::DisabledByPolicy => {
                Err("Windows Hello is disabled by system policy.".into())
            }
            UserConsentVerificationResult::DeviceBusy => Err("Windows Hello device is busy; try again.".into()),
            UserConsentVerificationResult::RetriesExhausted => {
                Err("Too many failed Windows Hello attempts; try again or use your passphrase / Recovery Key.".into())
            }
            _ => Err("Windows Hello verification did not succeed.".into()),
        }
    }

    fn wide_z(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Create a persistent RSA-2048 key inside the Windows TPM 2.0 KSP
    /// (`MS_PLATFORM_CRYPTO_PROVIDER`) and seal `secret` using OAEP-SHA256.
    pub(super) fn tpm_seal_secret(key_id: &str, secret: &[u8; 32]) -> Result<Vec<u8>, String> {
        let mut hprov = NCRYPT_PROV_HANDLE::default();
        unsafe {
            NCryptOpenStorageProvider(&mut hprov, MS_PLATFORM_CRYPTO_PROVIDER, 0)
                .map_err(|e| format!("TPM 2.0 provider unavailable: {e}"))?;
        }
        let prov = ProvGuard(hprov);

        let key_name = wide_z(key_id);
        let mut hkey = NCRYPT_KEY_HANDLE::default();
        unsafe {
            NCryptCreatePersistedKey(
                prov.0,
                &mut hkey,
                BCRYPT_RSA_ALGORITHM,
                PCWSTR(key_name.as_ptr()),
                CERT_KEY_SPEC(0),
                NCRYPT_OVERWRITE_KEY_FLAG,
            )
            .map_err(|e| format!("TPM key creation failed: {e}"))?;
        }
        let key = KeyGuard(hkey);

        let bit_len = 2048_u32.to_le_bytes();
        let usage = NCRYPT_ALLOW_DECRYPT_FLAG.to_le_bytes();
        unsafe {
            NCryptSetProperty(
                NCRYPT_HANDLE(key.0.0),
                NCRYPT_LENGTH_PROPERTY,
                &bit_len,
                NCRYPT_FLAGS(0),
            )
            .map_err(|e| format!("TPM key length setup failed: {e}"))?;
            NCryptSetProperty(
                NCRYPT_HANDLE(key.0.0),
                NCRYPT_KEY_USAGE_PROPERTY,
                &usage,
                NCRYPT_FLAGS(0),
            )
            .map_err(|e| format!("TPM key usage setup failed: {e}"))?;
            NCryptFinalizeKey(key.0, NCRYPT_FLAGS(0)).map_err(|e| format!("TPM key finalization failed: {e}"))?;
        }

        let padding = BCRYPT_OAEP_PADDING_INFO {
            pszAlgId: BCRYPT_SHA256_ALGORITHM,
            pbLabel: std::ptr::null_mut(),
            cbLabel: 0,
        };
        let mut out_len = 0_u32;
        unsafe {
            NCryptEncrypt(
                key.0,
                Some(secret),
                Some((&padding as *const BCRYPT_OAEP_PADDING_INFO).cast()),
                None,
                &mut out_len,
                NCRYPT_PAD_OAEP_FLAG,
            )
            .map_err(|e| format!("TPM OAEP encrypt size query failed: {e}"))?;
        }
        let mut out = vec![0_u8; out_len as usize];
        let mut written = 0_u32;
        unsafe {
            NCryptEncrypt(
                key.0,
                Some(secret),
                Some((&padding as *const BCRYPT_OAEP_PADDING_INFO).cast()),
                Some(&mut out),
                &mut written,
                NCRYPT_PAD_OAEP_FLAG,
            )
            .map_err(|e| format!("TPM OAEP encryption failed: {e}"))?;
        }
        out.truncate(written as usize);
        Ok(out)
    }

    /// Decrypt `ciphertext` inside the TPM 2.0 KSP using the persisted key `key_id`.
    pub(super) fn tpm_unseal_secret(key_id: &str, ciphertext: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
        let mut hprov = NCRYPT_PROV_HANDLE::default();
        unsafe {
            NCryptOpenStorageProvider(&mut hprov, MS_PLATFORM_CRYPTO_PROVIDER, 0)
                .map_err(|e| format!("TPM 2.0 provider unavailable: {e}"))?;
        }
        let prov = ProvGuard(hprov);

        let key_name = wide_z(key_id);
        let mut hkey = NCRYPT_KEY_HANDLE::default();
        unsafe {
            NCryptOpenKey(
                prov.0,
                &mut hkey,
                PCWSTR(key_name.as_ptr()),
                CERT_KEY_SPEC(0),
                NCRYPT_FLAGS(0),
            )
            .map_err(|e| format!("TPM key `{key_id}` not found or inaccessible (use Recovery Key): {e}"))?;
        }
        let key = KeyGuard(hkey);

        let padding = BCRYPT_OAEP_PADDING_INFO {
            pszAlgId: BCRYPT_SHA256_ALGORITHM,
            pbLabel: std::ptr::null_mut(),
            cbLabel: 0,
        };
        let mut out_len = 0_u32;
        unsafe {
            NCryptDecrypt(
                key.0,
                Some(ciphertext),
                Some((&padding as *const BCRYPT_OAEP_PADDING_INFO).cast()),
                None,
                &mut out_len,
                NCRYPT_PAD_OAEP_FLAG,
            )
            .map_err(|e| format!("TPM OAEP decrypt size query failed: {e}"))?;
        }
        let mut out = Zeroizing::new(vec![0_u8; out_len as usize]);
        let mut written = 0_u32;
        unsafe {
            NCryptDecrypt(
                key.0,
                Some(ciphertext),
                Some((&padding as *const BCRYPT_OAEP_PADDING_INFO).cast()),
                Some(&mut out),
                &mut written,
                NCRYPT_PAD_OAEP_FLAG,
            )
            .map_err(|e| format!("TPM OAEP decryption failed: {e}"))?;
        }
        out.truncate(written as usize);
        if out.len() != 32 {
            return Err(format!("TPM unwrapped key had unexpected length {}", out.len()));
        }
        let mut fixed = Zeroizing::new([0_u8; 32]);
        fixed.copy_from_slice(&out);
        Ok(fixed)
    }

    pub(super) fn tpm_delete_key(key_id: &str) {
        let mut hprov = NCRYPT_PROV_HANDLE::default();
        if unsafe { NCryptOpenStorageProvider(&mut hprov, MS_PLATFORM_CRYPTO_PROVIDER, 0).is_err() } {
            return;
        }
        let prov = ProvGuard(hprov);
        let key_name = wide_z(key_id);
        let mut hkey = NCRYPT_KEY_HANDLE::default();
        if unsafe {
            NCryptOpenKey(
                prov.0,
                &mut hkey,
                PCWSTR(key_name.as_ptr()),
                CERT_KEY_SPEC(0),
                NCRYPT_FLAGS(0),
            )
            .is_ok()
        } {
            // `NCryptDeleteKey` frees the handle on success; free manually if deletion fails.
            if unsafe { NCryptDeleteKey(hkey, 0).is_err() } {
                let _ = KeyGuard(hkey);
            }
        }
    }

    fn dpapi_entropy(key_id: &str) -> Vec<u8> {
        format!("meridian-vault-biometric-dpapi-v1|{key_id}").into_bytes()
    }

    /// Fallback sealing via user-scoped Windows DPAPI (`CryptProtectData`).
    pub(super) fn dpapi_seal_secret(key_id: &str, secret: &[u8; 32]) -> Result<Vec<u8>, String> {
        let mut input = Zeroizing::new(secret.to_vec());
        let mut entropy = dpapi_entropy(key_id);
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: input.len() as u32,
            pbData: input.as_mut_ptr(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_mut_ptr(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB::default();
        unsafe {
            CryptProtectData(
                &in_blob,
                PCWSTR::null(),
                Some(&entropy_blob),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
            .map_err(|e| format!("Windows DPAPI seal failed: {e}"))?;
        }
        let bytes = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
            let copied = slice.to_vec();
            let _ = LocalFree(Some(HLOCAL(out_blob.pbData.cast())));
            copied
        };
        Ok(bytes)
    }

    /// Fallback unsealing via user-scoped Windows DPAPI (`CryptUnprotectData`).
    pub(super) fn dpapi_unseal_secret(key_id: &str, blob: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
        let mut input = blob.to_vec();
        let mut entropy = dpapi_entropy(key_id);
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: input.len() as u32,
            pbData: input.as_mut_ptr(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy.len() as u32,
            pbData: entropy.as_mut_ptr(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB::default();
        unsafe {
            CryptUnprotectData(
                &in_blob,
                None,
                Some(&entropy_blob),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
            .map_err(|e| format!("Windows DPAPI unseal failed: {e}"))?;
        }
        unsafe {
            let slice = std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize);
            let res = if slice.len() == 32 {
                let mut fixed = Zeroizing::new([0_u8; 32]);
                fixed.copy_from_slice(slice);
                Ok(fixed)
            } else {
                Err(format!("DPAPI unwrapped key had unexpected length {}", slice.len()))
            };
            slice.zeroize();
            let _ = LocalFree(Some(HLOCAL(out_blob.pbData.cast())));
            res
        }
    }

    pub(super) fn enroll_slot_sync(hwnd_raw: Option<isize>) -> Result<EnrolledBiometricSlot, String> {
        let cap = probe_capability_sync();
        if !cap.available {
            return Err(cap
                .unavailable_reason
                .unwrap_or_else(|| "Windows Hello is unavailable on this device.".into()));
        }

        request_windows_hello(
            hwnd_raw,
            "Verify your identity to enable Windows Hello unlock for Meridian.",
        )?;

        let secret = generate_slot_kek_secret()?;
        let key_id = format!("MeridianVault_{}", uuid::Uuid::new_v4().simple());

        // Prefer TPM 2.0 KSP hardware binding; automatically fall back to DPAPI
        // if TPM creation/encryption fails (e.g. VM without vTPM or disabled TPM).
        let (provider, wrapped) = match tpm_seal_secret(&key_id, &secret) {
            Ok(bytes) => {
                tracing::info!("enrolled Windows Hello vault slot backed by TPM 2.0 KSP");
                (PlatformBiometricProvider::WindowsTpmHello, bytes)
            }
            Err(tpm_err) => {
                tracing::warn!(
                    error = %tpm_err,
                    "TPM 2.0 KSP unavailable or refused key creation; falling back to Windows DPAPI + Windows Hello"
                );
                let bytes = dpapi_seal_secret(&key_id, &secret)?;
                (PlatformBiometricProvider::WindowsDpapiHello, bytes)
            }
        };

        Ok(EnrolledBiometricSlot {
            provider,
            key_id,
            wrapped_kek_b64: BASE64_STANDARD.encode(wrapped),
            unwrapped_kek_secret: secret,
        })
    }

    pub(super) fn unlock_slot_sync(
        hwnd_raw: Option<isize>,
        slot: &PlatformBiometricSlotDescriptor,
    ) -> Result<Zeroizing<[u8; 32]>, String> {
        let wrapped = BASE64_STANDARD
            .decode(&slot.wrapped_kek)
            .map_err(|e| format!("corrupt biometric slot payload: {e}"))?;

        request_windows_hello(hwnd_raw, "Verify your identity to unlock Meridian.")?;

        match slot.provider {
            PlatformBiometricProvider::WindowsTpmHello => tpm_unseal_secret(&slot.key_id, &wrapped),
            PlatformBiometricProvider::WindowsDpapiHello => dpapi_unseal_secret(&slot.key_id, &wrapped),
            other => Err(format!(
                "enrolled biometric slot provider `{}` is not supported on Windows; use Recovery Key or passphrase.",
                other.as_str()
            )),
        }
    }

    pub(super) fn delete_slot_key_sync(slot: &PlatformBiometricSlotDescriptor) {
        if slot.provider == PlatformBiometricProvider::WindowsTpmHello {
            tpm_delete_key(&slot.key_id);
        }
    }
}

#[cfg(target_os = "android")]
mod android_impl {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::sync::{Mutex, OnceLock};

    use jni::JNIEnv;
    use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
    use tokio::sync::oneshot;

    const BRIDGE_CLASS: &str = "cn.yuxiaoqiu.meridian.BiometricVaultBridge";
    static BRIDGE_REF: OnceLock<GlobalRef> = OnceLock::new();
    static REQ_ID: AtomicI32 = AtomicI32::new(1);
    static WAITERS: OnceLock<Mutex<HashMap<i32, oneshot::Sender<Result<String, String>>>>> = OnceLock::new();

    fn waiters() -> &'static Mutex<HashMap<i32, oneshot::Sender<Result<String, String>>>> {
        WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub(crate) fn complete_biometric_result(req_id: i32, payload: Option<String>, error: Option<String>) {
        if let Some(tx) = waiters().lock().unwrap().remove(&req_id) {
            let outcome = match (payload, error) {
                (Some(data), _) => Ok(data),
                (None, Some(err)) => Err(err),
                (None, None) => Err("Biometric authentication was canceled.".into()),
            };
            let _ = tx.send(outcome);
        }
    }

    fn with_env<T>(f: impl FnOnce(&mut JNIEnv, &JObject) -> Result<T, String>) -> Result<T, String> {
        let jvm = meridian_core::android_bridge::jvm().ok_or("Android JVM not initialized")?;
        let ctx = meridian_core::android_bridge::app_context().ok_or("Android context not initialized")?;
        let mut env = jvm
            .attach_current_thread()
            .map_err(|e| format!("JNI attach failed: {e}"))?;
        f(&mut env, ctx.as_obj())
    }

    fn bridge_class<'a>(env: &mut JNIEnv<'a>, context: &JObject<'a>) -> Result<JClass<'a>, String> {
        if let Some(global) = BRIDGE_REF.get() {
            let local = env
                .new_local_ref(global.as_obj())
                .map_err(|e| format!("failed to localize BiometricVaultBridge class: {e}"))?;
            return Ok(JClass::from(local));
        }
        let loader = env
            .call_method(context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
            .and_then(|v| v.l())
            .map_err(|e| format!("getClassLoader failed: {e}"))?;
        let name = env
            .new_string(BRIDGE_CLASS)
            .map_err(|e| format!("new_string failed: {e}"))?;
        let cls_obj = env
            .call_method(
                &loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&name)],
            )
            .and_then(|v| v.l())
            .map_err(|e| format!("loadClass({BRIDGE_CLASS}) failed: {e}"))?;
        let global = env
            .new_global_ref(&cls_obj)
            .map_err(|e| format!("new_global_ref failed: {e}"))?;
        let _ = BRIDGE_REF.set(global);
        Ok(JClass::from(cls_obj))
    }

    pub(super) fn probe_capability_sync() -> BiometricCapability {
        let status = with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let res = env
                .call_static_method(
                    &cls,
                    "probeAvailability",
                    "(Landroid/content/Context;)Ljava/lang/String;",
                    &[JValue::Object(context)],
                )
                .and_then(|v| v.l())
                .map_err(|e| format!("probeAvailability JNI call failed: {e}"))?;
            let jstr = JString::from(res);
            let text: String = env
                .get_string(&jstr)
                .map_err(|e| format!("get_string failed: {e}"))?
                .into();
            Ok(text)
        });
        match status {
            Ok(text) if text == "available" => BiometricCapability {
                available: true,
                provider: Some(PlatformBiometricProvider::AndroidBiometricKeystore),
                protection_tier: BiometricProtectionTier::HardwareKeystore,
                tpm_present: false,
                unavailable_reason: None,
            },
            Ok(reason) => BiometricCapability {
                available: false,
                provider: None,
                protection_tier: BiometricProtectionTier::Unavailable,
                tpm_present: false,
                unavailable_reason: Some(reason),
            },
            Err(err) => BiometricCapability {
                available: false,
                provider: None,
                protection_tier: BiometricProtectionTier::Unavailable,
                tpm_present: false,
                unavailable_reason: Some(err),
            },
        }
    }

    pub(super) async fn enroll_slot() -> Result<EnrolledBiometricSlot, String> {
        let secret = generate_slot_kek_secret()?;
        let secret_b64 = Zeroizing::new(BASE64_STANDARD.encode(&secret[..]));
        let key_id = format!("meridian_vault_bio_{}", uuid::Uuid::new_v4().simple());

        let req_id = REQ_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        waiters().lock().unwrap().insert(req_id, tx);

        let key_id_clone = key_id.clone();
        let launch = tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let j_alias = env.new_string(&key_id_clone).map_err(|e| e.to_string())?;
                let j_secret = env.new_string(secret_b64.as_str()).map_err(|e| e.to_string())?;
                let j_title = env.new_string("Enable Biometric Unlock").map_err(|e| e.to_string())?;
                let j_subtitle = env
                    .new_string("Protect your Meridian vault with Android hardware Keystore")
                    .map_err(|e| e.to_string())?;
                env.call_static_method(
                    &cls,
                    "enroll",
                    "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Int(req_id),
                        JValue::Object(&j_alias),
                        JValue::Object(&j_secret),
                        JValue::Object(&j_title),
                        JValue::Object(&j_subtitle),
                    ],
                )
                .map_err(|e| format!("BiometricVaultBridge.enroll failed: {e}"))?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("Android biometric enroll worker failed: {e}"))?;

        if let Err(err) = launch {
            waiters().lock().unwrap().remove(&req_id);
            return Err(err);
        }

        let wrapped_b64 = rx
            .await
            .map_err(|_| "Android biometric prompt channel closed".to_string())??;

        Ok(EnrolledBiometricSlot {
            provider: PlatformBiometricProvider::AndroidBiometricKeystore,
            key_id,
            wrapped_kek_b64: wrapped_b64,
            unwrapped_kek_secret: secret,
        })
    }

    pub(super) async fn unlock_slot(slot: &PlatformBiometricSlotDescriptor) -> Result<Zeroizing<[u8; 32]>, String> {
        if slot.provider != PlatformBiometricProvider::AndroidBiometricKeystore {
            return Err(format!(
                "enrolled biometric slot provider `{}` is not supported on Android; use Recovery Key or passphrase.",
                slot.provider.as_str()
            ));
        }

        let req_id = REQ_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        waiters().lock().unwrap().insert(req_id, tx);

        let alias = slot.key_id.clone();
        let wrapped = slot.wrapped_kek.clone();
        let launch = tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let j_alias = env.new_string(&alias).map_err(|e| e.to_string())?;
                let j_wrapped = env.new_string(&wrapped).map_err(|e| e.to_string())?;
                let j_title = env.new_string("Unlock Meridian").map_err(|e| e.to_string())?;
                let j_subtitle = env
                    .new_string("Authenticate to unlock your encrypted vault")
                    .map_err(|e| e.to_string())?;
                env.call_static_method(
                    &cls,
                    "unlock",
                    "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Int(req_id),
                        JValue::Object(&j_alias),
                        JValue::Object(&j_wrapped),
                        JValue::Object(&j_title),
                        JValue::Object(&j_subtitle),
                    ],
                )
                .map_err(|e| format!("BiometricVaultBridge.unlock failed: {e}"))?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("Android biometric unlock worker failed: {e}"))?;

        if let Err(err) = launch {
            waiters().lock().unwrap().remove(&req_id);
            return Err(err);
        }

        let unwrapped_b64 = Zeroizing::new(
            rx.await
                .map_err(|_| "Android biometric prompt channel closed".to_string())??,
        );
        let raw = Zeroizing::new(
            BASE64_STANDARD
                .decode(unwrapped_b64.as_str())
                .map_err(|e| format!("invalid base64 from Android biometric bridge: {e}"))?,
        );
        if raw.len() != 32 {
            return Err(format!(
                "Android biometric unwrapped key had unexpected length {}",
                raw.len()
            ));
        }
        let mut fixed = Zeroizing::new([0_u8; 32]);
        fixed.copy_from_slice(&raw);
        Ok(fixed)
    }

    pub(super) fn delete_slot_key_sync(slot: &PlatformBiometricSlotDescriptor) {
        if slot.provider != PlatformBiometricProvider::AndroidBiometricKeystore {
            return;
        }
        let _ = with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let j_alias = env.new_string(&slot.key_id).map_err(|e| e.to_string())?;
            env.call_static_method(&cls, "deleteKey", "(Ljava/lang/String;)V", &[JValue::Object(&j_alias)])
                .map_err(|e| e.to_string())?;
            Ok(())
        });
    }
}

#[cfg(target_os = "android")]
pub(crate) fn complete_android_biometric(req_id: i32, payload: Option<String>, error: Option<String>) {
    android_impl::complete_biometric_result(req_id, payload, error);
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::windows_impl::*;
    use zeroize::Zeroizing;

    #[test]
    fn dpapi_seal_and_unseal_round_trip_and_entropy_isolation() {
        let secret = Zeroizing::new([0xA7_u8; 32]);
        let sealed = dpapi_seal_secret("MeridianVault_unit_dpapi", &secret).unwrap();
        assert!(!sealed.is_empty());

        let unsealed = dpapi_unseal_secret("MeridianVault_unit_dpapi", &sealed).unwrap();
        assert_eq!(*unsealed, *secret);

        // Wrong key_id (entropy mismatch) must fail authentication.
        assert!(dpapi_unseal_secret("MeridianVault_other_id", &sealed).is_err());
    }

    #[test]
    fn tpm_seal_and_unseal_round_trip_when_present() {
        if !probe_tpm_ksp() {
            return;
        }
        let key_id = format!("MeridianVaultTest_{}", uuid::Uuid::new_v4().simple());
        let secret = Zeroizing::new([0x4C_u8; 32]);
        let seal_res = tpm_seal_secret(&key_id, &secret);
        let Ok(sealed) = seal_res else {
            // Some Windows environments report the Platform Crypto Provider DLL
            // while running without an initialized/accessible TPM (e.g., VMs).
            return;
        };
        let unsealed = tpm_unseal_secret(&key_id, &sealed);
        tpm_delete_key(&key_id);
        let unsealed = unsealed.unwrap();
        assert_eq!(*unsealed, *secret);
    }
}
