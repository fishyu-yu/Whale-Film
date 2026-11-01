$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$previewUrl = 'http://127.0.0.1:4321/'
$apiHealthUrl = 'http://127.0.0.1:4322/health/live'

try {
    $existing = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 2 -UseBasicParsing
    if ($existing.Content -match '/app\.js\?v=') {
        Write-Output "Preview already running: $previewUrl"
        exit 0
    }
    throw 'Port 4321 is used by another site.'
} catch {
    if ($_.Exception.Message -like 'Port 4321*') { throw }
}

$node = (Get-Command node -ErrorAction Stop).Source
$envFile = Join-Path $root '.local-postgres\app.env'
if (-not $env:DATABASE_URL -and -not (Test-Path -LiteralPath $envFile)) {
    throw 'Configure DATABASE_URL or run node scripts/dev-postgres.mjs first.'
}
if (-not $env:DATABASE_URL -and (Test-Path -LiteralPath $envFile)) {
    & $node (Join-Path $root 'scripts\dev-postgres.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Local PostgreSQL failed to start.' }
}

$started = @()

$apiRunning = $false
try {
    $health = Invoke-WebRequest -Uri $apiHealthUrl -TimeoutSec 1 -UseBasicParsing
    if ($health.StatusCode -eq 200) { $apiRunning = $true }
} catch {}

if (-not $apiRunning) {
    $env:PORT = '4322'
    $env:YINGJI_ASSETS_DIR = Join-Path $root 'frontend\assets'
    $apiArguments = @()
    if (Test-Path -LiteralPath $envFile) { $apiArguments += ('--env-file="' + $envFile + '"') }
    $apiArguments += ('"' + (Join-Path $root 'backend\server.js') + '"')
    $apiProcess = Start-Process -FilePath $node -ArgumentList $apiArguments -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'preview-api.stdout.log') -RedirectStandardError (Join-Path $root 'preview-api.stderr.log')
    $started += $apiProcess
}

$env:PORT = '4321'
$env:API_TARGET = 'http://127.0.0.1:4322'
$webProcess = Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $root 'frontend\serve.mjs') + '"') -WorkingDirectory (Join-Path $root 'frontend') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'preview-web.stdout.log') -RedirectStandardError (Join-Path $root 'preview-web.stderr.log')
$started += $webProcess

try {
    $apiReady = $apiRunning
    for ($attempt = 0; $attempt -lt 60 -and -not $apiReady; $attempt++) {
        Start-Sleep -Milliseconds 250
        try {
            $health = Invoke-WebRequest -Uri $apiHealthUrl -TimeoutSec 1 -UseBasicParsing
            if ($health.StatusCode -eq 200) { $apiReady = $true }
        } catch {}
    }
    if (-not $apiReady) { throw 'API did not start; see preview-api.stderr.log.' }

    $webReady = $false
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        Start-Sleep -Milliseconds 250
        try {
            $response = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 1 -UseBasicParsing
            if ($response.StatusCode -eq 200 -and $response.Content -match '/app\.js\?v=') { $webReady = $true; break }
        } catch {}
    }
    if (-not $webReady) { throw 'Frontend did not start; see preview-web.stderr.log.' }

    Write-Output "Preview started: $previewUrl (web 4321, API 4322)"
} catch {
    foreach ($process in $started) {
        if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
    }
    throw
}
