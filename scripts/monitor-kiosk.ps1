<#
.SYNOPSIS
  Runs the KP Front wall monitor on a Windows PC, day and night, without anybody at it.

.DESCRIPTION
  Install once, signed in as the Windows user the screen runs under, in PowerShell as administrator:

    powershell -ExecutionPolicy Bypass -File monitor-kiosk.ps1 -Install -Station https://<station>

  It asks for the set-up link of the Stations-Terminal (docs/roles-and-access.md, "The wall monitor"),
  opens it once and keeps no copy. After that the script
    - starts the monitor when Windows signs in, in full screen;
    - starts the browser again when it was closed or crashed;
    - restarts it when the page has frozen: the page changes its title every minute
      (src/lib/unattended.ts - useLifeSign), and a title that stands still is a dead page;
    - restarts it once a night while no alarm runs, so browser updates take effect.
  It turns off the PC's screen and sleep timers. Windows must sign in by itself after a restart; that
  is a setting of the PC and not part of this script. -Uninstall removes the task.

  NOTE: No `--kiosk` and no InPrivate window: both can drop the cookie that is the device's set-up.
#>
param(
  [switch]$Install,
  [switch]$Uninstall,
  [string]$Station,
  [int]$NightlyHour = 4
)

$ErrorActionPreference = 'Stop'
$Task = 'KP Front Monitor'
$Home_ = Join-Path $env:ProgramData 'kp-monitor'
$FrozenAfter = [TimeSpan]::FromMinutes(5)

# What to do now, from what is seen. No Windows call in here, so it can be tested anywhere.
function Get-MonitorAction {
  param([bool]$Running, [string]$Title, [string]$LastTitle, [datetime]$LastChange, [datetime]$Now, [datetime]$LastStart, [int]$Hour)
  if (-not $Running) { return 'start' }
  if ($Title -eq $LastTitle -and ($Now - $LastChange) -ge $FrozenAfter) { return 'restart' }
  $quiet = $Title -like '*| frei |*'
  if ($quiet -and $Now.Hour -eq $Hour -and $LastStart.Date -lt $Now.Date) { return 'restart' }
  return 'none'
}

function Get-Browser {
  $paths = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
  $found = $paths | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $found) { throw 'Neither Chrome nor Edge is installed.' }
  $found
}

# Only the browser with our own profile: a browser somebody opened beside it is left alone.
function Get-MonitorProcess([string]$Profile_) {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Profile_) }
}

function Write-Log([string]$Text) {
  $file = Join-Path $Home_ 'monitor.log'
  if ((Test-Path $file) -and (Get-Item $file).Length -gt 1MB) { Move-Item $file "$file.old" -Force }
  Add-Content $file ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $Text)
}

function Start-Monitor([string]$Browser, [string]$Profile_, [string]$Url) {
  Start-Process $Browser -ArgumentList @(
    "--app=$Url", '--start-fullscreen', "--user-data-dir=`"$Profile_`"", '--no-first-run', '--no-default-browser-check',
    '--noerrdialogs', '--hide-crash-restore-bubble', '--disable-session-crashed-bubble',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-features=Translate')
}

function Watch-Monitor {
  $url = (Get-Content (Join-Path $Home_ 'station.txt') -TotalCount 1).Trim() + '/monitor'
  # Per user: the profile holds the device's set-up, and its cookies are encrypted for this user.
  $profile_ = Join-Path $env:LOCALAPPDATA 'kp-monitor\profile'
  $browser = Get-Browser
  $lastTitle = ''; $lastChange = Get-Date; $lastStart = Get-Date
  while ($true) {
    try {
      $now = Get-Date
      $procs = @(Get-MonitorProcess $profile_)
      $title = [string]($procs | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).MainWindowTitle } |
        Where-Object { $_ } | Select-Object -First 1)
      if ($title -ne $lastTitle) { $lastTitle = $title; $lastChange = $now }
      $action = Get-MonitorAction -Running ($procs.Count -gt 0) -Title $title -LastTitle $lastTitle -LastChange $lastChange `
        -Now $now -LastStart $lastStart -Hour $NightlyHour
      if ($action -ne 'none') {
        Write-Log "$action (title '$title')"
        $procs | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
          Where-Object { $_.MainWindowTitle } | ForEach-Object { [void]$_.CloseMainWindow() }
        Start-Sleep -Seconds 3
        $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 2
        Start-Monitor $browser $profile_ $url
        $lastStart = $now; $lastChange = Get-Date
        Start-Sleep -Seconds 20
      }
    } catch { Write-Log "error: $_" }
    Start-Sleep -Seconds 15
  }
}

