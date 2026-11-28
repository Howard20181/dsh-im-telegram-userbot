# Start the userbot daemon, exercise its HTTP API, then shut it down.
# Usage: pwsh -NoProfile -File scripts/smoke-daemon.ps1 [-ChatId -1001234567890] [-Limit 3]
param(
  [string]$Session = '.dev-session\user.session',
  [string]$EnvFile = 'C:\dev\repo\tgmcfbot\.env',
  [string]$ChatId = '',
  [int]$Limit = 3
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
$portFile = Join-Path $root '.dev-session\port.json'
$logFile = Join-Path $root '.dev-session\daemon.log'
$token = 'smoke-token'
Remove-Item $portFile, $logFile -ErrorAction SilentlyContinue

foreach ($line in Get-Content $EnvFile) {
  if ($line -match '^\s*TG_(API_ID|API_HASH)\s*=\s*(.+?)\s*$') {
    Set-Item -Path "env:DSH_TG_$($matches[1])" -Value $matches[2].Trim('"')
  }
}
$env:DSH_TG_SESSION = (Resolve-Path (Join-Path $root $Session)).Path
$env:DSH_TG_TOKEN = $token
$env:DSH_TG_PORT = '0'
$env:DSH_TG_PORT_FILE = $portFile
$env:DSH_TG_LOG_FILE = $logFile
$env:DSH_TG_MEDIA_DIR = Join-Path $root '.dev-session\media'

$process = Start-Process -FilePath $python -ArgumentList '-m', 'daemon.main' -WorkingDirectory $root `
  -PassThru -WindowStyle Hidden -RedirectStandardError (Join-Path $root '.dev-session\stderr.log')

$deadline = (Get-Date).AddSeconds(45)
while (-not (Test-Path $portFile)) {
  if ((Get-Date) -gt $deadline) { Get-Content $logFile -ErrorAction SilentlyContinue; throw 'daemon did not publish a port in 45s' }
  Start-Sleep -Milliseconds 300
}
$port = (Get-Content $portFile -Raw | ConvertFrom-Json).port
$base = "http://127.0.0.1:$port"
$headers = @{ Authorization = "Bearer $token" }
Write-Output "port=$port pid=$($process.Id)"

try {
  Write-Output '--- health'
  Invoke-RestMethod "$base/v1/health" -Headers $headers | ConvertTo-Json -Depth 6

  Write-Output '--- events (1s long poll)'
  Invoke-RestMethod "$base/v1/events?after=0&timeoutMs=1000" -Headers $headers | ConvertTo-Json -Depth 4

  if ($ChatId) {
    Write-Output "--- messages chat=$ChatId"
    Invoke-RestMethod "$base/v1/messages?chatId=$ChatId&limit=$Limit" -Headers $headers | ConvertTo-Json -Depth 6
    Write-Output "--- members chat=$ChatId"
    Invoke-RestMethod "$base/v1/members?chatId=$ChatId&limit=2" -Headers $headers | ConvertTo-Json -Depth 4
    Write-Output "--- permissions chat=$ChatId"
    Invoke-RestMethod "$base/v1/permissions?chatId=$ChatId" -Headers $headers | ConvertTo-Json -Depth 3
  }
} finally {
  Write-Output '--- shutdown'
  try { Invoke-RestMethod "$base/v1/shutdown" -Method Post -Headers $headers | Out-Null } catch { Write-Output "shutdown failed: $($_.Exception.Message)" }
  if (-not $process.WaitForExit(15000)) { Stop-Process -Id $process.Id -Force }
  Write-Output "exit=$($process.ExitCode)"
  Remove-Item $portFile -ErrorAction SilentlyContinue
}
