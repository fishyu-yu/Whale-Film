$ErrorActionPreference = 'Stop'
$previewUrl = 'http://127.0.0.1:4321/'
$previewScript = Join-Path $PSScriptRoot 'dist\server.js'
try {
    $existingPreview = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 2 -UseBasicParsing
    if ($existingPreview.Content -match '/app\.js\?v=') {
        Write-Output "预览已在运行：$previewUrl"
        exit 0
    }
    throw '端口 4321 正被其他网站使用。'
} catch {
    if ($_.Exception.Message -like '端口 4321*') { throw }
}
$nodeExecutable = (Get-Command node -ErrorAction Stop).Source
$localEnvironment = Join-Path $PSScriptRoot '.local-postgres\app.env'
if (-not $env:DATABASE_URL -and -not (Test-Path -LiteralPath $localEnvironment)) {
    throw '请先配置 DATABASE_URL，或执行 node scripts/dev-postgres.mjs 创建本地开发数据库，再完成数据库迁移。'
}
if (-not $env:DATABASE_URL -and (Test-Path -LiteralPath $localEnvironment)) {
    & $nodeExecutable (Join-Path $PSScriptRoot 'scripts\dev-postgres.mjs')
    if ($LASTEXITCODE -ne 0) { throw '本地 PostgreSQL 启动失败，请检查输出。' }
}
$previewArguments = @()
if (Test-Path -LiteralPath $localEnvironment) { $previewArguments += ('--env-file="' + $localEnvironment + '"') }
$previewArguments += ('"' + $previewScript + '"')
$previewProcess = Start-Process -FilePath $nodeExecutable -ArgumentList $previewArguments -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $PSScriptRoot 'preview.stdout.log') -RedirectStandardError (Join-Path $PSScriptRoot 'preview.stderr.log')
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Milliseconds 200
    try {
        $previewResponse = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 1 -UseBasicParsing
        if ($previewResponse.StatusCode -eq 200 -and $previewResponse.Content -match '/app\.js\?v=') {
            Write-Output "预览已启动：$previewUrl（进程 $($previewProcess.Id)）"
            exit 0
        }
    } catch {}
}
throw '预览未能启动，请查看 preview.stderr.log。'
