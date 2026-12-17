<#
.SYNOPSIS
  Build the portable zip: QLX.exe + qlx-engine.exe + sample show + qlx-data.txt. No install, no registry, no admin.
.DESCRIPTION
  Run after build.ps1 (it uses the same release builds). Output: dist\QLX-<version>-windows-x64-portable.zip
  The zip carries qlx-data.txt = .\data, so the show, server.json and the WebView profile live in the QLX folder.
  Signing: if QLX_SIGN_PFX is set, build.ps1 has already signed QLX.exe and studio-lx.exe; they are copied as built.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$Engine = Join-Path $Root 'target\release\studio-lx.exe'
$Shell = Join-Path $Root 'desktop\src-tauri\target\release\QLX.exe'
$Sample = Join-Path $Root 'test\fixtures\sample-show.qlx.json'
$Dist = Join-Path $Root 'dist'
foreach ($f in $Engine, $Shell, $Sample) { if (-not (Test-Path $f)) { throw "Missing $f. Run build.ps1 first." } }
$m = Select-String -Path (Join-Path $Root 'crates\studio-lx\Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1
$Version = $m.Matches[0].Groups[1].Value

$stage = Join-Path ([IO.Path]::GetTempPath()) ("qlx-portable-" + [guid]::NewGuid())
$dir = Join-Path $stage 'QLX'
New-Item -ItemType Directory -Path $dir | Out-Null
Copy-Item $Shell (Join-Path $dir 'QLX.exe')
Copy-Item $Engine (Join-Path $dir 'qlx-engine.exe')
Copy-Item $Sample (Join-Path $dir 'sample-show.qlx.json')
[IO.File]::WriteAllText((Join-Path $dir 'qlx-data.txt'), ".\data`r`n")
Copy-Item (Join-Path $PSScriptRoot 'portable-readme.txt') (Join-Path $dir 'README.txt')

New-Item -ItemType Directory -Path $Dist -Force | Out-Null
$zip = Join-Path $Dist "QLX-$Version-windows-x64-portable.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $dir -DestinationPath $zip
Remove-Item $stage -Recurse -Force
Write-Host "Built $zip"
