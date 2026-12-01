param(
  [string]$MasterUrl = '',
  [string]$MachineId = '',
  [string]$PairCode = '',
  [int]$Port = 7799,
  [int]$ProbePort = 0,
  [string]$LocalOnlyPatterns = '',
  [string]$AntigravitySkillsDir = ''
)

$ErrorActionPreference = 'Stop'
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$StateDir = Join-Path $HOME '.lan-memory'
$ConfigPath = Join-Path $StateDir 'worker.json'
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

function Write-Utf8NoBom {
  param([string]$FilePath, [string]$Text)
  [System.IO.File]::WriteAllText($FilePath, $Text, $Utf8NoBom)
}

function Get-PreferredLanIp {
  param([string]$TargetUrl)
  try {
    $uri = [Uri]$TargetUrl
    $hostName = $uri.Host
    if ($hostName -eq '127.0.0.1' -or $hostName -eq 'localhost' -or $hostName -eq '::1') {
      return $null
    }
    $parts = $hostName.Split('.')
    $ips = @(
      Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
          $_.IPAddress -notlike '127.*' -and
          $_.IPAddress -notlike '169.254.*' -and
          $_.PrefixOrigin -ne 'WellKnown'
        } |
        Select-Object -ExpandProperty IPAddress
    )
    if ($ips.Count -eq 0) { return $null }
    if ($parts.Count -eq 4) {
      $p24 = "$($parts[0]).$($parts[1]).$($parts[2])."
      $hit24 = $ips | Where-Object { $_.StartsWith($p24) } | Select-Object -First 1
      if ($hit24) { return $hit24 }
      $p16 = "$($parts[0]).$($parts[1])."
      $hit16 = $ips | Where-Object { $_.StartsWith($p16) } | Select-Object -First 1
      if ($hit16) { return $hit16 }
    }
    return $ips[0]
  } catch {
    return $null
  }
}

$Saved = @{}
if (Test-Path $ConfigPath) {
  try {
    $RawText = (Get-Content $ConfigPath -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
    $RawJson = $RawText | ConvertFrom-Json
    foreach ($prop in $RawJson.PSObject.Properties) {
      $Saved[$prop.Name] = $prop.Value
    }
  } catch {
    $Saved = @{}
  }
}

if (-not $PSBoundParameters.ContainsKey('MachineId') -or [string]::IsNullOrWhiteSpace($MachineId)) {
  if ($Saved.ContainsKey('machineId') -and -not [string]::IsNullOrWhiteSpace($Saved['machineId'])) {
    $MachineId = [string]$Saved['machineId']
  } else {
    $safeHost = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9_-]', '-').ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($safeHost)) { $safeHost = 'worker' }
    $MachineId = "m_$safeHost"
  }
}

if (-not $PSBoundParameters.ContainsKey('MasterUrl') -or [string]::IsNullOrWhiteSpace($MasterUrl)) {
  if ($Saved.ContainsKey('masterUrl') -and -not [string]::IsNullOrWhiteSpace($Saved['masterUrl'])) {
    $MasterUrl = [string]$Saved['masterUrl']
  } else {
    throw '首次安装必须指定 -MasterUrl，例如: .\scripts\install-worker.ps1 -MasterUrl http://<NAS_IP>:7788 -PairCode PAIR-XXXXXXXX'
  }
}

if (-not $PSBoundParameters.ContainsKey('Port') -and $Saved.ContainsKey('port') -and [int]$Saved['port'] -gt 0) {
  $Port = [int]$Saved['port']
}

if (-not $PSBoundParameters.ContainsKey('ProbePort') -or $ProbePort -le 0) {
  if ($Saved.ContainsKey('probePort') -and [int]$Saved['probePort'] -gt 0) {
    $ProbePort = [int]$Saved['probePort']
  } else {
    $ProbePort = $Port + 1
  }
}

$DeviceToken = ''
if ($Saved.ContainsKey('deviceToken')) {
  $DeviceToken = [string]$Saved['deviceToken']
}

