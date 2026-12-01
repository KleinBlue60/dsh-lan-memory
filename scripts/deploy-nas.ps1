param(
  [string]$SshAlias = '',
  [string]$NasHost = '',
  [string]$NasUser = '',
  [int]$NasPort = 0,
  [string]$IdentityFile = '',
  [switch]$AllowPasswordFallback,
  [string]$RemoteAppDir = '/volume1/docker/lan-memory-app',
  [string]$NvmeDataDir = '/volume2/docker/lan-memory/nvme',
  [string]$HddDataDir = '/volume1/docker/lan-memory/data',
  [string]$AdminToken = '',
  [string]$NodeImage = 'node:22-slim',
  [string]$TeacherApiBaseUrl = '',
  [string]$TeacherApiKey = '',
  [string]$TeacherModel = 'gpt-4o-mini',
  [int]$SleepCronHour = 2,
  [ValidateSet('manual', 'tiered', 'full_auto')]
  [string]$PublishAutoMode = 'tiered',
  [string]$TimeZone = 'Asia/Shanghai'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Expand-HomePath {
  param([string]$RawPath)
  if ([string]::IsNullOrWhiteSpace($RawPath)) { return '' }
  $p = $RawPath.Trim().Trim('"').Trim("'")
  if ($p -eq '~') { return $HOME }
  if ($p.StartsWith('~/') -or $p.StartsWith('~\')) {
    return (Join-Path $HOME ($p.Substring(2) -replace '/', '\'))
  }
  return $p
}

function Find-IdentityFromSshConfig {
  param(
    [string]$TargetHost,
    [string]$TargetUser,
    [int]$TargetPort
  )
  $cfgPath = Join-Path $HOME '.ssh\config'
  if (-not (Test-Path $cfgPath)) { return $null }

  $lines = Get-Content -Path $cfgPath -Encoding UTF8
  $blocks = @()
  $cur = $null
  foreach ($rawLine in $lines) {
    $line = ($rawLine -replace '#.*$', '').Trim()
    if (-not $line) { continue }
    if ($line -match '^(?i)Host\s+(.+)$') {
      if ($cur) { $blocks += $cur }
      $cur = [ordered]@{
        Aliases       = ($Matches[1].Trim() -split '\s+')
        HostName      = ''
        User          = ''
        Port          = 0
        IdentityFiles = @()
      }
      continue
    }
    if (-not $cur) { continue }
    if ($line -match '^(?i)HostName\s+(.+)$') { $cur.HostName = $Matches[1].Trim() }
    elseif ($line -match '^(?i)User\s+(.+)$') { $cur.User = $Matches[1].Trim() }
    elseif ($line -match '^(?i)Port\s+(\d+)$') { $cur.Port = [int]$Matches[1] }
    elseif ($line -match '^(?i)IdentityFile\s+(.+)$') { $cur.IdentityFiles += (Expand-HomePath $Matches[1]) }
  }
  if ($cur) { $blocks += $cur }

  foreach ($b in $blocks) {
    if ($b.HostName -ne $TargetHost) { continue }
    if ($TargetUser -and $b.User -and ($b.User -ne $TargetUser)) { continue }
    if ($TargetPort -gt 0 -and $b.Port -gt 0 -and ($b.Port -ne $TargetPort)) { continue }
    foreach ($kf in $b.IdentityFiles) {
      if ($kf -and (Test-Path $kf)) {
        return [ordered]@{
          Alias        = ($b.Aliases | Select-Object -First 1)
          IdentityFile = $kf
          Port         = $b.Port
          User         = $b.User
        }
      }
    }
  }
  return $null
}

# Resolve SSH target & public-key identity
$UsingAlias = -not [string]::IsNullOrWhiteSpace($SshAlias)
$ResolvedKey = ''
$SshTarget = ''
$HealthHost = $NasHost.Trim()
$EffectivePort = if ($NasPort -gt 0) { $NasPort } else { 22 }

if (-not [string]::IsNullOrWhiteSpace($IdentityFile)) {
  $ResolvedKey = Expand-HomePath $IdentityFile
  if (-not (Test-Path $ResolvedKey)) {
    throw "指定的 SSH 私钥文件不存在：$ResolvedKey"
  }
}

if ($UsingAlias) {
  $SshTarget = $SshAlias.Trim()
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $sshGOut = & ssh -T -G $SshTarget 2>$null
    $sshGRc = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($sshGRc -eq 0 -and $sshGOut) {
    $cfgHostName = ''
    $cfgIdentityFiles = @()
    foreach ($gl in $sshGOut) {
      if ($gl -match '^hostname\s+(.+)$') { $cfgHostName = $Matches[1].Trim() }
      elseif ($gl -match '^identityfile\s+(.+)$') { $cfgIdentityFiles += (Expand-HomePath $Matches[1]) }
    }
    if ([string]::IsNullOrWhiteSpace($HealthHost) -and $cfgHostName) {
      $HealthHost = $cfgHostName
    }
    if (-not $ResolvedKey) {
      foreach ($cand in $cfgIdentityFiles) {
        if ($cand -and (Test-Path $cand)) {
          $ResolvedKey = $cand
          break
        }
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($HealthHost)) {
    $HealthHost = $SshTarget
  }
} else {
  if ([string]::IsNullOrWhiteSpace($NasHost)) {
    throw '请传入 -SshAlias（例如 -SshAlias nas）或 -NasHost 与 -NasUser（例如 -NasHost 192.168.1.100 -NasPort 22 -NasUser "your-user"）。'
  }
  $cfgMatch = Find-IdentityFromSshConfig -TargetHost $NasHost.Trim() -TargetUser $NasUser.Trim() -TargetPort $NasPort
  if ([string]::IsNullOrWhiteSpace($NasUser) -and $cfgMatch -and $cfgMatch.User) {
    $NasUser = $cfgMatch.User
  }
  if ($NasPort -le 0 -and $cfgMatch -and $cfgMatch.Port -gt 0) {
    $EffectivePort = $cfgMatch.Port
  }
  if ([string]::IsNullOrWhiteSpace($NasUser)) {
    throw '请传入 -NasUser（或直接传入已在 ~/.ssh/config 中配置好的 -SshAlias nas）。'
  }
  $SshTarget = "${NasUser}@${NasHost}"
  if (-not $ResolvedKey) {
    if ($cfgMatch -and $cfgMatch.IdentityFile) {
      $ResolvedKey = $cfgMatch.IdentityFile
    } else {
      foreach ($name in @('id_ed25519_nas', 'id_ed25519', 'id_ecdsa', 'id_rsa')) {
        $cand = Join-Path $HOME ".ssh\$name"
        if (Test-Path $cand) {
          $ResolvedKey = $cand
          break
        }
      }
    }
  }
}

if (-not $ResolvedKey -and -not $AllowPasswordFallback) {
  throw @"
未在本机 ~/.ssh 中找到可用 SSH 私钥，已中止（默认启用公钥认证上传）。
请先生成并上传公钥到 NAS，例如：
  ssh-keygen -t ed25519 -f "`$HOME\.ssh\id_ed25519_nas" -N ""
  type "`$HOME\.ssh\id_ed25519_nas.pub" | ssh -p $EffectivePort "$SshTarget" "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
如临时需要密码登录，可追加 -AllowPasswordFallback 参数。
"@
}

# Build unified SSH args (public-key auth enforced by default)
$SshCommonArgs = @()
if ($UsingAlias) {
  if ($NasPort -gt 0) {
    $SshCommonArgs += @('-p', "$NasPort")
  }
  if (-not [string]::IsNullOrWhiteSpace($IdentityFile)) {
    $SshCommonArgs += @('-i', $ResolvedKey, '-o', 'IdentitiesOnly=yes')
  }
} else {
  $SshCommonArgs += @('-p', "$EffectivePort")
  if ($ResolvedKey) {
    $SshCommonArgs += @('-i', $ResolvedKey, '-o', 'IdentitiesOnly=yes')
  }
}
$SshCommonArgs += @('-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=30')
if (-not $AllowPasswordFallback) {
  $SshCommonArgs += @(
    '-o', 'PreferredAuthentications=publickey',
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no'
  )
}

function Format-CmdArg {
  param([string]$Value)
  $escaped = $Value.Replace('%', '%%')
  if ($escaped -match '[\s"&|<>^()]') {
    return '"' + $escaped.Replace('"', '\"') + '"'
  }
  return $escaped
}

Write-Host "[SSH] 目标: $SshTarget | 认证方式: $(if ($AllowPasswordFallback) { '公钥优先（允许密码回退）' } else { '纯公钥免密 (publickey)' }) | 密钥: $(if ($ResolvedKey) { $ResolvedKey } else { 'ssh-config/agent' })" -ForegroundColor DarkCyan

Write-Host '[1/5] 编译全部 TypeScript 包...' -ForegroundColor Cyan
$pkgs = @('protocol', 'core-kernel', 'master', 'worker-daemon', 'plugin-dsh', 'plugin-antigravity', 'plugin-sleep-distiller')
foreach ($p in $pkgs) {
  & node (Join-Path $RepoRoot 'node_modules\typescript\bin\tsc') -p (Join-Path $RepoRoot "packages\$p\tsconfig.json")
  if ($LASTEXITCODE -ne 0) { throw "编译 packages/$p 失败" }
}

Write-Host '[2/5] 构建零外网依赖 NAS 部署包 (deploy/nas-bundle)...' -ForegroundColor Cyan
& node (Join-Path $RepoRoot 'scripts\build-nas-bundle.mjs')
if ($LASTEXITCODE -ne 0) { throw 'build-nas-bundle 失败' }

$BundleDir = Join-Path $RepoRoot 'deploy\nas-bundle'
$TarPath = Join-Path $env:TEMP 'lan-memory-nas-bundle.tar.gz'
if (Test-Path $TarPath) { Remove-Item $TarPath -Force }

& tar -czf $TarPath -C $BundleDir .
if ($LASTEXITCODE -ne 0) { throw 'tar 打包失败' }

$ExplicitAdminToken = -not [string]::IsNullOrWhiteSpace($AdminToken)
$FallbackToken = $AdminToken
if (-not $ExplicitAdminToken) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $FallbackToken = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

try {
  $EnvTemplate = @"
TZ=$TimeZone
NODE_IMAGE=$NodeImage
MASTER_ID=nas-dxp4800-plus
MASTER_PORT=7788
MASTER_ADMIN_TOKEN=__EFFECTIVE_ADMIN_TOKEN__
NVME_DATA_DIR=$NvmeDataDir
HDD_DATA_DIR=$HddDataDir
TEACHER_API_BASE_URL=$TeacherApiBaseUrl
TEACHER_API_KEY=$TeacherApiKey
TEACHER_MODEL=$TeacherModel
DAILY_MAX_TEACHER_USD=0.50
DAILY_MAX_TEACHER_TOKENS=200000
SLEEP_CRON_HOUR=$SleepCronHour
SLEEP_FLUSH_WAIT_MS=15000
PUBLISH_AUTO_MODE=$PublishAutoMode
"@ -replace "`r`n", "`n"

  $EnvB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($EnvTemplate))
  $FallbackTokenB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($FallbackToken))
  $ExplicitFlag = if ($ExplicitAdminToken) { '1' } else { '0' }

  $RemoteTemplate = @'
set -e
TAR_TMP="/tmp/lan-memory-nas-bundle.tar.gz"
trap 'rm -f /tmp/deploy-lan-memory.sh' EXIT

if mkdir -p '__REMOTE_APP_DIR__' 2>/dev/null; then
  :
elif sudo -n mkdir -p '__REMOTE_APP_DIR__' 2>/dev/null && sudo -n chown -R "$(id -u):$(id -g)" '__REMOTE_APP_DIR__' 2>/dev/null; then
  :
else
  exit 42
fi

cd '__REMOTE_APP_DIR__'

EFFECTIVE_TOKEN=$(echo '__FALLBACK_TOKEN_B64__' | base64 -d)
TOKEN_SOURCE='generated'
if [ '__EXPLICIT_FLAG__' = '1' ]; then
  TOKEN_SOURCE='explicit'
elif [ -f .env ]; then
  EXISTING_TOKEN=$(grep -E '^MASTER_ADMIN_TOKEN=' .env | head -n1 | cut -d= -f2- | tr -d '\r')
  if [ -n "$EXISTING_TOKEN" ] && [ "$EXISTING_TOKEN" != 'change-me-admin-token' ] && [ "$EXISTING_TOKEN" != 'dev-admin-token' ]; then
    EFFECTIVE_TOKEN="$EXISTING_TOKEN"
    TOKEN_SOURCE='preserved'
  fi
fi

# Clean stale packages & node_modules before extracting new bundle
if rm -rf packages node_modules 2>/dev/null; then
  :
elif sudo -n rm -rf packages node_modules 2>/dev/null; then
  :
else
  exit 42
fi

tar -xzf "$TAR_TMP"

if mkdir -p '__NVME_DIR__' '__HDD_DIR__/raw' '__HDD_DIR__/staging' '__HDD_DIR__/published' 2>/dev/null; then
  :
elif sudo -n mkdir -p '__NVME_DIR__' '__HDD_DIR__/raw' '__HDD_DIR__/staging' '__HDD_DIR__/published' 2>/dev/null; then
  :
else
  exit 42
fi

echo '__ENV_B64__' | base64 -d | while IFS= read -r line || [ -n "$line" ]; do
  if [ "$line" = 'MASTER_ADMIN_TOKEN=__EFFECTIVE_ADMIN_TOKEN__' ]; then
    printf 'MASTER_ADMIN_TOKEN=%s\n' "$EFFECTIVE_TOKEN"
  else
    printf '%s\n' "$line"
  fi
done > .env
echo "[deploy-nas] MASTER_ADMIN_TOKEN mode: ${TOKEN_SOURCE}"

rm -f "$TAR_TMP"

if docker info >/dev/null 2>&1; then
  SUDO=""
elif sudo -n docker info >/dev/null 2>&1; then
  SUDO="sudo -n"
else
  exit 43
fi

if $SUDO docker compose version >/dev/null 2>&1; then
  $SUDO docker compose up -d --build
else
  $SUDO docker-compose up -d --build
fi
'@
  $RemoteCmd = $RemoteTemplate.
    Replace('__REMOTE_APP_DIR__', $RemoteAppDir).
    Replace('__NVME_DIR__', $NvmeDataDir).
    Replace('__HDD_DIR__', $HddDataDir).
    Replace('__ENV_B64__', $EnvB64).
    Replace('__FALLBACK_TOKEN_B64__', $FallbackTokenB64).
    Replace('__EXPLICIT_FLAG__', $ExplicitFlag) -replace "`r`n", "`n"

  $RemoteCmdB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($RemoteCmd))

  Write-Host '[3/5] 使用 SSH 公钥免密上传部署包并解压同步配置...' -ForegroundColor Cyan
  $SingleShotRemote = "sh -c 'cat >/tmp/lan-memory-nas-bundle.tar.gz && echo $RemoteCmdB64 | base64 -d >/tmp/deploy-lan-memory.sh && bash /tmp/deploy-lan-memory.sh'"
  $CmdBatchPath = Join-Path $env:TEMP 'lan-memory-ssh-oneshot.cmd'
  $SshCmdParts = @('ssh', '-T') + ($SshCommonArgs | ForEach-Object { Format-CmdArg $_ }) + @(
    (Format-CmdArg $SshTarget),
    ('"' + $SingleShotRemote + '"')
  )
  $SshCmdLine = ($SshCmdParts -join ' ') + ' < ' + (Format-CmdArg $TarPath)
  $BatchText = "@echo off`r`nchcp 65001 >nul`r`n$SshCmdLine`r`n"
  [System.IO.File]::WriteAllText($CmdBatchPath, $BatchText, [System.Text.UTF8Encoding]::new($false))
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & cmd.exe /d /c "`"$CmdBatchPath`""
    $SshRc = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
    Remove-Item $CmdBatchPath -Force -ErrorAction SilentlyContinue
  }

  if ($SshRc -eq 43) {
    Write-Host '[4/5] 部署包与配置已免密上传完成；远端 Docker 需要 sudo 提权启动（SSH 仍走公钥免密，仅需输入 1 次 sudo 密码）...' -ForegroundColor Yellow
    $ComposeCmd = "cd '$RemoteAppDir' && if sudo docker compose version >/dev/null 2>&1; then sudo docker compose up -d --build; else sudo docker-compose up -d --build; fi"
    $prevEap2 = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & ssh -t @SshCommonArgs $SshTarget $ComposeCmd
      $ComposeRc = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $prevEap2
    }
    if ($ComposeRc -ne 0) { throw 'NAS 端 Docker Compose 启动失败' }
  } elseif ($SshRc -eq 42) {
    Write-Host '[4/5] 远端目录操作与 Docker 需要 sudo 提权（SSH 仍走公钥免密，仅需输入 1 次 sudo 密码）...' -ForegroundColor Yellow
    $InteractiveCmd = @"
set -e
TAR_TMP="/tmp/lan-memory-nas-bundle.tar.gz"
trap 'rm -f /tmp/deploy-lan-memory.sh "`$TAR_TMP"' EXIT
mkdir -p '$RemoteAppDir' 2>/dev/null || (sudo mkdir -p '$RemoteAppDir' && sudo chown -R "`$(id -u):`$(id -g)" '$RemoteAppDir')
cd '$RemoteAppDir'
EFFECTIVE_TOKEN=`$(echo '$FallbackTokenB64' | base64 -d)
TOKEN_SOURCE='generated'
if [ '$ExplicitFlag' = '1' ]; then
  TOKEN_SOURCE='explicit'
elif [ -f .env ]; then
  EXISTING_TOKEN=`$(grep -E '^MASTER_ADMIN_TOKEN=' .env | head -n1 | cut -d= -f2- | tr -d '\r')
  if [ -n "`$EXISTING_TOKEN" ] && [ "`$EXISTING_TOKEN" != 'change-me-admin-token' ] && [ "`$EXISTING_TOKEN" != 'dev-admin-token' ]; then
    EFFECTIVE_TOKEN="`$EXISTING_TOKEN"
    TOKEN_SOURCE='preserved'
  fi
fi
if [ -f "`$TAR_TMP" ]; then
  rm -rf packages node_modules 2>/dev/null || sudo rm -rf packages node_modules
  tar -xzf "`$TAR_TMP"
fi
mkdir -p '$NvmeDataDir' '$HddDataDir/raw' '$HddDataDir/staging' '$HddDataDir/published' 2>/dev/null || sudo mkdir -p '$NvmeDataDir' '$HddDataDir/raw' '$HddDataDir/staging' '$HddDataDir/published'
echo '$EnvB64' | base64 -d | while IFS= read -r line || [ -n "`$line" ]; do
  if [ "`$line" = 'MASTER_ADMIN_TOKEN=__EFFECTIVE_ADMIN_TOKEN__' ]; then
    printf 'MASTER_ADMIN_TOKEN=%s\n' "`$EFFECTIVE_TOKEN"
  else
    printf '%s\n' "`$line"
  fi
done > .env
echo "[deploy-nas] MASTER_ADMIN_TOKEN mode: `${TOKEN_SOURCE}"
if docker info >/dev/null 2>&1; then SUDO=""; else SUDO="sudo"; fi
if `$SUDO docker compose version >/dev/null 2>&1; then `$SUDO docker compose up -d --build; else `$SUDO docker-compose up -d --build; fi
"@ -replace "`r`n", "`n"
    $InteractiveB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($InteractiveCmd))
    $LaunchCmd = ('echo {0} | base64 -d > /tmp/deploy-lan-memory.sh && bash /tmp/deploy-lan-memory.sh; RC=$?; rm -f /tmp/deploy-lan-memory.sh; exit $RC' -f $InteractiveB64)
    $prevEap3 = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & ssh -t @SshCommonArgs $SshTarget $LaunchCmd
      $InteractiveRc = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $prevEap3
    }
    if ($InteractiveRc -ne 0) { throw 'NAS 端 Docker Compose 启动失败' }
  } elseif ($SshRc -ne 0) {
    throw "NAS SSH 公钥上传与部署失败（退出码 $SshRc），请确认公钥已写入 NAS ~/.ssh/authorized_keys（可用 ssh $SshTarget 测试免密登录）"
  } else {
    Write-Host '[4/5] 远端免密上传、解压、配置保留与 Docker Compose 启动已全部完成（全程 0 密码）！' -ForegroundColor Green
  }
} finally {
  if (Test-Path $TarPath) {
    Remove-Item $TarPath -Force -ErrorAction SilentlyContinue
  }
}

Write-Host '[5/5] 探测 Master 健康状态...' -ForegroundColor Cyan
$Healthy = $false
for ($i = 0; $i -lt 15; $i++) {
  try {
    $resp = Invoke-RestMethod -Uri "http://${HealthHost}:7788/health" -TimeoutSec 3
    if ($resp.ok) {
      $Healthy = $true
      break
    }
  } catch {
    Start-Sleep -Seconds 2
  }
}

if (-not $Healthy) {
  throw "容器已启动，但 http://${HealthHost}:7788/health 暂未就绪，请 SSH 查看 docker logs lan-memory-master"
}

Write-Host ''
Write-Host '================ 部署成功 ================' -ForegroundColor Green
Write-Host "Web 控制台: http://${HealthHost}:7788/"
Write-Host "审核控制台: http://${HealthHost}:7788/review"
Write-Host "健康检查:   http://${HealthHost}:7788/health"
if (-not $ExplicitAdminToken) {
  Write-Host "若 NAS 为首次部署（无旧 .env），新生成的 Admin Token 为: $FallbackToken" -ForegroundColor Yellow
  Write-Host '若 NAS 已有旧 .env，本次部署已自动保留原有 MASTER_ADMIN_TOKEN。' -ForegroundColor Green
}
Write-Host ''
Write-Host '下一步（在本机生成配对码并安装后台守护进程 memd）：'
Write-Host "1) 打开 http://${HealthHost}:7788/ 输入 Admin Token 点击【生成设备配对码】"
Write-Host "2) 在本机运行：powershell -ExecutionPolicy Bypass -File .\scripts\install-worker.ps1 -MasterUrl http://${HealthHost}:7788 -PairCode PAIR-XXXXXXXX"
