param(
  [string]$DshHome = '',
  [string[]]$Profiles = @(),
  [int]$MemdPort = 7799,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

if ([string]::IsNullOrWhiteSpace($DshHome)) {
  if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) {
    $DshHome = $env:DSH_HOME
  } else {
    $DshHome = Join-Path $HOME '.dsh'
  }
}

# Respect custom port in ~/.lan-memory/worker.json when -MemdPort was not explicitly passed
$WorkerCfgPath = Join-Path (Join-Path $HOME '.lan-memory') 'worker.json'
if (-not $PSBoundParameters.ContainsKey('MemdPort') -and (Test-Path $WorkerCfgPath)) {
  try {
    $cfgRawText = (Get-Content $WorkerCfgPath -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
    $cfgObj = $cfgRawText | ConvertFrom-Json
    if ($cfgObj.port -and [int]$cfgObj.port -gt 0) {
      $MemdPort = [int]$cfgObj.port
    }
  } catch {
    # Keep default 7799
  }
}

$DshEntryJs = Join-Path $RepoRoot 'packages\plugin-dsh\dist\dsh-entry.js'
$WorkerDaemonJs = Join-Path $RepoRoot 'packages\worker-daemon\dist\daemon.js'
$PatchScriptJs = Join-Path $RepoRoot 'scripts\patch-dsh-config.mjs'

if (-not (Test-Path $PatchScriptJs)) {
  throw "缺少补丁脚本：$PatchScriptJs"
}

if (-not $Uninstall) {
  $needsBuild = (-not (Test-Path $DshEntryJs)) -or (-not (Test-Path $WorkerDaemonJs))
  if ($needsBuild) {
    $tscJs = Join-Path $RepoRoot 'node_modules\typescript\bin\tsc'
    if (-not (Test-Path $tscJs)) {
      throw "缺少编译产物：$DshEntryJs 或 $WorkerDaemonJs"
    }
    Write-Host '[DSH] 检测到未编译的产物，正在编译所需 TypeScript 包...' -ForegroundColor Cyan
    foreach ($p in @('protocol', 'core-kernel', 'worker-daemon', 'plugin-dsh')) {
      & node $tscJs -p (Join-Path $RepoRoot "packages\$p\tsconfig.json")
      if ($LASTEXITCODE -ne 0) { throw "编译 packages/$p 失败" }
    }
  }
}

$ProfilesRoot = Join-Path $DshHome 'profiles'
$TargetProfiles = @()

if ($Profiles.Count -gt 0) {
  $TargetProfiles = $Profiles
} else {
  if (Test-Path $ProfilesRoot) {
    $dirs = Get-ChildItem -Path $ProfilesRoot -Directory | Where-Object {
      (Test-Path (Join-Path $_.FullName 'package.json')) -or (Test-Path (Join-Path $_.FullName 'cordis.patch.yml'))
    }
    $names = @($dirs | ForEach-Object { $_.Name })
    $ordered = @()
    foreach ($pref in @('desktop', 'web')) {
      if ($names -contains $pref) { $ordered += $pref }
    }
    foreach ($n in $names) {
      if ($ordered -notcontains $n) { $ordered += $n }
    }
    $TargetProfiles = $ordered
  }
}

if ($TargetProfiles.Count -eq 0) {
  if ($Uninstall) {
    Write-Host "[DSH] 未在 $ProfilesRoot 找到任何 profile，无需卸载。" -ForegroundColor Yellow
    exit 0
  }
  Write-Host "[DSH] 未在 $ProfilesRoot 找到已初始化的 DeepSeek Harness profile。" -ForegroundColor Yellow
  Write-Host '请先启动一次 DeepSeek Harness 桌面端或运行 dsh CLI 完成初始化，或显式传入 -Profiles web 再重试。'
  exit 1
}

$MemdUrl = "http://127.0.0.1:$MemdPort"
$PatchedFiles = @()

foreach ($prof in $TargetProfiles) {
  $profDir = Join-Path $ProfilesRoot $prof
  if (-not (Test-Path $profDir)) {
    if ($Uninstall) { continue }
    New-Item -ItemType Directory -Force -Path $profDir | Out-Null
  }
  $patchFile = Join-Path $profDir 'cordis.patch.yml'
  $nodeArgs = @($PatchScriptJs, '--patch-file', $patchFile, '--memd-url', $MemdUrl)
  if ($Uninstall) {
    $nodeArgs += '--uninstall'
  } else {
    $nodeArgs += @('--entry-path', $DshEntryJs)
  }
  & node @nodeArgs
  if ($LASTEXITCODE -ne 0) {
    throw "修改 $patchFile 失败"
  }
  $PatchedFiles += $patchFile
}

if ($Uninstall) {
  Write-Host ''
  Write-Host '================ DeepSeek Harness 插件已卸载 ================' -ForegroundColor Yellow
  foreach ($f in $PatchedFiles) {
    Write-Host "已清理: $f"
  }
  Write-Host '如 DeepSeek Harness 正在运行，重启或等待热重载即可生效。'
  exit 0
}

# Check if running memd already exposes Wave 3 status fields & /local/memory/anchors; restart if older build
$WorkerCtlPs1 = Join-Path $RepoRoot 'scripts\worker-ctl.ps1'
try {
  $statusResp = Invoke-RestMethod -Uri "$MemdUrl/local/status" -TimeoutSec 2 -ErrorAction Stop
  if ($statusResp.machineId) {
    $needsRestart = ($null -eq $statusResp.PSObject.Properties['deadLetterCount']) -or ($null -eq $statusResp.PSObject.Properties['probeUrl'])
    if (-not $needsRestart) {
      try {
        $anchorsResp = Invoke-WebRequest -Uri "$MemdUrl/local/memory/anchors" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        if ($anchorsResp.StatusCode -ne 200) { $needsRestart = $true }
      } catch {
        $needsRestart = $true
      }
    }
    if ($needsRestart -and (Test-Path $WorkerCtlPs1)) {
      Write-Host '[DSH] 检测到后台 memd 尚未加载最新 /local/memory/* 接口，正在自动重启 memd...' -ForegroundColor Cyan
      & $WorkerCtlPs1 restart
    }
  }
} catch {
  Write-Host "[DSH] 提示：本机 memd ($MemdUrl) 当前未响应；如果尚未启动，请运行 .\scripts\worker-ctl.ps1 start" -ForegroundColor Yellow
}

Write-Host ''
Write-Host '================ DeepSeek Harness (dsh) 接入成功 ================' -ForegroundColor Green
Write-Host "DSH Home:     $DshHome"
Write-Host "已写入配置:   $($PatchedFiles -join ', ')"
Write-Host "插件入口:     $DshEntryJs"
Write-Host "本地记忆守护: $MemdUrl"
Write-Host ''
Write-Host '验证方式：'
Write-Host '  1) 启动（或重启）DeepSeek Harness，任意发送一条对话（如“你好，测试记忆采集”）。'
Write-Host '  2) 在对话中可观察到模型具备 memory_list_anchors / memory_scan_summaries / memory_load_curated / memory_propose_learning 等 6 个记忆工具。'
Write-Host '  3) 打开 NAS 控制台 http://<NAS_IP>:7788/ 查看事件流（agentType: dsh 或 learn）。'
