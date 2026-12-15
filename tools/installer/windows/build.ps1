<#
.SYNOPSIS
  Build the Windows Setup.exe: the Tauri shell (QLX.exe), the engine (studio-lx.exe) and the sample show.
.DESCRIPTION
  Run from anywhere; paths are relative to the repo. Needs Rust, Node (for the Tauri CLI) and Inno Setup 6.
      .\tools\installer\windows\build.ps1                 # builds everything, then the installer
      .\tools\installer\windows\build.ps1 -SkipBuild      # installer only, from existing release builds
  Output: dist\QLX-<version>-windows-x64-setup.exe
#>
[CmdletBinding()]
param(
  [switch] $SkipBuild,
  [string] $Iscc = $env:ISCC
)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$Engine = Join-Path $Root 'target\release\studio-lx.exe'
$Shell = Join-Path $Root 'desktop\src-tauri\target\release\QLX.exe'
$Sample = Join-Path $Root 'test\fixtures\sample-show.qlx.json'
$Dist = Join-Path $Root 'dist'

$m = Select-String -Path (Join-Path $Root 'crates\studio-lx\Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1
$Version = $m.Matches[0].Groups[1].Value
$sv = (Select-String -Path (Join-Path $Root 'desktop\src-tauri\Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if ($sv -ne $Version) { throw "desktop\src-tauri\Cargo.toml is $sv but crates\studio-lx is $Version. The shell refuses an engine of another version: make them equal." }

if (-not $SkipBuild) {
  Push-Location $Root
  try {
    cargo build --release --locked -p studio-lx --bin studio-lx
    if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
  } finally { Pop-Location }
  Push-Location (Join-Path $Root 'desktop')
  try {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    npm run tauri -- build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw 'tauri build failed' }
  } finally { Pop-Location }
}
foreach ($f in $Engine, $Shell, $Sample) { if (-not (Test-Path $f)) { throw "Missing $f" } }

if (-not $Iscc) {
  $cands = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
  )
  $Iscc = $cands | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $Iscc) { $c = Get-Command ISCC -ErrorAction SilentlyContinue; if ($c) { $Iscc = $c.Source } }
}
if (-not $Iscc) { throw 'ISCC.exe not found. Install Inno Setup 6 (winget install JRSoftware.InnoSetup) or set $env:ISCC.' }

New-Item -ItemType Directory -Force -Path $Dist | Out-Null
& $Iscc "/DQlxVersion=$Version" "/DQlxEngineExe=$Engine" "/DQlxShellExe=$Shell" "/DQlxSampleShow=$Sample" "/DQlxOutDir=$Dist" (Join-Path $PSScriptRoot 'qlx.iss')
if ($LASTEXITCODE -ne 0) { throw 'ISCC failed' }
$out = Join-Path $Dist "QLX-$Version-windows-x64-setup.exe"
if (-not (Test-Path $out)) { throw "Expected installer missing: $out" }
"built $out ({0:N1} MB)" -f ((Get-Item $out).Length / 1MB)
