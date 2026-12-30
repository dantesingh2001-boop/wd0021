; WD0021 Windows installer (per-user, no admin needed).
; Installs WD0021.exe, ffmpeg.exe and the default sounds to
; %LOCALAPPDATA%\Programs\WD0021 and adds Desktop + Start Menu shortcuts.
; Build with tools/build-installer-win.mjs (portable NSIS, no admin).
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!ifndef APPNAME
  !define APPNAME "WD0021"
!endif
!ifndef APPVER
  !define APPVER "1.0.0"
!endif
!ifndef PAYLOAD
  !define PAYLOAD "..\..\build\win-installer\payload"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\..\dist\installers\WD0021-Setup-${APPVER}.exe"
!endif
!ifndef ICON
  !define ICON "..\..\desktop\app.ico"
!endif

!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WD0021"
!define EXE "WD0021.exe"

Name "${APPNAME} ${APPVER}"
Caption "${APPNAME} Setup"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\WD0021"
InstallDirRegKey HKCU "${UNINSTKEY}" "InstallLocation"
ShowInstDetails show
ShowUnInstDetails show
Icon "${ICON}"
UninstallIcon "${ICON}"

VIProductVersion "1.0.0.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} Setup"
VIAddVersionKey "FileVersion" "${APPVER}"
VIAddVersionKey "ProductVersion" "${APPVER}"
VIAddVersionKey "CompanyName" "WD0021"
VIAddVersionKey "LegalCopyright" "WD0021"

!include "MUI2.nsh"
!define MUI_ABORTWARNING
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APPNAME} now"
!define MUI_FINISHPAGE_LINK "WD0021 on GitHub"
!define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/dantesingh2001-boop/wd0021"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Close a running copy before replacing files. The window host stops its own
; server on close; killing the helper too covers a leftover server process.
Function KillRunning
  nsExec::ExecToLog 'taskkill /F /IM "${EXE}"'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM "wd0021-server.exe"'
  Pop $0
  Sleep 500
FunctionEnd

Function .onInit
  Call KillRunning
FunctionEnd

Section "WD0021" SecMain
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File "${PAYLOAD}\${EXE}"
  File "${PAYLOAD}\ffmpeg.exe"

  ; Default sounds: never overwrite files the user added or edited.
  SetOutPath "$INSTDIR\sounds"
  SetOverwrite off
  File "${PAYLOAD}\sounds\*"
  SetOverwrite on

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  CreateShortCut "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0

  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${APPVER}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "WD0021"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" 200000
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  nsExec::ExecToLog 'taskkill /F /IM "${EXE}"'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM "wd0021-server.exe"'
  Pop $0
  Sleep 500

  Delete "$DESKTOP\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\${APPNAME}"

  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\ffmpeg.exe"
  Delete "$INSTDIR\Uninstall.exe"
  ; Default sounds from this installer (files the user added stay).
  Delete "$INSTDIR\sounds\airhorn.wav"
  Delete "$INSTDIR\sounds\bass.wav"
  Delete "$INSTDIR\sounds\boom.wav"
  Delete "$INSTDIR\sounds\ding.wav"
  Delete "$INSTDIR\sounds\error.wav"
  Delete "$INSTDIR\sounds\pluck.wav"
  Delete "$INSTDIR\sounds\riser.wav"
  Delete "$INSTDIR\sounds\whoosh.wav"
  RMDir "$INSTDIR\sounds"

  ; Keep accounts/settings unless the user says they are not needed.
  ; A silent uninstall always keeps the data folder.
  IfFileExists "$INSTDIR\data\*.*" 0 done_data
    IfSilent keep_data
    MessageBox MB_YESNO|MB_ICONQUESTION "Also delete saved accounts, settings and sounds in $INSTDIR?" IDNO keep_data
    RMDir /r "$INSTDIR\data"
    RMDir /r "$INSTDIR\sounds"
    Goto done_data
  keep_data:
    DetailPrint "Kept data folder."
  done_data:

  DeleteRegKey HKCU "${UNINSTKEY}"
  RMDir "$INSTDIR"
SectionEnd
