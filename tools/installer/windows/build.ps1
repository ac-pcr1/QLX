<#
.SYNOPSIS
  Build the Windows Setup.exe: the Tauri shell (QLX.exe), the engine (studio-lx.exe) and the sample show.
.DESCRIPTION
  Run from anywhere; paths are relative to the repo. Needs Rust, Node (for the Tauri CLI) and Inno Setup 6.
      .\tools\installer\windows\build.ps1                 # builds everything, then the installer
      .\tools\installer\windows\build.ps1 -SkipBuild      # installer only, from existing release builds
  Output: dist\QLX-<version>-windows-x64-setup.exe
  Code signing is optional: set QLX_SIGN_PFX (path to a .pfx) and QLX_SIGN_PASSWORD, and QLX.exe, studio-lx.exe and the
  Setup.exe are signed (SHA-256, timestamped by QLX_SIGN_TIMESTAMP, default DigiCert). Without them nothing is signed.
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

# ---- optional code signing ----
$Signing = [bool]($env:QLX_SIGN_PFX -and (Test-Path $env:QLX_SIGN_PFX))
$Signtool = $null
if ($Signing) {
  $Signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
  if (-not $Signtool) { $c = Get-Command signtool -ErrorAction SilentlyContinue; if ($c) { $Signtool = $c.Source } }
  if (-not $Signtool) { throw 'QLX_SIGN_PFX is set but signtool.exe was not found (install the Windows SDK).' }
} else { Write-Host 'Code signing: off (no QLX_SIGN_PFX). The Setup.exe will not be signed.' }
function Sign-File([string] $Path) {
  if (-not $Signing) { return }
  $ts = if ($env:QLX_SIGN_TIMESTAMP) { $env:QLX_SIGN_TIMESTAMP } else { 'http://timestamp.digicert.com' }
  for ($try = 1; $try -le 3; $try++) {
    & $Signtool sign /f $env:QLX_SIGN_PFX /p $env:QLX_SIGN_PASSWORD /fd sha256 /tr $ts /td sha256 /d 'QLX' $Path
    if ($LASTEXITCODE -eq 0) { break }
    if ($try -eq 3) { throw "signtool failed on $Path" }
    Start-Sleep -Seconds 5   # the timestamp server is a public service and sometimes refuses
  }
  $sig = Get-AuthenticodeSignature $Path
  if (-not $sig.SignerCertificate) { throw "$Path has no signature after signing" }
  # A real certificate must verify; the throwaway test certificate (QLX_SIGN_TEST) is untrusted by design.
  if ($sig.Status -ne 'Valid' -and -not $env:QLX_SIGN_TEST) { throw "$Path signature status is $($sig.Status)" }
  Write-Host ("signed {0}: {1}" -f (Split-Path $Path -Leaf), $sig.Status)
}
Sign-File $Engine
Sign-File $Shell

New-Item -ItemType Directory -Force -Path $Dist | Out-Null
& $Iscc "/DQlxVersion=$Version" "/DQlxEngineExe=$Engine" "/DQlxShellExe=$Shell" "/DQlxSampleShow=$Sample" "/DQlxOutDir=$Dist" (Join-Path $PSScriptRoot 'qlx.iss')
if ($LASTEXITCODE -ne 0) { throw 'ISCC failed' }
$out = Join-Path $Dist "QLX-$Version-windows-x64-setup.exe"
if (-not (Test-Path $out)) { throw "Expected installer missing: $out" }
Sign-File $out
"built $out ({0:N1} MB)" -f ((Get-Item $out).Length / 1MB)