# Asks the station whether it knows this link, before a browser opens it. A refused link leaves only a
# monitor that says it is not set up, and nothing on the PC says why.
function Test-SetUpLink([string]$Link) {
  $body = @{ token = ($Link -split '/l/')[-1] } | ConvertTo-Json
  try {
    Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$($Station.TrimEnd('/'))/api/incident-link/session" `
      -ContentType 'application/json' -Body $body | Out-Null
    return $true
  } catch {
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in 401, 403) { return $false }
    throw "The station cannot check the link: $($_.Exception.Message)"
  }
}

# The set-up link leaves its cookie in our own browser profile. Asked for and not a parameter: it is a
# secret, and a parameter stays in the shell's history.
function Set-UpDevice {
  $origin = [regex]::Escape($Station.TrimEnd('/'))
  while ($true) {
    $link = (Read-Host 'Set-up link of the Stations-Terminal (empty = this PC is set up already)').Trim()
    if (-not $link) { return }
    if ($link -notmatch "^$origin/l/t[A-Za-z0-9_-]+$") { Write-Warning "This is not a set-up link of $Station."; continue }
    if (Test-SetUpLink $link) { break }
    Write-Warning 'The station refuses this link. Copy it again from the admin page with the copy button; do not type it.'
  }
  $profile_ = Join-Path $env:LOCALAPPDATA 'kp-monitor\profile'
  Start-Monitor (Get-Browser) $profile_ $link
  Read-Host 'Wait until the window shows the station, then press Enter' | Out-Null
  # Closed politely first: a killed browser may not have written the cookie yet.
  Get-MonitorProcess $profile_ | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue) } |
    Where-Object { $_ -and $_.MainWindowTitle } | ForEach-Object { [void]$_.CloseMainWindow() }
  Start-Sleep -Seconds 5
}

function Install-Monitor {
  if ($Station -notmatch '^https://[^/]+/?$') { throw 'Give the station address: -Station https://<station>' }
  New-Item -ItemType Directory -Force $Home_ | Out-Null
  Set-Content (Join-Path $Home_ 'station.txt') $Station.TrimEnd('/')
  $script = Join-Path $Home_ 'monitor-kiosk.ps1'
  if ($PSCommandPath -ne $script) { Copy-Item $PSCommandPath $script -Force }
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  icacls $Home_ /grant "${user}:(OI)(CI)M" | Out-Null
  # power: the screen and the PC stay on
  foreach ($what in 'monitor-timeout-ac', 'standby-timeout-ac', 'hibernate-timeout-ac') { powercfg /change $what 0 }
  Set-ItemProperty 'HKCU:\Control Panel\Desktop' ScreenSaveActive '0'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -NightlyHour $NightlyHour"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $Task -Force -Action $action -Settings $settings `
    -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) | Out-Null
  Set-UpDevice
  Start-ScheduledTask -TaskName $Task
  Write-Host "Installed for $user. Log: $Home_\monitor.log"
}

if ($MyInvocation.InvocationName -eq '.') { return }   # dot-sourced: only the functions
if ($Uninstall) { Stop-ScheduledTask $Task -ErrorAction SilentlyContinue; Unregister-ScheduledTask $Task -Confirm:$false; return }
if ($Install) { Install-Monitor; return }
Watch-Monitor