$CliJs = Join-Path $RepoRoot 'packages\worker-daemon\dist\cli.js'
if (-not (Test-Path $CliJs)) {
  Write-Host '[1/5] 未发现编译产物，正在编译 worker-daemon...' -ForegroundColor Cyan
  foreach ($p in @('protocol', 'core-kernel', 'worker-daemon')) {
    & node (Join-Path $RepoRoot 'node_modules\typescript\bin\tsc') -p (Join-Path $RepoRoot "packages\$p\tsconfig.json")
    if ($LASTEXITCODE -ne 0) { throw "编译 packages/$p 失败" }
  }
}

$NodeExe = (Get-Command node -ErrorAction Stop).Source
$LanIp = Get-PreferredLanIp -TargetUrl $MasterUrl
$InitialProbeUrl = if ($LanIp) { "http://${LanIp}:${ProbePort}" } else { "http://127.0.0.1:$Port" }

if ([string]::IsNullOrWhiteSpace($DeviceToken) -or -not [string]::IsNullOrWhiteSpace($PairCode)) {
  if ([string]::IsNullOrWhiteSpace($PairCode)) {
    throw '尚未保存设备 Token，首次安装请传入 -PairCode PAIR-XXXXXXXX'
  }
  Write-Host "[2/5] 正在向 Master ($MasterUrl) 注册配对设备 $MachineId ..." -ForegroundColor Cyan
  $RedeemBody = @{
    protocolVersion = '1.0'
    pairingCode     = $PairCode
    machineId       = $MachineId
    role            = 'worker'
    probeUrl        = $InitialProbeUrl
  } | ConvertTo-Json

  $RedeemResp = Invoke-RestMethod -Method Post -Uri "$($MasterUrl.TrimEnd('/'))/api/pair/redeem" -ContentType 'application/json' -Body $RedeemBody
  $DeviceToken = $RedeemResp.token
} else {
  Write-Host "[2/5] 检测到已有设备凭证 ($MachineId)，跳过重新配对。" -ForegroundColor Cyan
}

if ([string]::IsNullOrWhiteSpace($AntigravitySkillsDir)) {
  if ($Saved.ContainsKey('antigravitySkillsDir') -and -not [string]::IsNullOrWhiteSpace($Saved['antigravitySkillsDir'])) {
    $AntigravitySkillsDir = [string]$Saved['antigravitySkillsDir']
  } else {
    $AntigravitySkillsDir = Join-Path $RepoRoot 'packages\plugin-antigravity\antigravity-bundle\skills'
  }
}

if (-not $PSBoundParameters.ContainsKey('LocalOnlyPatterns') -and $Saved.ContainsKey('localOnlyPatterns')) {
  $LocalOnlyPatterns = [string]$Saved['localOnlyPatterns']
}

$ToSave = [ordered]@{
  machineId            = $MachineId
  masterUrl            = $MasterUrl
  deviceToken          = $DeviceToken
  port                 = $Port
  probePort            = $ProbePort
  repoRoot             = $RepoRoot
  nodePath             = $NodeExe
  localOnlyPatterns    = $LocalOnlyPatterns
  antigravitySkillsDir = $AntigravitySkillsDir
  updatedAt            = (Get-Date).ToString('o')
}
Write-Utf8NoBom -FilePath $ConfigPath -Text (($ToSave | ConvertTo-Json -Depth 4) + "`n")

Write-Host '[3/5] 生成后台静默守护进程监督器与日志轮转脚本...' -ForegroundColor Cyan
$RunScriptPath = Join-Path $StateDir 'run-memd.ps1'
$VbsPath = Join-Path $StateDir 'launch-memd-hidden.vbs'

$RunScriptBody = @'
$ErrorActionPreference = 'Stop'
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$StateDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $StateDir 'worker.json'
$PidPath = Join-Path $StateDir 'memd.pid'
$SupervisorPidPath = Join-Path $StateDir 'supervisor.pid'
$StopSentinelPath = Join-Path $StateDir 'memd.stop'
$LogFile = Join-Path $StateDir 'memd.log'
$ErrLogFile = Join-Path $StateDir 'memd.err.log'

