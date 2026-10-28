$ErrorActionPreference = 'Stop'
$dist = Join-Path $PSScriptRoot 'dist'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '请先安装 Node.js 24 LTS。' }
if (-not $env:DATABASE_URL) { throw '请先配置 PostgreSQL DATABASE_URL。配置示例见 deploy/app.env.example。' }
Push-Location $dist
try {
    & npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) { throw '依赖安装失败。' }
    & node -e "import('./lib/postgres.mjs').then(async ({createDatabase})=>{const db=createDatabase();try{await db.query('SELECT version FROM schema_migrations WHERE version=1');console.log('PostgreSQL 连接与表结构检查通过');}finally{await db.close();}})"
    if ($LASTEXITCODE -ne 0) { throw '数据库未就绪。请用迁移账号执行 npm run db:migrate，再用业务账号启动。' }
} finally { Pop-Location }
Write-Output '依赖和数据库连接已检查。云端上线步骤、对象存储和 HTTPS 配置见 docs/postgres-migration.md。'
