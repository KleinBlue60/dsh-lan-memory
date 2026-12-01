param(
  [ValidateSet('status', 'start', 'stop', 'restart', 'logs', 'uninstall')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$StateDir = Join-Path $HOME '.lan-memory'
$ConfigPath = Join-Path $StateDir 'worker.json'
$PidPath = Join-Path $StateDir 'memd.pid'
$SupervisorPidPath = Join-Path $StateDir 'supervisor.pid'
$StopSentinelPath = Join-Path $StateDir 'memd.stop'
$LogFile = Join-Path $StateDir 'memd.log'
$ErrLogFile = Join-Path $StateDir 'memd.err.log'
$VbsPath = Join-Path $StateDir 'launch-memd-hidden.vbs'
$StartupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'LanMemoryDaemon.vbs'

function Get-MemdConfig {
  if (-not (Test-Path $ConfigPath)) { return $null }
  $text = (Get-Content $ConfigPath -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
  return $text | ConvertFrom-Json
}

function Get-TrackedProcess {
  param([string]$File, [string]$NamePattern)
  if (-not (Test-Path $File)) { return $null }
  $raw = (Get-Content $File -Raw -ErrorAction SilentlyContinue)
  if ($raw) { $raw = $raw.Trim() }
  if ($raw -notmatch '^\d+$') { return $null }
  $proc = Get-Process -Id ([int]$raw) -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -like $NamePattern) { return $proc }
  return $null
}

function Stop-Memd {
  [System.IO.File]::WriteAllText($StopSentinelPath, (Get-Date).ToString('o'), $Utf8NoBom)
  $sup = Get-TrackedProcess -File $SupervisorPidPath -NamePattern 'powershell*'
  if ($sup) {
    Stop-Process -Id $sup.Id -Force -ErrorAction SilentlyContinue
  }
  $proc = Get-TrackedProcess -File $PidPath -NamePattern 'node*'
  if ($proc) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300
    Write-Host "[memd] 已停止进程 (PID=$($proc.Id))" -ForegroundColor Yellow
  } else {
    Write-Host '[memd] 当前未检测到运行中的 memd 进程' -ForegroundColor DarkGray
  }
  foreach ($f in @($PidPath, $SupervisorPidPath)) {
    if (Test-Path $f) { Remove-Item $f -Force -ErrorAction SilentlyContinue }
  }
}

function Start-Memd {
  if (-not (Test-Path $VbsPath)) {
    throw "尚未安装后台自启启动器，请先运行 .\scripts\install-worker.ps1"
  }
  if (Test-Path $StopSentinelPath) { Remove-Item $StopSentinelPath -Force -ErrorAction SilentlyContinue }
  $cfg = Get-MemdConfig
  $port = if ($cfg -and $cfg.port) { [int]$cfg.port } else { 7799 }
  & wscript.exe //B "$VbsPath"
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $st = Invoke-RestMethod -Uri "http://127.0.0.1:$port/local/status" -TimeoutSec 2
      Write-Host "[memd] 已静默启动 (machineId=$($st.machineId), port=$port, masterOnline=$($st.masterOnline))" -ForegroundColor Green
      return
    } catch {}
  }
  throw "启动超时，请运行 .\scripts\worker-ctl.ps1 logs 检查错误日志"
}

switch ($Action) {
  'status' {
    $cfg = Get-MemdConfig
    $proc = Get-TrackedProcess -File $PidPath -NamePattern 'node*'
    $sup = Get-TrackedProcess -File $SupervisorPidPath -NamePattern 'powershell*'
    $port = if ($cfg -and $cfg.port) { [int]$cfg.port } else { 7799 }
    $task = Get-ScheduledTask -TaskName 'LanMemoryDaemon' -ErrorAction SilentlyContinue
    $startupExists = Test-Path $StartupVbs

    Write-Host "进程状态:   $(if ($proc) { "RUNNING (PID=$($proc.Id))" } else { 'STOPPED' })"
    Write-Host "守护监督器: $(if ($sup) { "ACTIVE (PID=$($sup.Id))" } else { 'INACTIVE' })"
    Write-Host "开机自启:   $(if ($task) { "计划任务 LanMemoryDaemon ($($task.State))" } elseif ($startupExists) { "Startup 启动项" } else { '未安装' })"
    if ($cfg) {
      Write-Host "配置设备:   $($cfg.machineId) -> $($cfg.masterUrl) (本地端口 $port)"
    }
    try {
      $st = Invoke-RestMethod -Uri "http://127.0.0.1:$port/local/status" -TimeoutSec 2
      Write-Host "实时接口:   OK (masterOnline=$($st.masterOnline), revision=$($st.currentRevision), outboxDepth=$($st.outboxDepth), dlq=$($st.deadLetterCount))" -ForegroundColor Green
    } catch {
      Write-Host '实时接口:   未响应' -ForegroundColor Red
    }
  }
  'start' {
    Start-Memd
  }
  'stop' {
    Stop-Memd
  }
  'restart' {
    Stop-Memd
    Start-Memd
  }
  'logs' {
    if (Test-Path $LogFile) {
      Write-Host "=== $LogFile (最近 40 行) ===" -ForegroundColor Cyan
      Get-Content $LogFile -Tail 40 -Encoding UTF8
    } else {
      Write-Host "暂无日志文件: $LogFile"
    }
    if ((Test-Path $ErrLogFile) -and ((Get-Item $ErrLogFile).Length -gt 0)) {
      Write-Host "=== $ErrLogFile (最近 20 行) ===" -ForegroundColor Yellow
      Get-Content $ErrLogFile -Tail 20 -Encoding UTF8
    }
  }
  'uninstall' {
    Stop-Memd
    $task = Get-ScheduledTask -TaskName 'LanMemoryDaemon' -ErrorAction SilentlyContinue
    if ($task) {
      Unregister-ScheduledTask -TaskName 'LanMemoryDaemon' -Confirm:$false
      Write-Host '[memd] 已移除计划任务 LanMemoryDaemon' -ForegroundColor Yellow
    }
    if (Test-Path $StartupVbs) {
      Remove-Item $StartupVbs -Force -ErrorAction SilentlyContinue
      Write-Host "[memd] 已移除 Startup 启动项 $StartupVbs" -ForegroundColor Yellow
    }
    Write-Host "[memd] 开机自启已卸载（本地配置与缓存数据保留在 $StateDir）" -ForegroundColor Green
  }
}
