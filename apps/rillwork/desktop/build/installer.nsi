; Installer for Rillwork: for the person who runs it only, without administrator rights.
; win.sh passes VERSION, STAGE, ICONS, OUT, EXTS, UNEXTS and FILES (the generated list of files for the uninstaller).
Unicode true
!ifdef FAST ; for trying things out: a larger file in a tenth of the time
  SetCompressor zlib
!else
  SetCompressor /SOLID lzma
  SetCompressorDictSize 32
!endif
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh

Name "Rillwork"
OutFile "${OUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Rillwork"
InstallDirRegKey HKCU "Software\Rillwork" "InstallDir"
BrandingText "Rillwork ${VERSION}"
ManifestDPIAware true
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Rillwork"
VIAddVersionKey FileDescription "Rillwork Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey CompanyName "Rillwork"
VIAddVersionKey LegalCopyright " "

!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Rillwork"
!define CLS "Software\Classes"
!define MUI_ICON "${ICONS}/millrace.ico"
!define MUI_UNICON "${ICONS}/millrace.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ICONS}/setup.bmp"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_SMALLDESC
!define MUI_WELCOMEPAGE_TITLE "Install Rillwork ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Rillwork simulates the flow of air, water and other fluids on this computer.$\r$\n$\r$\nIt is installed for you only and needs no administrator rights. It works without the internet.$\r$\n$\r$\nPress Next to go on."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Rillwork.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Rillwork"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; wait until the program is closed: a file in use cannot be replaced
!macro CLOSED un
Function ${un}Closed
  again:
  IfFileExists "$INSTDIR\Rillwork.exe" 0 done
  ClearErrors
  FileOpen $0 "$INSTDIR\Rillwork.exe" a
  IfErrors 0 free
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Rillwork is running. Save your work, close it, then choose Retry." /SD IDCANCEL IDRETRY again
  SetErrorLevel 2
  Quit
  free:
  FileClose $0
  done:
FunctionEnd
!macroend
!insertmacro CLOSED ""
!insertmacro CLOSED "un."

; Rillwork among the programs that can open a mesh or CAD file, without taking the file type over
!macro OPENS ext
  WriteRegStr HKCU "${CLS}\.${ext}\OpenWithProgids" "Rillwork.Import" ""
  WriteRegStr HKCU "${CLS}\Applications\Rillwork.exe\SupportedTypes" ".${ext}" ""
  WriteRegStr HKCU "Software\Rillwork\Capabilities\FileAssociations" ".${ext}" "Rillwork.Import"
!macroend
!macro CLOSES ext
  DeleteRegValue HKCU "${CLS}\.${ext}\OpenWithProgids" "Rillwork.Import"
  DeleteRegKey /ifempty HKCU "${CLS}\.${ext}\OpenWithProgids"
  DeleteRegKey /ifempty HKCU "${CLS}\.${ext}"
!macroend
!define REFRESH "System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'"

