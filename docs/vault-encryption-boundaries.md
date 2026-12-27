# Vault Encryption Boundaries & #170 Evaluation

> Related issues: [#57 (Database encryption at rest + biometric unlock)](https://github.com/Yuerchu/meridian/issues/57), [#170 (Privacy-first verifiable commitment)](https://github.com/Yuerchu/meridian/issues/170)

## What Is Encrypted at Rest Today

| Data Store | Mechanism | Key Hierarchy |
|---|---|---|
| `{data_dir}/meridian.db` | SQLCipher 4 (`AES-256-CBC` + `HMAC-SHA512`, raw 256-bit key) | `HKDF-SHA256(Master DEK, "meridian-sqlcipher-db-key-v1")` |
| `{data_dir}/secrets/local.vault` | v2 multi-slot `AES-256-GCM` with per-write `payload_salt` | `HKDF-SHA256(Master DEK, "meridian-vault-v2\|payload\|aes-256-gcm")` |
| Master DEK Recovery | Deterministic `MRK1-...` Crockford Base32 + SHA-256 checksum | Can decrypt `meridian.db` out-of-band via `meridian --vault`, `meridian-recover`, or standard `sqlcipher` CLI even if `local.vault` is lost |

### Supported Unlock Slots (`local.vault` v2)

| Slot Kind | Platform | Hardware Binding | Protection Tier |
|---|---|---|---|
| `windows_tpm_hello` | Windows (TPM 2.0 present) | `MS_PLATFORM_CRYPTO_PROVIDER` RSA-2048 OAEP-SHA256 + `UserConsentVerifier` | `hardware_tpm` |
| `windows_dpapi_hello` | Windows (no usable TPM) | User-scoped DPAPI (`CryptProtectData`) + `UserConsentVerifier` (explicitly disclosed in UI) | `os_dpapi_fallback` |
| `android_biometric_keystore` | Android (API 28+) | AndroidKeyStore StrongBox / TEE AES-256-GCM + `BiometricPrompt.CryptoObject` | `hardware_keystore` |
| `passphrase_scrypt` | All platforms (`meridiand`, Linux, optional fallback on Windows/Android) | scrypt (`log_n=15, r=8, p=1`, 32 MiB) | User-held secret |
| `keyring_hkdf_sha256` | Default cold-start at-rest encryption | OS Credential Manager / Keystore / Secret Service | Silent at-rest |

## Honest Non-DB Directory Evaluation (#170 Follow-Up)

The following directories under `{data_dir}` are **not yet encrypted at rest** in Phases 1–4 and are intentionally documented here rather than implied to be encrypted:

1. `{data_dir}/files/` — Uploaded user attachments and image blobs (content-addressed).
   - **Follow-up plan**: Derive a dedicated domain key `HKDF-SHA256(Master DEK, "meridian-files-blob-v1")` and wrap blobs in chunked AEAD envelopes (`AES-256-GCM`) behind `asset://` streaming decryption.
2. `{data_dir}/file-journal/` — Workspace file-diff snapshots captured for undo/blame.
   - **Follow-up plan**: Encrypt journal snapshot files under `HKDF-SHA256(Master DEK, "meridian-file-journal-v1")` while keeping metadata in encrypted `meridian.db`.
3. `{data_dir}/background/` — Captured stdout/stderr logs of background shell commands.
   - **Follow-up plan**: Either apply bounded retention + purge on lock, or encrypt rotated chunks under `HKDF-SHA256(Master DEK, "meridian-bg-output-v1")`.
4. `{data_dir}/media_generations/` — Generated image/audio outputs.
   - **Follow-up plan**: Same blob AEAD helper as `files/`.
5. `{data_dir}/logs/meridian.log` — Diagnostic logs (already scrubbed by `secrets::sanitizer` and never log keys, passphrases, or DB row contents).
   - **Recommendation**: Keep plaintext (with strict secret redaction) so crash diagnostics remain readable even before vault unlock.
