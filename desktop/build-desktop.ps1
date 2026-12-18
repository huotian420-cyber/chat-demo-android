# 打包脚本（Windows 便携版）：把 Electron 运行时 + 前端产物 + 搜索服务打到一个目录
# 用法：pwsh -File build-desktop.ps1 [-ElectronDir <path>] [-OutDir <path>] [-Zip]

param(
  [string]$ElectronDir = '',
  [string]$OutDir = '',
  [switch]$Zip
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$work = Split-Path -Parent $repo
if (-not $ElectronDir) {
  $ElectronDir = Join-Path $work 'toolchain\electron33'
}
if (-not $OutDir) {
  $OutDir = Join-Path $repo 'desktop\release\DeepSeekChat-win-x64'
}

if (-not (Test-Path (Join-Path $ElectronDir 'electron.exe'))) {
  throw "Electron runtime not found at $ElectronDir"
}

Write-Host "==> build renderer"
Push-Location $repo
try {
  $env:NODE_ENV = 'production'
  node .\node_modules\@rspack\cli\bin\rspack.js build -c rspack.config.ts
  if ($LASTEXITCODE -ne 0) { throw "rspack build failed" }
} finally {
  Pop-Location
}

Write-Host "==> copy electron runtime"
Remove-Item $OutDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
Copy-Item (Join-Path $ElectronDir '*') $OutDir -Recurse -Force
Remove-Item (Join-Path $OutDir 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
Rename-Item (Join-Path $OutDir 'electron.exe') 'DeepSeekChat.exe'

Write-Host "==> pack app.asar"
$appDir = Join-Path $repo 'desktop\app'
$stage = Join-Path $work 'desktop-stage'
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item (Join-Path $appDir 'main.mjs') $stage
Copy-Item (Join-Path $appDir 'preload.cjs') $stage
Copy-Item (Join-Path $appDir 'package.json') $stage
Copy-Item (Join-Path $appDir 'search-service.mjs') $stage
Copy-Item (Join-Path $appDir 'settings-store.mjs') $stage -ErrorAction SilentlyContinue
Copy-Item (Join-Path $appDir 'icon.png') $stage -ErrorAction SilentlyContinue
Copy-Item (Join-Path $appDir 'websearch') $stage -Recurse
Copy-Item (Join-Path $repo 'dist') (Join-Path $stage 'renderer') -Recurse

$asar = Join-Path $work 'node_modules\.bin\asar.cmd'
if (-not (Test-Path $asar)) {
  $asar = Join-Path $repo 'node_modules\.bin\asar.cmd'
}
if (Test-Path $asar) {
  & $asar pack $stage (Join-Path $OutDir 'resources\app.asar') | Out-Null
} else {
  # 没有 asar 工具时退化为目录形式（Electron 支持 resources\app 目录）
  $appOut = Join-Path $OutDir 'resources\app'
  Remove-Item $appOut -Recurse -Force -ErrorAction SilentlyContinue
  Copy-Item $stage $appOut -Recurse -Force
}

if ($Zip) {
  $zipPath = Join-Path $repo 'desktop\release\DeepSeekChat-win-x64.zip'
  Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
  Write-Host "==> zip"
  Compress-Archive -Path (Join-Path $OutDir '*') -DestinationPath $zipPath -CompressionLevel Optimal
  Write-Host "zip: $zipPath"
}

Write-Host "done: $OutDir"