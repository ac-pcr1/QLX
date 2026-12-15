<#
.SYNOPSIS
  Install or upgrade the Q-LX controller as a Windows service (one per machine; two machines make the A/B pair).

.DESCRIPTION
  First install of copy A (writes C:\ProgramData\QLX\lx.conf from deploy\lx-A.conf.example and seeds the show):
      .\deploy\windows\install-service.ps1 -Node A
  Upgrade (new binary; keeps lx.conf, the show and all saved data):
      .\deploy\windows\install-service.ps1

  Run from an elevated PowerShell in a checkout of the repo, after `cargo build --release -p studio-lx`
  (or pass -Binary with the path to a built studio-lx.exe).

  The binary goes to C:\Program Files\QLX-Service (the panel is inside it). Settings: C:\ProgramData\QLX\lx.conf. The show,
  its state, pair settings and event log: C:\ProgramData\QLX\data\. The service's own start-up log:
  C:\ProgramData\QLX\logs\qlx.log. Settings are read each time the service starts, so after editing lx.conf restart it.

  The service (name QLX) runs as LOCAL SERVICE, starts automatically, and restarts 2 s after any crash or failed start.
  On a first install it is not started: edit lx.conf, then Start-Service QLX.
  On an upgrade it is restarted only if it was running. Hand over to the other copy first (see RUNBOOK.md).
  The desktop app (Setup.exe) is separate and installs per user; both can be on one machine only if their ports differ.
#>
[CmdletBinding()]
param(
  [ValidateSet('A', 'B')] [string] $Node = '',
  [string] $Binary = '',
  [string] $InstallDir = "$env:ProgramFiles\QLX-Service",
  [string] $DataRoot = "$env:ProgramData\QLX",
  [string] $ServiceName = 'QLX',
  [int] $HttpPort = 8080,
  [int] $RossTalkPort = 7788,
  [int] $ClosurePort = 7789,
  [int] $OscPort = 8000,
  [switch] $NoFirewall
)
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this from an elevated (Administrator) PowerShell.' }

$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $Binary) { $Binary = Join-Path $Repo 'target\release\studio-lx.exe' }
if (-not (Test-Path $Binary)) { throw "No binary at $Binary. Build it: cargo build --release -p studio-lx" }
$Conf = Join-Path $DataRoot 'lx.conf'
$Log = Join-Path $DataRoot 'logs\qlx.log'
$Show = Join-Path $DataRoot 'data\show.qlx.json'

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
$wasRunning = $svc -and $svc.Status -eq 'Running'
if ($wasRunning) {
  Write-Host "Stopping $ServiceName (the other copy takes over if it is following)..."
  Stop-Service -Name $ServiceName
  (Get-Service -Name $ServiceName).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20))
}

# ---- program files (the show and its data are under $DataRoot and are never touched here) ----
New-Item -ItemType Directory -Force -Path $InstallDir, (Join-Path $InstallDir 'deploy') | Out-Null
Copy-Item -Force $Binary (Join-Path $InstallDir 'studio-lx.exe')
Copy-Item -Force (Join-Path $Repo 'deploy\RUNBOOK.md'), (Join-Path $Repo 'deploy\lx-A.conf.example'), (Join-Path $Repo 'deploy\lx-B.conf.example') (Join-Path $InstallDir 'deploy')

