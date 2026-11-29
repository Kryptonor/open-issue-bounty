# 点号引入以仅修改当前 PowerShell 会话的 PATH。
$nodeDir = Join-Path (Split-Path $PSScriptRoot -Parent) '.tools/node-v24.13.1-win-x64'
if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) { 
    throw '未找到项目 Node，请先运行 .\scripts\setup-node.ps1' 
}
$env:PATH = "$nodeDir;$env:PATH"
Write-Host "项目 Node: $(& (Join-Path $nodeDir 'node.exe') --version)"
