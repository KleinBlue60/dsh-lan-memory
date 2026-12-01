param(
  [string]$MasterUrl = '',
  [string]$MemdUrl = '',
  [string]$AdminToken = $env:MASTER_ADMIN_TOKEN,
  [switch]$AllowWrite,
  [switch]$SkipMemd,
  [switch]$SkipMaster,
  [string]$JsonOut = ''
)

$ErrorActionPreference = 'Stop'
$RootDir = Resolve-Path (Join-Path $PSScriptRoot '..')
$ScriptPath = Join-Path $RootDir 'scripts\test\smoke-live.mjs'

if (-not (Test-Path $ScriptPath)) {
  throw "Missing script: $ScriptPath"
}

$argsList = @($ScriptPath)
if ($MasterUrl) { $argsList += @('--master-url', $MasterUrl) }
if ($MemdUrl) { $argsList += @('--memd-url', $MemdUrl) }
if ($AllowWrite) { $argsList += '--allow-write' }
if ($SkipMemd) { $argsList += '--skip-memd' }
if ($SkipMaster) { $argsList += '--skip-master' }
if ($JsonOut) { $argsList += @('--json-out', $JsonOut) }

# Pass AdminToken via environment variable rather than node.exe command-line arguments
$hasExplicitToken = $PSBoundParameters.ContainsKey('AdminToken')
$hadPrevToken = Test-Path Env:MASTER_ADMIN_TOKEN
$prevToken = $env:MASTER_ADMIN_TOKEN
$exitCode = 1
try {
  if ($hasExplicitToken) {
    $env:MASTER_ADMIN_TOKEN = $AdminToken
  }
  & node @argsList
  $exitCode = $LASTEXITCODE
} finally {
  if ($hasExplicitToken) {
    if ($hadPrevToken) {
      $env:MASTER_ADMIN_TOKEN = $prevToken
    } else {
      Remove-Item Env:MASTER_ADMIN_TOKEN -ErrorAction SilentlyContinue
    }
  }
}
exit $exitCode
