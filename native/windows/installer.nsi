Unicode true
!include "LogicLib.nsh"
!include "x64.nsh"
!define PRODUCT "Ownvero ${VERSION}"
!define ROOT "$LOCALAPPDATA\Programs\Ownvero\${VERSION}"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT}"
Name "${PRODUCT}"
OutFile "../../artifacts/Ownvero-${VERSION}-windows-x64-setup.exe"
Icon "Ownvero.ico"
UninstallIcon "Ownvero.ico"
RequestExecutionLevel user
SetCompressor zlib
SetDateSave off
SetDatablockOptimize on
AllowSkipFiles off
AutoCloseWindow true
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
    SetRegView 64
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
    ${IfNot} ${IsNativeAMD64}
    ${OrIf} $0 < 22000
        MessageBox MB_OK|MB_ICONSTOP "This installer requires Windows 11 on an x64 PC."
        Abort
    ${EndIf}
    ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
    ${If} $0 != 1
        SetRegView 32
        ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
        SetRegView 64
    ${EndIf}
    ${If} $0 != 1
        MessageBox MB_OK|MB_ICONSTOP "Install Microsoft's Visual C++ v14 x64 Redistributable before installing Ownvero."
        Abort
    ${EndIf}
    ${IfNot} ${FileExists} "$WINDIR\Sysnative\MFPlat.dll"
        MessageBox MB_OK|MB_ICONSTOP "Install the Windows Media Feature Pack before installing Ownvero."
        Abort
    ${EndIf}
FunctionEnd

Section
    SetShellVarContext current
    SetRegView 64
    SetOutPath "${ROOT}"
    File "bin/x64/Release/net48/Ownvero.exe"
    File "bin/x64/Release/net48/Ownvero.exe.config"
    File "bin/x64/Release/net48/ScreenRecorderLib.dll"
    File "NOTICES.txt"
    WriteUninstaller "${ROOT}\Uninstall.exe"
    CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "${ROOT}\Ownvero.exe"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${PRODUCT}"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "${ROOT}\Ownvero.exe"
    WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"${ROOT}\Uninstall.exe"'
    WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
SectionEnd

Section Uninstall
    SetShellVarContext current
    SetRegView 64
    Delete "${ROOT}\Ownvero.exe"
    ${If} ${Errors}
        MessageBox MB_OK|MB_ICONSTOP "Close Ownvero before uninstalling."
        Abort
    ${EndIf}
    Delete "${ROOT}\Ownvero.exe.config"
    Delete "${ROOT}\ScreenRecorderLib.dll"
    Delete "${ROOT}\NOTICES.txt"
    Delete "${ROOT}\Uninstall.exe"
    RMDir "${ROOT}"
    Delete "$SMPROGRAMS\${PRODUCT}.lnk"
    DeleteRegKey HKCU "${UNINSTALL}"
SectionEnd
