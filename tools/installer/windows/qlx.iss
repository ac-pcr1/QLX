; QLX Windows installer: the native desktop shell (Tauri, QLX.exe) + the engine (studio-lx.exe, installed as
; qlx-engine.exe) + the sample show the first start copies into the app data folder.
; Built by: tools\installer\windows\build.ps1
; Requires Inno Setup 6 (ISCC.exe).

#ifndef QlxVersion
  #define QlxVersion "0.0.0"
#endif
#ifndef QlxEngineExe
  #define QlxEngineExe "..\..\..\target\release\studio-lx.exe"
#endif
#ifndef QlxShellExe
  #define QlxShellExe "..\..\..\desktop\src-tauri\target\release\QLX.exe"
#endif
#ifndef QlxSampleShow
  #define QlxSampleShow "..\..\..\test\fixtures\sample-show.qlx.json"
#endif
#ifndef QlxOutDir
  #define QlxOutDir "..\..\..\dist"
#endif

#define MyAppName "QLX"
#define MyAppPublisher "QLX"
#define MyAppURL "https://github.com/ac-pcr1/qlx"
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
OutputBaseFilename=QLX-{#QlxVersion}-windows-x64-setup
SetupIconFile=..\..\..\desktop\src-tauri\icons\icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName={#MyAppName} {#QlxVersion}
VersionInfoVersion={#QlxVersion}.0
ChangesEnvironment=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &Desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked
Name: "addtopath"; Description: "Add QLX to the &PATH (QLX.exe --server=..., --choose-server from any command prompt)"; GroupDescription: "Command line:"
Name: "startup"; Description: "Start QLX when I sign in to Windows"; GroupDescription: "Startup:"; Flags: unchecked

[Files]
Source: "{#QlxShellExe}"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "{#QlxEngineExe}"; DestDir: "{app}"; DestName: "{#MyEngineExeName}"; Flags: ignoreversion
Source: "{#QlxSampleShow}"; DestDir: "{app}"; DestName: "sample-show.qlx.json"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
; Which server the app opens: the network QLX (failover pair) or this PC's own engine (desktop/ui/server.html)
Name: "{group}\{#MyAppName} - Choose server"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--choose-server"; WorkingDir: "{app}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: startup

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch QLX now"; Flags: nowait postinstall skipifsilent

[Code]
// PATH. A per-user install (the default) edits HKCU\Environment, an all-users install (admin) edits HKLM. Setup
// and update run the same code: the folder is added only when it is not already there (case and trailing \
// ignored), and an older install in a different folder is taken out first. Uninstall removes the folder. The
// remembered server (server.json) and show data live outside the install folder and are never touched.
const
  UserEnvKey = 'Environment';
  SystemEnvKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';

function EnvRoot: Integer;
begin
  if IsAdminInstallMode then Result := HKEY_LOCAL_MACHINE else Result := HKEY_CURRENT_USER;
end;

function EnvKey: String;
begin
  if IsAdminInstallMode then Result := SystemEnvKey else Result := UserEnvKey;
end;

function NormDir(const D: String): String;
begin
  Result := Lowercase(Trim(D));
  while (Length(Result) > 3) and (Result[Length(Result)] = '\') do
    Delete(Result, Length(Result), 1);
end;

// The Path value without the folder Dir. Other entries are kept as they are.
function PathWithout(const Path, Dir: String): String;
var
  Rest, Item: String;
  N: Integer;
begin
  Result := '';
  Rest := Path;
  while Rest <> '' do
  begin
    N := Pos(';', Rest);
    if N = 0 then begin Item := Rest; Rest := ''; end
    else begin Item := Copy(Rest, 1, N - 1); Rest := Copy(Rest, N + 1, MaxInt); end;
    if (Item <> '') and (NormDir(Item) <> NormDir(Dir)) then
    begin
      if Result <> '' then Result := Result + ';';
      Result := Result + Item;
    end;
  end;
end;

// True when Dir is one of the Path entries. (Not "PathWithout differs from Path": a Path that ends in ';' or has an
// empty entry, which a user Path often does, differs after PathWithout rebuilds it, and the folder was never added.)
function PathHas(const Path, Dir: String): Boolean;
var
  Rest, Item: String;
  N: Integer;
begin
  Result := False;
  Rest := Path;
  while Rest <> '' do
  begin
    N := Pos(';', Rest);
    if N = 0 then begin Item := Rest; Rest := ''; end
    else begin Item := Copy(Rest, 1, N - 1); Rest := Copy(Rest, N + 1, MaxInt); end;
    if (Item <> '') and (NormDir(Item) = NormDir(Dir)) then begin Result := True; exit; end;
  end;
end;

procedure PathRemove(const Dir: String);
var
  Old, New: String;
begin
  if Dir = '' then exit;
  if not RegQueryStringValue(EnvRoot, EnvKey, 'Path', Old) then exit;
  New := PathWithout(Old, Dir);
  if New <> Old then
    RegWriteExpandStringValue(EnvRoot, EnvKey, 'Path', New);
end;

procedure PathAdd(const Dir: String);
var
  Old: String;
begin
  if not RegQueryStringValue(EnvRoot, EnvKey, 'Path', Old) then Old := '';
  if PathHas(Old, Dir) then exit;
  if (Old <> '') and (Old[Length(Old)] <> ';') then Old := Old + ';';
  RegWriteExpandStringValue(EnvRoot, EnvKey, 'Path', Old + Dir);
end;

// Where the installed copy lives, if any (Inno's uninstall record for this AppId). Empty on a fresh install.
function PreviousDir: String;
var
  Key: String;
begin
  Key := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A8F3C2E1-5B6D-4A91-9E2F-7C4D1B0A8E33}_is1';
  Result := '';
  if not RegQueryStringValue(HKEY_CURRENT_USER, Key, 'InstallLocation', Result) then
    if not RegQueryStringValue(HKEY_LOCAL_MACHINE, Key, 'InstallLocation', Result) then
      Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Prev: String;
begin
  if CurStep <> ssPostInstall then exit;
  Prev := PreviousDir;
  // An update into another folder: the old folder leaves the PATH.
  if (Prev <> '') and (NormDir(Prev) <> NormDir(ExpandConstant('{app}'))) then PathRemove(Prev);
  if WizardIsTaskSelected('addtopath') then PathAdd(ExpandConstant('{app}'))
  else PathRemove(ExpandConstant('{app}'));   // an update with the box cleared takes it out
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then PathRemove(ExpandConstant('{app}'));
end;

procedure InitializeWizard;
begin
  WizardForm.LicenseAcceptedRadio.Checked := False;
end;