# ---- data folder and settings (lx.conf and the show are only written on a first install, never overwritten) ----
New-Item -ItemType Directory -Force -Path $DataRoot, (Join-Path $DataRoot 'data'), (Join-Path $DataRoot 'logs') | Out-Null
$first = -not (Test-Path $Conf)
if ($first) {
  if (-not $Node) { throw "First install: say which copy this is, e.g. .\install-service.ps1 -Node A" }
  $text = Get-Content -Raw (Join-Path $Repo "deploy\lx-$Node.conf.example")
  $text = $text -replace '(?m)^LX_SHOW=.*$', "LX_SHOW=$Show"
  Set-Content -Path $Conf -Value $text -Encoding ASCII
  Write-Host "Wrote $Conf from lx-$Node.conf.example. Edit LX_PEER, QLX_PAIR_KEY and LX_EXTRA (--iface) before starting."
} elseif ($Node -and -not (Select-String -Path $Conf -Pattern "^LX_NODE=$Node\s*$" -Quiet)) {
  Write-Warning "$Conf already exists and was kept; it does not say LX_NODE=$Node."
}
if (-not (Test-Path $Show)) {
  Copy-Item (Join-Path $Repo 'test\fixtures\sample-show.qlx.json') $Show
  Write-Host "Seeded $Show from the sample show. Replace it with your show file (same name) before going live."
}
# LOCAL SERVICE writes data and logs; lx.conf holds the pair key, so only admins, SYSTEM and the service can read it.
& icacls.exe $DataRoot /grant '*S-1-5-19:(OI)(CI)M' /T /Q | Out-Null
& icacls.exe $Conf /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' '*S-1-5-19:R' /Q | Out-Null

# ---- the service ----
$exe = Join-Path $InstallDir 'studio-lx.exe'
$binPath = "`"$exe`" --windows-service --conf=`"$Conf`" --log=`"$Log`""
if ($svc) {
  & sc.exe config $ServiceName binPath= $binPath start= auto obj= 'NT AUTHORITY\LocalService' password= '' | Out-Null
} else {
  New-Service -Name $ServiceName -BinaryPathName $binPath -DisplayName 'Q-LX lighting controller' -StartupType Automatic `
    -Description 'Q-LX lighting controller (A/B redundant pair). Settings: lx.conf in ProgramData\QLX. See RUNBOOK.md.' | Out-Null
  & sc.exe config $ServiceName obj= 'NT AUTHORITY\LocalService' password= '' | Out-Null
}
if ($LASTEXITCODE -ne 0) { throw "sc.exe config failed ($LASTEXITCODE)" }
# Restart 2 s after any crash or non-zero exit, forever (the failure count resets after a day).
& sc.exe failure $ServiceName reset= 86400 actions= restart/2000/restart/2000/restart/5000 | Out-Null
& sc.exe failureflag $ServiceName 1 | Out-Null
# Give it the network before it starts so --iface and multicast are ready.
& sc.exe config $ServiceName depend= Tcpip/Dnscache | Out-Null

# ---- firewall: panel/API and peer link, RossTalk, closures, OSC, sACN in (the other copy's stream) ----
if (-not $NoFirewall) {
  Get-NetFirewallRule -Group 'Q-LX Service' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $common = @{ Group = 'Q-LX Service'; Direction = 'Inbound'; Action = 'Allow'; Program = $exe; Profile = 'Any' }
  New-NetFirewallRule @common -DisplayName 'Q-LX panel, API and peer (TCP)' -Protocol TCP -LocalPort $HttpPort | Out-Null
  New-NetFirewallRule @common -DisplayName 'Q-LX RossTalk (TCP)' -Protocol TCP -LocalPort $RossTalkPort | Out-Null
  New-NetFirewallRule @common -DisplayName 'Q-LX closures (UDP)' -Protocol UDP -LocalPort $ClosurePort | Out-Null
  New-NetFirewallRule @common -DisplayName 'Q-LX OSC (UDP)' -Protocol UDP -LocalPort $OscPort | Out-Null
  New-NetFirewallRule @common -DisplayName 'Q-LX sACN in (UDP)' -Protocol UDP -LocalPort 5568 | Out-Null
}

if ($first) {
  Write-Host "Installed $ServiceName. Next: edit $Conf, then: Start-Service $ServiceName"
} elseif ($wasRunning) {
  Start-Service -Name $ServiceName
  Write-Host "Upgraded and restarted. It rejoins as follower; check: Invoke-RestMethod http://localhost:$HttpPort/api/pair"
} else {
  Write-Host "Upgraded. Service was not running; start it with: Start-Service $ServiceName"
}
