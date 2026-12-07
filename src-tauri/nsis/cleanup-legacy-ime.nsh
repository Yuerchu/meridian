; Legacy input-method cleanup for upgrades from Meridian builds that bundled
; FastIME / Meridian IME (`$INSTDIR\ime\`).
;
; Included via `bundle.windows.nsis.installerHooks` in `tauri.windows.conf.json`
; using Tauri's stock NSIS template. Because Tauri places `!include` at the top
; of the script (before template defines and includes), this file only declares
; macros, which expand inside the install/uninstall sections once all template
; symbols (`${UNINSTKEY}`, `${StrCase}`, `${StrLoc}`, `nsis_tauri_utils`, ...)
; are in scope.

!define LEGACY_IME_CLSID "{E3D669E0-5381-4735-B334-F5620824047C}"

!macro LegacyImeKillHost
  nsis_tauri_utils::KillProcess "fastime-host.exe"
  Pop $R0
  nsis_tauri_utils::KillProcess "meridian-ime-host.exe"
  Pop $R0
!macroend

; Unregister any legacy bundled TSF DLLs in `$INSTDIR\ime` — but only when the
; COM CLSID in HKLM still points inside `$INSTDIR\ime\`, so an independently
; installed standalone FastIME is never unregistered.
!macro LegacyImeCleanup
  !insertmacro LegacyImeKillHost

  ${If} ${FileExists} "$INSTDIR\ime\*.*"
  ${OrIf} ${FileExists} "$SMSTARTUP\Meridian IME.lnk"
    ${StrCase} $R5 "$INSTDIR\ime\" "L"

    ; Check 64-bit CLSID registration before unregistering x64 DLLs.
    SetRegView 64
    ReadRegStr $R4 HKLM "SOFTWARE\Classes\CLSID\${LEGACY_IME_CLSID}\InprocServer32" ""
    SetRegView lastused
    ${StrCase} $R4 $R4 "L"
    ${StrLoc} $R6 $R4 $R5 ">"
    ${If} $R6 != ""
      FindFirst $R0 $R1 "$INSTDIR\ime\fastime_tsf*.dll"
      ${DoWhile} $R1 != ""
        StrCpy $R2 $R1 13
        ${If} $R2 != "fastime_tsf32"
          DetailPrint "Unregistering legacy input method (x64): $R1"
          ExecWait '"$WINDIR\Sysnative\regsvr32.exe" /u /s "$INSTDIR\ime\$R1"' $R3
        ${EndIf}
        FindNext $R0 $R1
      ${Loop}
      FindClose $R0

      FindFirst $R0 $R1 "$INSTDIR\ime\meridian_ime_tsf*.dll"
      ${DoWhile} $R1 != ""
        StrCpy $R2 $R1 18
        ${If} $R2 != "meridian_ime_tsf32"
          DetailPrint "Unregistering legacy input method (x64): $R1"
          ExecWait '"$WINDIR\Sysnative\regsvr32.exe" /u /s "$INSTDIR\ime\$R1"' $R3
        ${EndIf}
        FindNext $R0 $R1
      ${Loop}
      FindClose $R0
    ${EndIf}

    ; Check 32-bit (WOW6432Node) CLSID registration before unregistering x86 DLLs.
    SetRegView 32
    ReadRegStr $R4 HKLM "SOFTWARE\Classes\CLSID\${LEGACY_IME_CLSID}\InprocServer32" ""
    SetRegView lastused
    ${StrCase} $R4 $R4 "L"
    ${StrLoc} $R6 $R4 $R5 ">"
    ${If} $R6 != ""
      FindFirst $R0 $R1 "$INSTDIR\ime\fastime_tsf32*.dll"
      ${DoWhile} $R1 != ""
        DetailPrint "Unregistering legacy input method (x86): $R1"
        ExecWait '"$WINDIR\SysWOW64\regsvr32.exe" /u /s "$INSTDIR\ime\$R1"' $R3
        FindNext $R0 $R1
      ${Loop}
      FindClose $R0

      FindFirst $R0 $R1 "$INSTDIR\ime\meridian_ime_tsf32*.dll"
      ${DoWhile} $R1 != ""
        DetailPrint "Unregistering legacy input method (x86): $R1"
        ExecWait '"$WINDIR\SysWOW64\regsvr32.exe" /u /s "$INSTDIR\ime\$R1"' $R3
        FindNext $R0 $R1
      ${Loop}
      FindClose $R0
    ${EndIf}

    Delete /REBOOTOK "$INSTDIR\ime\*.*"
    RMDir /REBOOTOK "$INSTDIR\ime"

    SetShellVarContext all
    Delete "$SMSTARTUP\Meridian IME.lnk"
    DeleteRegValue SHCTX "${UNINSTKEY}" "IMEInstalled"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro LegacyImeCleanup

  ; Remove any pre-perMachine per-user install under HKCU so Add/Remove Programs
  ; does not keep two entries after upgrading.
  ClearErrors
  ReadRegStr $R0 HKCU "${UNINSTKEY}" "UninstallString"
  ReadRegStr $R1 HKCU "${MANUPRODUCTKEY}" ""
  ${If} $R0 != ""
  ${AndIf} $R1 != ""
    DetailPrint "Removing the per-user ${PRODUCTNAME} install in $R1"
    ExecWait '$R0 /P _?=$R1'
    Delete "$R1\uninstall.exe"
    RMDir "$R1"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro LegacyImeCleanup
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    Delete /REBOOTOK "$INSTDIR\ime\*.*"
    RMDir /REBOOTOK "$INSTDIR\ime"
    RMDir /REBOOTOK "$INSTDIR"
  ${EndIf}
!macroend
