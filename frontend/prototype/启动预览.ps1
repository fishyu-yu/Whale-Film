$ErrorActionPreference = 'Stop'
$previewUrl = 'http://127.0.0.1:4321/'
$previewScript = Join-Path $PSScriptRoot 'server.mjs'
try {
    $existingPreview = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 2
    if ($existingPreview.Content.Contains('映集')) {
        Write-Output "预览已在运行：$previewUrl"
        exit 0
    }
    throw '端口 4321 正被其他网站使用。'
} catch {
    if ($_.Exception.Message -like '端口 4321*') { throw }
}
$nodeExecutable = (Get-Command node -ErrorAction Stop).Source
$previewProcess = Start-Process -FilePath $nodeExecutable -ArgumentList ('"' + $previewScript + '"') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $PSScriptRoot 'preview.stdout.log') -RedirectStandardError (Join-Path $PSScriptRoot 'preview.stderr.log')
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Milliseconds 200
    try {
        $previewResponse = Invoke-WebRequest -Uri $previewUrl -TimeoutSec 1
        if ($previewResponse.StatusCode -eq 200 -and $previewResponse.Content.Contains('映集')) {
            Write-Output "预览已启动：$previewUrl（进程 $($previewProcess.Id)）"
            exit 0
        }
    } catch {}
}
throw '预览未能启动，请查看 preview.stderr.log。'
