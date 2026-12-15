<#
.SYNOPSIS
  Remove the Q-LX Windows service and its firewall rules. Keeps C:\ProgramData\QLX (settings, show, logs) unless
  -RemoveData is given. Hand over to the other copy first if this one is leading.
#>
[CmdletBinding()]
param(
  [string] $InstallDir = "$env:ProgramFiles\QLX-Service",
  [string] $DataRoot = "$env:ProgramData\QLX",
  [string] $ServiceName = 'QLX',
  [switch] $RemoveData
)
$ErrorActionPreference = 'Stop'

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
  if ($svc.Status -ne 'Stopped') { Stop-Service -Name $ServiceName; $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }
  & sc.exe delete $ServiceName | Out-Null
  Write-Host "Removed service $ServiceName."
}
Get-NetFirewallRule -Group 'Q-LX Service' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir; Write-Host "Removed $InstallDir." }
if ($RemoveData -and (Test-Path $DataRoot)) { Remove-Item -Recurse -Force $DataRoot; Write-Host "Removed $DataRoot." }
elseif (Test-Path $DataRoot) { Write-Host "Kept $DataRoot (settings, show, logs)." }
