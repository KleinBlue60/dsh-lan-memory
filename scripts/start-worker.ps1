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

if ([string]::IsNullOrWhiteSpace($MachineId)) {
  if ($Saved.ContainsKey('machineId') -and -not [string]::IsNullOrWhiteSpace($Saved['machineId'])) {
    $MachineId = [string]$Saved['machineId']
  } else {
    $safeHost = ($env:COMPUTERNAME -replace '[^a-zA-Z0-9_-]', '-').ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($safeHost)) { $safeHost = 'worker' }
    $MachineId = "m_$safeHost"
  }
}

if ([string]::IsNullOrWhiteSpace($MasterUrl)) {
  if ($Saved.ContainsKey('masterUrl') -and -not [string]::IsNullOrWhiteSpace($Saved['masterUrl'])) {
    $MasterUrl = [string]$Saved['masterUrl']
  } else {
    throw '首次启动必须指定 -MasterUrl，例如: .\scripts\start-worker.ps1 -MasterUrl http://<NAS_IP>:7788 -PairCode PAIR-XXXXXXXX'
  }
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
  Write-Host '[memd] 未发现编译产物，正在编译 worker-daemon...' -ForegroundColor Cyan
  foreach ($p in @('protocol', 'core-kernel', 'worker-daemon')) {
    & node (Join-Path $RepoRoot 'node_modules\typescript\bin\tsc') -p (Join-Path $RepoRoot "packages\$p\tsconfig.json")
    if ($LASTEXITCODE -ne 0) { throw "编译 packages/$p 失败" }
  }
}

$NodeExe = (Get-Command node -ErrorAction Stop).Source
$InitialProbeUrl = "http://127.0.0.1:$Port"
try {
  $uri = [Uri]$MasterUrl
  $hostName = $uri.Host
  if ($hostName -ne '127.0.0.1' -and $hostName -ne 'localhost' -and $hostName -ne '::1') {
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
    if ($ips.Count -gt 0) {
      $picked = $null
      if ($parts.Count -eq 4) {
        $p24 = "$($parts[0]).$($parts[1]).$($parts[2])."
        $picked = $ips | Where-Object { $_.StartsWith($p24) } | Select-Object -First 1
        if (-not $picked) {
          $p16 = "$($parts[0]).$($parts[1])."
          $picked = $ips | Where-Object { $_.StartsWith($p16) } | Select-Object -First 1
        }
      }
      if (-not $picked) { $picked = $ips[0] }
      if ($picked) { $InitialProbeUrl = "http://${picked}:${ProbePort}" }
    }
  }
} catch {}

if ([string]::IsNullOrWhiteSpace($DeviceToken) -or -not [string]::IsNullOrWhiteSpace($PairCode)) {
  if ([string]::IsNullOrWhiteSpace($PairCode)) {
    throw '尚未保存设备 Token，首次运行请传入 -PairCode PAIR-XXXXXXXX'
  }
  Write-Host "[memd] 正在向 Master ($MasterUrl) 注册配对设备 $MachineId ..." -ForegroundColor Cyan
  $RedeemBody = @{
    protocolVersion = '1.0'
    pairingCode     = $PairCode
    machineId       = $MachineId
    role            = 'worker'
    probeUrl        = $InitialProbeUrl
  } | ConvertTo-Json

  $RedeemResp = Invoke-RestMethod -Method Post -Uri "$($MasterUrl.TrimEnd('/'))/api/pair/redeem" -ContentType 'application/json' -Body $RedeemBody
  $DeviceToken = $RedeemResp.token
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
[System.IO.File]::WriteAllText($ConfigPath, (($ToSave | ConvertTo-Json -Depth 4) + "`n"), $Utf8NoBom)

$env:MEMD_MACHINE_ID = $MachineId
$env:MEMD_MASTER_URL = $MasterUrl
$env:MEMD_DEVICE_TOKEN = $DeviceToken
$env:MEMD_PORT = "$Port"
$env:MEMD_PROBE_PORT = "$ProbePort"
$env:MEMD_DATA_DIR = Join-Path $StateDir "data\$MachineId"
$env:MEMD_LOCAL_ONLY_PATTERNS = $LocalOnlyPatterns
$env:MEMD_ANTIGRAVITY_SKILLS_DIR = $AntigravitySkillsDir

Write-Host "[memd] 凭证已保存至 $ConfigPath (UTF-8 无 BOM)" -ForegroundColor Green
Write-Host "[memd] 正在前台启动本地守护进程 ($MachineId -> $MasterUrl, 本地端口 $Port)..." -ForegroundColor Cyan
& node $CliJs
