param(
  [string]$PluginDir = '',
  [int]$MemdPort = 7799
)

$ErrorActionPreference = 'Stop'
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Write-Utf8NoBom {
  param([string]$FilePath, [string]$Text)
  [System.IO.File]::WriteAllText($FilePath, $Text, $Utf8NoBom)
}

if ([string]::IsNullOrWhiteSpace($PluginDir)) {
  $PluginDir = Join-Path $HOME '.gemini\config\plugins\lan-memory'
}

# Respect custom port in ~/.lan-memory/worker.json when -MemdPort was not explicitly passed
$StateDir = Join-Path $HOME '.lan-memory'
$WorkerCfgPath = Join-Path $StateDir 'worker.json'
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

$HookCliJs = Join-Path $RepoRoot 'packages\plugin-antigravity\dist\hook-cli.js'
$WorkerCliJs = Join-Path $RepoRoot 'packages\worker-daemon\dist\cli.js'

if (-not (Test-Path $HookCliJs) -or -not (Test-Path $WorkerCliJs)) {
  Write-Host '[Antigravity] 未发现完整编译产物，尝试编译所需包...' -ForegroundColor Cyan
  $tscJs = Join-Path $RepoRoot 'node_modules\typescript\bin\tsc'
  if (-not (Test-Path $tscJs)) {
    throw "缺少编译产物：$HookCliJs 或 $WorkerCliJs"
  }
  foreach ($p in @('protocol', 'core-kernel', 'worker-daemon', 'plugin-antigravity')) {
    & node $tscJs -p (Join-Path $RepoRoot "packages\$p\tsconfig.json")
    if ($LASTEXITCODE -ne 0) { throw "编译 packages/$p 失败" }
  }
}

$NodeExe = (Get-Command node -ErrorAction Stop).Source

$SkillsDir = Join-Path $PluginDir 'skills'
$RulesDir = Join-Path $PluginDir 'rules'
New-Item -ItemType Directory -Force -Path $PluginDir, $SkillsDir, $RulesDir | Out-Null

# 1. plugin.json (UTF-8 without BOM)
$PluginJson = (@{ name = 'lan-memory' } | ConvertTo-Json) + "`n"
Write-Utf8NoBom -FilePath (Join-Path $PluginDir 'plugin.json') -Text $PluginJson

# 2. hooks.json: Windows `cmd.exe /c` strips first & last quotes when a command starts with `"`,
# so prefixing with `set "MEMD_PORT=..." && call "<node>" "<hook-cli>"` guarantees exit 0 under cmd /c
# and passes the configured MemdPort cleanly!
$HookCmd = ('set "MEMD_PORT={0}" && call "{1}" "{2}"' -f $MemdPort, $NodeExe, $HookCliJs)
$HooksObj = [ordered]@{
  'lan-memory-lifecycle' = [ordered]@{
    SessionStart = @(
      @{ type = 'command'; command = $HookCmd; timeout = 2 }
    )
    PreInvocation = @(
      @{ type = 'command'; command = $HookCmd; timeout = 2 }
    )
    Stop = @(
      @{ type = 'command'; command = $HookCmd; timeout = 2 }
    )
  }
}
Write-Utf8NoBom -FilePath (Join-Path $PluginDir 'hooks.json') -Text (($HooksObj | ConvertTo-Json -Depth 6) + "`n")

# 3. mcp_config.json (UTF-8 without BOM; connects to live memd via MEMD_PORT)
$McpObj = [ordered]@{
  mcpServers = [ordered]@{
    'lan-memory' = [ordered]@{
      command = $NodeExe
      args    = @($WorkerCliJs, 'mcp')
      env     = @{
        MEMD_PORT = "$MemdPort"
      }
    }
  }
}
Write-Utf8NoBom -FilePath (Join-Path $PluginDir 'mcp_config.json') -Text (($McpObj | ConvertTo-Json -Depth 6) + "`n")

# 4. rules/AGENTS.md (includes /learn -> NAS consolidation guidance)
$RulesSrc = Join-Path $RepoRoot 'packages\plugin-antigravity\antigravity-bundle\rules\AGENTS.md'
if (Test-Path $RulesSrc) {
  $RulesText = (Get-Content $RulesSrc -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
  Write-Utf8NoBom -FilePath (Join-Path $RulesDir 'AGENTS.md') -Text $RulesText
}

# 5. Update ~/.lan-memory/worker.json antigravitySkillsDir (UTF-8 without BOM)
if (Test-Path $WorkerCfgPath) {
  $rawText = (Get-Content $WorkerCfgPath -Raw -Encoding UTF8).TrimStart([char]0xFEFF)
  $rawCfg = $rawText | ConvertFrom-Json
  $rawCfg | Add-Member -NotePropertyName 'antigravitySkillsDir' -NotePropertyValue $SkillsDir -Force
  Write-Utf8NoBom -FilePath $WorkerCfgPath -Text (($rawCfg | ConvertTo-Json -Depth 4) + "`n")
  Write-Host "[Antigravity] 已将 memd 只读技能同步目录绑定至: $SkillsDir" -ForegroundColor Green
}

Write-Host ''
Write-Host '================ Antigravity 插件安装成功 ================' -ForegroundColor Green
Write-Host "插件安装目录: $PluginDir"
Write-Host "Hooks 入口:   $HookCliJs (MEMD_PORT=$MemdPort)"
Write-Host "MCP 服务入口: $WorkerCliJs mcp"
Write-Host "只读技能目录: $SkillsDir"
Write-Host ''
Write-Host '如 memd 已在后台运行，建议执行一次 .\scripts\worker-ctl.ps1 restart 使技能目录立即同步；'
Write-Host '然后新开一个 Antigravity 对话，即自动启用采集 + 4 级记忆检索 + 混合预取 + /learn 提交到 NAS！'
