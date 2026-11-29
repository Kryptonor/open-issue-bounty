$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$tools = Join-Path $root '.tools'
New-Item -ItemType Directory -Force -Path $tools | Out-Null
$archive = Join-Path $tools 'node.zip'
$checksums = Join-Path $tools 'SHASUMS256.txt'
$base = 'https://nodejs.org/dist/v24.13.1'
Invoke-WebRequest "$base/node-v24.13.1-win-x64.zip" -OutFile $archive
Invoke-WebRequest "$base/SHASUMS256.txt" -OutFile $checksums
$line = Get-Content $checksums | Where-Object { $_ -match '  node-v24.13.1-win-x64.zip$' }
$expected = ($line -split '\s+')[0]
if (-not $expected -or (Get-FileHash $archive -Algorithm SHA256).Hash -ne $expected) { throw 'Node 发行包 SHA-256 不匹配' }
Expand-Archive -LiteralPath $archive -DestinationPath $tools -Force
Write-Host '安装完成；请运行 . .\scripts\use-node.ps1'