Section "Rillwork" SecMain
  SectionIn RO
  Call Closed
  ; an earlier version takes its own files away first, so nothing old stays behind
  ${If} ${FileExists} "$INSTDIR\Uninstall.exe"
    ExecWait '"$INSTDIR\Uninstall.exe" /S /UPDATE _?=$INSTDIR'
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${STAGE}/*.*"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Not all files could be written to $INSTDIR. Check that there is about 400 MB of free space, then try again." /SD IDOK
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Rillwork" "InstallDir" "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\Rillwork.lnk" "$INSTDIR\Rillwork.exe" "" "$INSTDIR\Rillwork.exe" 0 SW_SHOWNORMAL "" "Flow simulation"

  WriteRegStr HKCU "${UNKEY}" "DisplayName" "Rillwork"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "Rillwork"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\Rillwork.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" "$0"

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\Rillwork.exe" "" "$INSTDIR\Rillwork.exe"
  WriteRegStr HKCU "Software\Rillwork\Capabilities" "ApplicationName" "Rillwork"
  WriteRegStr HKCU "Software\Rillwork\Capabilities" "ApplicationDescription" "Flow simulation"
  WriteRegStr HKCU "Software\Rillwork\Capabilities\FileAssociations" ".rillwork" "Rillwork.Case"
  WriteRegStr HKCU "Software\RegisteredApplications" "Rillwork" "Software\Rillwork\Capabilities"

  ; case files belong to Rillwork
  WriteRegStr HKCU "${CLS}\.rillwork" "" "Rillwork.Case"
  WriteRegStr HKCU "${CLS}\.rillwork\OpenWithProgids" "Rillwork.Case" ""
  WriteRegStr HKCU "${CLS}\Rillwork.Case" "" "Rillwork case"
  WriteRegStr HKCU "${CLS}\Rillwork.Case\DefaultIcon" "" "$INSTDIR\resources\case.ico"
  WriteRegStr HKCU "${CLS}\Rillwork.Case\shell\open\command" "" '"$INSTDIR\Rillwork.exe" "%1"'
  WriteRegStr HKCU "${CLS}\Rillwork.Import" "" "Mesh or CAD file"
  WriteRegStr HKCU "${CLS}\Rillwork.Import\DefaultIcon" "" "$INSTDIR\resources\case.ico"
  WriteRegStr HKCU "${CLS}\Rillwork.Import\shell\open" "FriendlyAppName" "Rillwork"
  WriteRegStr HKCU "${CLS}\Rillwork.Import\shell\open\command" "" '"$INSTDIR\Rillwork.exe" "%1"'
  WriteRegStr HKCU "${CLS}\Applications\Rillwork.exe" "FriendlyAppName" "Rillwork"
  WriteRegStr HKCU "${CLS}\Applications\Rillwork.exe\shell\open\command" "" '"$INSTDIR\Rillwork.exe" "%1"'
  !include "${EXTS}"
  ${REFRESH}
SectionEnd

Section "Desktop shortcut" SecDesk
  CreateShortCut "$DESKTOP\Rillwork.lnk" "$INSTDIR\Rillwork.exe" "" "$INSTDIR\Rillwork.exe" 0 SW_SHOWNORMAL "" "Flow simulation"
SectionEnd

LangString DescMain ${LANG_ENGLISH} "The program, its Start menu entry, and .rillwork case files opening with a double-click."
LangString DescDesk ${LANG_ENGLISH} "An icon on the desktop as well."
!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} $(DescMain)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesk} $(DescDesk)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function .onInit
  ; x64 Windows, or Windows on Arm, which runs x64 programs itself
  System::Call 'kernel32::GetCurrentProcess() p .r0'
  System::Call 'kernel32::IsWow64Process2(p r0, *i 0 r1, *i 0 r2) i .r3'
  ${If} $3 != 0
  ${AndIf} $3 != "error"
  ${AndIf} $2 <> 0x8664
  ${AndIf} $2 <> 0xAA64
    MessageBox MB_OK|MB_ICONSTOP "Rillwork needs a 64-bit version of Windows." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
  Call un.Closed
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  StrCpy $R2 "update"
  ${If} ${Errors}
    StrCpy $R2 "remove"
  ${EndIf}
  ; only what the installer put there, so other files in the same folder are safe
  !include "${FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  ${If} $R2 == "remove"
    Delete "$SMPROGRAMS\Rillwork.lnk"
    Delete "$DESKTOP\Rillwork.lnk"
    DeleteRegKey HKCU "${UNKEY}"
    DeleteRegKey HKCU "Software\Rillwork"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Rillwork"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\Rillwork.exe"
    DeleteRegKey HKCU "${CLS}\Rillwork.Case"
    DeleteRegKey HKCU "${CLS}\Rillwork.Import"
    DeleteRegKey HKCU "${CLS}\Applications\Rillwork.exe"
    DeleteRegKey HKCU "${CLS}\.rillwork"
    !include "${UNEXTS}"
    ${REFRESH}
    ; settings and autosaved work stay unless the person says otherwise
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete Rillwork's settings and autosaved work from this computer?$\r$\nCase files you saved yourself are not touched." /SD IDNO IDNO keep
      RMDir /r "$APPDATA\Rillwork"
    keep:
  ${EndIf}
SectionEnd
