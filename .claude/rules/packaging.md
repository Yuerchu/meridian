---
paths:
  - "src-tauri/tauri*.conf.json"
  - "src-tauri/build.rs"
  - "src-tauri/nsis/**"
  - ".github/workflows/**"
  - "src-tauri/gen/android/app/build.gradle.kts"
  - "src-tauri/gen/android/build.gradle.kts"
---

# Packaging

Moved verbatim out of `CLAUDE.md` on 2026-09-30, when it outgrew the context
budget; Claude Code loads it when a file matching `paths` is read. "Above",
"below" and "see X" may name a section that is now in `CLAUDE.md` or in
another file here — the index in `CLAUDE.md` says which.

## Packaging

**Only Windows and the AppImage ship sherpa-onnx.** `sherpa-onnx-sys` links its
library dynamically and emits an rpath of `$ORIGIN` (Linux) or `@loader_path`
(macOS), which resolves against whatever sits beside the binary — true in the
target directory, false in an installed package. Windows is covered because
`build.rs` stages the DLLs and `tauri.windows.conf.json` declares them as
resources; the AppImage is covered because linuxdeploy copies dependencies into
the image, given `LD_LIBRARY_PATH` in the release workflow.

Nothing does this for the deb, the rpm or the macOS bundle. A build of those
*succeeds* and produces something that cannot start: the loader fails on
`libsherpa-onnx-c-api` before any code runs, so it reads as the app not
opening rather than as a missing feature. Verified against the v0.2.0 macOS
bundle — the binary asks for two dylibs and the `.app` contains none.

So `tauri.linux.conf.json` limits Linux to the AppImage, and macOS is not
built. Lifting either means staging the libraries for that platform *and*
giving the binary an rpath that reaches wherever the bundler puts them —
Tauri's resources land in `/usr/lib/<product>` for a deb and
`Contents/Resources` for a `.app`, neither of which is beside the executable.

**Android gets its sherpa-onnx libraries from the crate, like every other
target.** Up to 1.13.5 `sherpa-onnx-sys` had no Android entry in its download
table, so `scripts/fetch-sherpa-android.sh` fetched them, `SHERPA_ONNX_LIB_DIR`
pointed the build at them and a second gradle `jniLibs` source directory
packaged them. 1.13.8 downloads the Android archive itself and copies the
libraries into `gen/android/app/src/main/jniLibs/<abi>/` beside Tauri's
`libmeridian_lib.so`, stamping `.sherpa-onnx-version` there (ignored, like the
`.so` files). The old arrangement was removed rather than kept beside it: the
crate's copy has no switch, and with the second source directory still in
place the same library would reach gradle twice and AGP refuses duplicates.

Two things about the crate are worth knowing. **Leave `SHERPA_ONNX_LIB_DIR`
unset.** It is still honoured for every target without checking which, and
cargo caches the resolved path in
`target/<profile>/build/sherpa-onnx-sys-*/output` past the variable being
cleared — a desktop build in a shell still holding an Android path fails at
`link.exe` with `LNK1181` naming neither. **And delete
`src-tauri/target/sherpa-onnx-prebuilt/jniLibs` before building after a
sherpa-onnx upgrade.** The Android archive has no top-level directory, so it
unpacks to that unversioned path, and the next version's build script finds it
before it looks for its own archive — then stamps the old libraries with the
new version. CI is not exposed: rust-cache keys on `Cargo.lock`, so an upgrade
is a cold cache there.

### Windows installer formats

The release workflow builds the NSIS `.exe` only by default. The WiX `.msi`
is opt-in through the `msi` workflow_dispatch input (`--bundles nsis,msi`), for
Windows Installer consumers (msiexec /qn, Intune, GPO). An MSI artifact never
runs `cleanup-legacy-ime.nsh` — MSI cannot run NSIS installer hooks — so a
machine upgraded through the MSI alone keeps any legacy TSF registrations.

### Legacy input-method upgrade cleanup

Meridian no longer bundles an input method (FastIME is now distributed as a
standalone project). To avoid leaving old TSF registrations behind on machines
that previously installed a Meridian release with the bundled IME,
`tauri.windows.conf.json` keeps `bundle.windows.nsis.installMode = "perMachine"`
with Tauri's stock NSIS template and attaches
`src-tauri/nsis/cleanup-legacy-ime.nsh` via `installerHooks`. On install or
uninstall, the hook stops any legacy `fastime-host.exe` /
`meridian-ime-host.exe`, checks HKLM `InprocServer32` so it only unregisters
TSF DLLs whose COM registration still points inside `$INSTDIR\ime\` (leaving an
independently installed standalone FastIME untouched), deletes `$INSTDIR\ime\`
and `$SMSTARTUP\Meridian IME.lnk`, and removes pre-perMachine per-user installs.

### Android build toolchain ceiling

Kotlin stays on 2.2.21 in `src-tauri/gen/android/build.gradle.kts` because
Tauri's own Android projects (built from the cargo registry, so not ours to
edit) still write `kotlinOptions { jvmTarget }`, which 2.3 made an error —
Tauri's dev branch has moved to `compilerOptions`, so this lifts with the next
release.
