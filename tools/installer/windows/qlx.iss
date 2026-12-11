; QLX Windows installer — SEA engine + optional native desktop shell (Tauri).
; Built by: node tools/installer/windows/build.mjs
; Requires Inno Setup 6 (ISCC.exe).

#ifndef QlxVersion
  #define QlxVersion "0.0.0"
#endif
#ifndef QlxSourceExe
  #define QlxSourceExe "..\..\..\dist\qlx-0.0.0-windows-x64.exe"
#endif
#ifndef QlxOutDir
  #define QlxOutDir "..\..\..\dist"
#endif
#ifndef QlxShellExe
  #define QlxShellExe "UNUSED"
#endif
#ifndef QlxHasShell
  #define QlxHasShell "0"
#endif

#define MyAppName "QLX"
#define MyAppPublisher "QLX"
#define MyAppURL "https://github.com/ac-pcr1/QLX"
#define MyAppExeName "QLX.exe"
#define MyEngineExeName "qlx-engine.exe"

[Setup]
AppId={{A8F3C2E1-5B6D-4A91-9E2F-7C4D1B0A8E33}
AppName={#MyAppName}
AppVersion={#QlxVersion}
AppVerName={#MyAppName} {#QlxVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
LicenseFile=license.txt
InfoBeforeFile=info-before.txt
OutputDir={#QlxOutDir}
OutputBaseFilename=QLX-{#QlxVersion}-windows-x64-tauri-setup
SetupIconFile=
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#MyAppName} {#QlxVersion}
VersionInfoVersion={#QlxVersion}.0
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &Desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked
Name: "startup"; Description: "Start QLX when I sign in to Windows"; GroupDescription: "Startup:"; Flags: unchecked

[Files]
#if QlxHasShell == "1"
Source: "{#QlxShellExe}"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "{#QlxSourceExe}"; DestDir: "{app}"; DestName: "{#MyEngineExeName}"; Flags: ignoreversion
#else
Source: "{#QlxSourceExe}"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
#endif

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: startup

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch QLX now"; Flags: nowait postinstall skipifsilent

[Code]
procedure InitializeWizard;
begin
  WizardForm.LicenseAcceptedRadio.Checked := False;
end;