function Stop-PidIfMatches {
  param([string]$File, [string]$Pattern)
  if (-not (Test-Path $File)) { return }
  $raw = (Get-Content $File -Raw -ErrorAction SilentlyContinue)
  if ($raw) { $raw = $raw.Trim() }
  if ($raw -match '^\d+$' -and [int]$raw -ne $PID) {
    $p = Get-Process -Id ([int]$raw) -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -like $Pattern) {
      Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 300
    }
  }
}

function Rotate-LogIfLarge {
  param([string]$Path)
  if (Test-Path $Path) {
    $info = Get-Item $Path -ErrorAction SilentlyContinue
    if ($info -and $info.Length -gt 5MB) {
      $old = "$Path.old"
      if (Test-Path $old) { Remove-Item $old -Force -ErrorAction SilentlyContinue }
      Move-Item $Path $old -Force -ErrorAction SilentlyContinue
    }
  }
}

# Stop existing supervisor and node daemon cleanly before starting new loop
Stop-PidIfMatches -File $SupervisorPidPath -Pattern 'powershell*'
Stop-PidIfMatches -File $PidPath -Pattern 'node*'
if (Test-Path $StopSentinelPath) { Remove-Item $StopSentinelPath -Force -ErrorAction SilentlyContinue }
[System.IO.File]::WriteAllText($SupervisorPidPath, "$PID", $Utf8NoBom)

