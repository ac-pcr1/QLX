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
; Keep AppId stable across releases — same product Uninstall entry for upgrades.
#define MyAppId "{{A8F3C2E1-5B6D-4A91-9E2F-7C4D1B0A8E33}"

[Setup]
AppId={#MyAppId}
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
UsePreviousAppDir=yes
UsePreviousGroup=yes
DisableDirPage=auto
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

; Targeted wipe of known install-dir binaries before copy (layout / rename leftovers).
; Never list %USERPROFILE%\QLX or %LOCALAPPDATA%\QLX (user data / unpack cache).
[InstallDelete]
Type: files; Name: "{app}\{#MyAppExeName}"
Type: files; Name: "{app}\{#MyEngineExeName}"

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
const
  AppIdGuid = '{A8F3C2E1-5B6D-4A91-9E2F-7C4D1B0A8E33}';
  UninstallKeySuffix = '_is1';

procedure InitializeWizard;
begin
  WizardForm.LicenseAcceptedRadio.Checked := False;
end;

function UninstallRegistryKey: String;
begin
  Result := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\' + AppIdGuid + UninstallKeySuffix;
end;

function QueryUninstallString(RootKey: Integer; var UninstallString: String; var InstallLocation: String): Boolean;
begin
  UninstallString := '';
  InstallLocation := '';
  Result := RegQueryStringValue(RootKey, UninstallRegistryKey, 'UninstallString', UninstallString);
  if Result then
    RegQueryStringValue(RootKey, UninstallRegistryKey, 'InstallLocation', InstallLocation);
end;

function StripQuotes(const Value: String): String;
var
  S: String;
begin
  S := Trim(Value);
  if (Length(S) >= 2) and (S[1] = '"') and (S[Length(S)] = '"') then
    Result := Copy(S, 2, Length(S) - 2)
  else
    Result := S;
end;

function NormalizeDir(const Dir: String): String;
begin
  Result := LowerCase(RemoveBackslash(Trim(StripQuotes(Dir))));
end;

{ Extract the uninstaller .exe path from Inno's UninstallString (may include args). }
function UninstallerExeFromString(const UninstallString: String): String;
var
  S: String;
  P: Integer;
begin
  S := Trim(UninstallString);
  if (Length(S) >= 2) and (S[1] = '"') then
  begin
    Delete(S, 1, 1);
    P := Pos('"', S);
    if P > 0 then
      Result := Copy(S, 1, P - 1)
    else
      Result := S;
  end
  else
  begin
    P := Pos(' ', S);
    if P > 0 then
      Result := Copy(S, 1, P - 1)
    else
      Result := S;
  end;
end;

function RunSilentUninstaller(const UninstallString: String): Boolean;
var
  ExePath: String;
  ResultCode: Integer;
begin
  ExePath := UninstallerExeFromString(UninstallString);
  if (ExePath = '') or (not FileExists(ExePath)) then
  begin
    Result := False;
    Exit;
  end;
  { Inno uninstallers accept /SILENT. Our script never UninstallDelete %USERPROFILE%\QLX. }
  Result := Exec(ExePath, '/SILENT', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
    and (ResultCode = 0);
end;

procedure DeleteKnownInstallBinaries(const InstallDir: String);
var
  Dir: String;
begin
  Dir := StripQuotes(InstallDir);
  if Dir = '' then
    Exit;
  { Only known install-dir filenames — never %USERPROFILE%\QLX. }
  DeleteFile(AddBackslash(Dir) + '{#MyAppExeName}');
  DeleteFile(AddBackslash(Dir) + '{#MyEngineExeName}');
  DeleteFile(AddBackslash(Dir) + 'unins000.exe');
  DeleteFile(AddBackslash(Dir) + 'unins000.dat');
  DeleteFile(AddBackslash(Dir) + 'unins001.exe');
  DeleteFile(AddBackslash(Dir) + 'unins001.dat');
end;

function DirLooksLikeQlxInstall(const Dir: String): Boolean;
var
  D: String;
begin
  D := StripQuotes(Dir);
  Result := DirExists(D) and (
    FileExists(AddBackslash(D) + '{#MyAppExeName}') or
    FileExists(AddBackslash(D) + '{#MyEngineExeName}') or
    FileExists(AddBackslash(D) + 'unins000.exe')
  );
end;

function NeedsElevationForDir(const Dir: String): Boolean;
var
  Pf, Pf64, D: String;
begin
  D := NormalizeDir(Dir);
  if D = '' then
  begin
    Result := False;
    Exit;
  end;
  Pf := NormalizeDir(ExpandConstant('{pf}'));
  Pf64 := NormalizeDir(ExpandConstant('{pf64}'));
  Result := (Pf <> '') and (Pos(AddBackslash(Pf), AddBackslash(D)) = 1);
  if (not Result) and (Pf64 <> '') and (Pf64 <> Pf) then
    Result := Pos(AddBackslash(Pf64), AddBackslash(D)) = 1;
end;

function IsSameInstallDir(const DirA, DirB: String): Boolean;
begin
  Result := (NormalizeDir(DirA) <> '') and (NormalizeDir(DirA) = NormalizeDir(DirB));
end;

{ True when this uninstall entry is foreign to the destination Inno is about to use
  (other hive / Program Files leftover). Same-dir same-AppId upgrades stay on Tier A. }
function IsForeignPriorInstall(const InstallLocation, UninstallString, DestDir: String): Boolean;
var
  Dir: String;
begin
  Dir := StripQuotes(InstallLocation);
  if Dir = '' then
    Dir := ExtractFileDir(UninstallerExeFromString(UninstallString));
  if Dir = '' then
  begin
    Result := False;
    Exit;
  end;
  if IsSameInstallDir(Dir, DestDir) then
  begin
    Result := False;
    Exit;
  end;
  Result := NeedsElevationForDir(Dir) or DirLooksLikeQlxInstall(Dir);
end;

procedure CleanupForeignFromRegistry(RootKey: Integer; const DestDir: String; var NeedsAdminHint: Boolean);
var
  UninstallString, InstallLocation, Dir: String;
begin
  if not QueryUninstallString(RootKey, UninstallString, InstallLocation) then
    Exit;
  if not IsForeignPriorInstall(InstallLocation, UninstallString, DestDir) then
    Exit;

  Dir := StripQuotes(InstallLocation);
  if Dir = '' then
    Dir := ExtractFileDir(UninstallerExeFromString(UninstallString));

  if NeedsElevationForDir(Dir) and (not IsAdminInstallMode) then
  begin
    NeedsAdminHint := True;
    Exit;
  end;

  if not RunSilentUninstaller(UninstallString) then
    DeleteKnownInstallBinaries(Dir);
end;

procedure CleanupLeftoverDir(const Dir, DestDir: String; var NeedsAdminHint: Boolean);
begin
  if IsSameInstallDir(Dir, DestDir) then
    Exit;
  if not DirLooksLikeQlxInstall(Dir) then
    Exit;
  if NeedsElevationForDir(Dir) and (not IsAdminInstallMode) then
  begin
    NeedsAdminHint := True;
    Exit;
  end;
  DeleteKnownInstallBinaries(Dir);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  NeedsAdminHint: Boolean;
  DestDir, PerUserDir, PfDir, Pf64Dir: String;
begin
  NeedsRestart := False;
  Result := '';
  NeedsAdminHint := False;
  DestDir := ExpandConstant('{app}');

  { Tier B: foreign / second-hive / Program Files leftovers only.
    Same-AppId same-dir upgrades rely on UsePreviousAppDir + [InstallDelete]. }
  CleanupForeignFromRegistry(HKCU, DestDir, NeedsAdminHint);
  CleanupForeignFromRegistry(HKLM, DestDir, NeedsAdminHint);

  PerUserDir := ExpandConstant('{localappdata}\Programs\{#MyAppName}');
  PfDir := ExpandConstant('{pf}\{#MyAppName}');
  Pf64Dir := ExpandConstant('{pf64}\{#MyAppName}');

  CleanupLeftoverDir(PerUserDir, DestDir, NeedsAdminHint);
  if (PfDir <> '') and (not IsSameInstallDir(PfDir, PerUserDir)) then
    CleanupLeftoverDir(PfDir, DestDir, NeedsAdminHint);
  if (Pf64Dir <> '') and (not IsSameInstallDir(Pf64Dir, PerUserDir)) and (not IsSameInstallDir(Pf64Dir, PfDir)) then
    CleanupLeftoverDir(Pf64Dir, DestDir, NeedsAdminHint);

  if NeedsAdminHint then
  begin
    MsgBox(
      'A previous QLX install was found under Program Files, but this Setup is not running elevated.' + #13#10 + #13#10 +
      'Uninstall that copy from Settings > Apps, or re-run Setup as administrator, then continue.' + #13#10 + #13#10 +
      'Your shows and settings in %USERPROFILE%\QLX are never removed by Setup.',
      mbInformation, MB_OK);
  end;
end;