$backoffSec = 2
try {
  while (-not (Test-Path $StopSentinelPath)) {
    $cfgText = (Get-Content $ConfigPath -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
    $Cfg = $cfgText | ConvertFrom-Json

    Rotate-LogIfLarge -Path $LogFile
    Rotate-LogIfLarge -Path $ErrLogFile

    $env:MEMD_MACHINE_ID = [string]$Cfg.machineId
    $env:MEMD_MASTER_URL = [string]$Cfg.masterUrl
    $env:MEMD_DEVICE_TOKEN = [string]$Cfg.deviceToken
    $env:MEMD_PORT = [string]$Cfg.port
    if ($Cfg.probePort) { $env:MEMD_PROBE_PORT = [string]$Cfg.probePort }
    $env:MEMD_DATA_DIR = Join-Path $StateDir ("data\" + [string]$Cfg.machineId)
    $env:MEMD_LOCAL_ONLY_PATTERNS = [string]$Cfg.localOnlyPatterns
    $env:MEMD_ANTIGRAVITY_SKILLS_DIR = [string]$Cfg.antigravitySkillsDir

    $NodePath = if ($Cfg.nodePath -and (Test-Path $Cfg.nodePath)) { [string]$Cfg.nodePath } else { (Get-Command node).Source }
    $CliJs = Join-Path ([string]$Cfg.repoRoot) 'packages\worker-daemon\dist\cli.js'

    if ((Test-Path $ErrLogFile) -and ((Get-Item $ErrLogFile -ErrorAction SilentlyContinue).Length -gt 0)) {
      Copy-Item -Path $ErrLogFile -Destination "$ErrLogFile.prev" -Force -ErrorAction SilentlyContinue
    }
    $startedAt = Get-Date
    $proc = Start-Process -FilePath $NodePath -ArgumentList ('"{0}"' -f $CliJs) -WorkingDirectory ([string]$Cfg.repoRoot) -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrLogFile -PassThru
    [System.IO.File]::WriteAllText($PidPath, "$($proc.Id)", $Utf8NoBom)

    $proc.WaitForExit()

    if (Test-Path $StopSentinelPath) {
      break
    }

    $uptimeSec = ((Get-Date) - $startedAt).TotalSeconds
    if ($uptimeSec -ge 60) {
      $backoffSec = 2
    } else {
      $backoffSec = [Math]::Min(30, $backoffSec * 2)
    }
    Start-Sleep -Seconds $backoffSec
  }
} finally {
  if (Test-Path $SupervisorPidPath) {
    $cur = (Get-Content $SupervisorPidPath -Raw -ErrorAction SilentlyContinue)
    if ($cur -and $cur.Trim() -eq "$PID") {
      Remove-Item $SupervisorPidPath -Force -ErrorAction SilentlyContinue
    }
  }
}
'@

Write-Utf8NoBom -FilePath $RunScriptPath -Text ($RunScriptBody -replace "`r`n", "`n")

# Use %USERPROFILE% expansion + UTF-16 LE encoding so non-ASCII/Chinese Windows usernames never break!
$VbsBody = @'
Set shell = CreateObject("WScript.Shell")
runScript = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.lan-memory\run-memd.ps1"
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & runScript & """", 0, False
'@
[System.IO.File]::WriteAllText($VbsPath, $VbsBody, [System.Text.Encoding]::Unicode)

Write-Host '[4/5] 注册 Windows 开机静默自启 (LanMemoryDaemon)...' -ForegroundColor Cyan
$StartupMethod = 'none'
$StartupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'LanMemoryDaemon.vbs'
try {
  $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('//B "{0}"' -f $VbsPath)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
  Register-ScheduledTask -TaskName 'LanMemoryDaemon' -Action $action -Trigger $trigger -Settings $settings -Description 'LAN Multi-Machine AI Memory Worker Daemon (memd)' -Force | Out-Null
  $StartupMethod = 'ScheduledTask (LanMemoryDaemon)'
  if (Test-Path $StartupVbs) { Remove-Item $StartupVbs -Force -ErrorAction SilentlyContinue }
} catch {
  Copy-Item -Path $VbsPath -Destination $StartupVbs -Force
  $StartupMethod = "StartupFolder ($StartupVbs)"
}

Write-Host '[5/5] 停止旧实例、后台启动新 memd 并校验状态...' -ForegroundColor Cyan
$PidFile = Join-Path $StateDir 'memd.pid'
$SupPidFile = Join-Path $StateDir 'supervisor.pid'
$StopFile = Join-Path $StateDir 'memd.stop'
Write-Utf8NoBom -FilePath $StopFile -Text (Get-Date).ToString('o')
foreach ($pair in @(@($SupPidFile, 'powershell*'), @($PidFile, 'node*'))) {
  if (Test-Path $pair[0]) {
    $rawPid = (Get-Content $pair[0] -Raw -ErrorAction SilentlyContinue)
    if ($rawPid) { $rawPid = $rawPid.Trim() }
    if ($rawPid -match '^\d+$') {
      $oldProc = Get-Process -Id ([int]$rawPid) -ErrorAction SilentlyContinue
      if ($oldProc -and $oldProc.ProcessName -like $pair[1]) {
        Stop-Process -Id $oldProc.Id -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 300
      }
    }
  }
}
if (Test-Path $StopFile) { Remove-Item $StopFile -Force -ErrorAction SilentlyContinue }
& wscript.exe //B "$VbsPath"

$Ready = $false
$StatusResp = $null
for ($i = 0; $i -lt 24; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $StatusResp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/local/status" -TimeoutSec 2
    if ($StatusResp.machineId) {
      $Ready = $true
      break
    }
  } catch {
    # waiting for startup
  }
}

if (-not $Ready) {
  throw "memd 后台启动超时，请运行 .\scripts\worker-ctl.ps1 logs 查看日志 ($StateDir\memd.log)"
}

Write-Host ''
Write-Host '================ 安装并启动成功 ================' -ForegroundColor Green
Write-Host "设备 ID:      $($StatusResp.machineId)"
Write-Host "Master 地址:  $MasterUrl"
Write-Host "本地端口:     http://127.0.0.1:$Port"
Write-Host "局域网探活:   $($StatusResp.probeUrl)"
Write-Host "开机自启方式: $StartupMethod"
Write-Host "配置文件:     $ConfigPath"
Write-Host ''
Write-Host '日常管理命令（无需再手动启动，已开机静默自启且具备崩溃自动拉起）：'
Write-Host '  查看状态: .\scripts\worker-ctl.ps1 status'
Write-Host '  查看日志: .\scripts\worker-ctl.ps1 logs'
Write-Host '  重启服务: .\scripts\worker-ctl.ps1 restart'
Write-Host '  卸载自启: .\scripts\worker-ctl.ps1 uninstall'
