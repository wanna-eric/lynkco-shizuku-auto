<#
.SYNOPSIS
  从 Windows 一键部署「轻云签 CloudCheck」到本机 WSL2 Ubuntu 虚拟机（自动通过 Base64 传入脚本避免 CRLF 换行问题）。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\vm\setup_wsl_from_windows.ps1 -Preview
  powershell -ExecutionPolicy Bypass -File .\scripts\vm\setup_wsl_from_windows.ps1 -Distro Ubuntu -InstallDir /opt/cloudcheck
#>
[CmdletBinding()]
param(
    [string]$Distro = "Ubuntu",
    [string]$InstallDir = "/opt/cloudcheck",
    [string]$ServiceName = "cloudcheck",
    [int]$Port = 8100,
    [string]$PipIndexUrl = "https://mirrors.aliyun.com/pypi/simple/",
    [switch]$SkipSecretsInit,
    [switch]$Preview
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DriveLetter = $RepoRoot.Substring(0, 1).ToLowerInvariant()
$RelPath = ($RepoRoot.Substring(2) -replace "\\", "/")
$WslRepoPath = "/mnt/$DriveLetter$RelPath"
$InitSecretsVal = if ($SkipSecretsInit) { "0" } else { "1" }

$ShellScript = @"
set -euo pipefail
SOURCE_DIR='$WslRepoPath'
INSTALL_DIR='$InstallDir'
SERVICE_NAME='$ServiceName'
PORT='$Port'
PIP_INDEX_URL='$PipIndexUrl'
INIT_SECRETS='$InitSecretsVal'
DEFAULT_USER="`$(id -un)"
export INSTALL_DIR SOURCE_DIR SERVICE_NAME PORT PIP_INDEX_URL INIT_SECRETS
export SERVICE_USER="`$DEFAULT_USER"
bash "`$SOURCE_DIR/scripts/vm/setup_linux_vm.sh"
"@

$Normalized = $ShellScript -replace "`r", ""
$B64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Normalized))

if ($Preview) {
    Write-Host "[Preview] Distro       : $Distro"
    Write-Host "[Preview] Windows Repo : $RepoRoot"
    Write-Host "[Preview] WSL Repo     : $WslRepoPath"
    Write-Host "[Preview] Install Dir  : $InstallDir"
    Write-Host "[Preview] Service Name : $ServiceName"
    Write-Host "[Preview] Port         : $Port"
    Write-Host "[Preview] Pip Index    : $PipIndexUrl"
    Write-Host "[Preview] Init Secrets : $InitSecretsVal"
    Write-Host "[Preview] Command      : wsl -d $Distro -- bash -c `"echo <base64> | base64 -d | bash`""
    exit 0
}

Write-Host "正在向 WSL2 ($Distro) 执行幂等部署：$WslRepoPath -> $InstallDir ..."
wsl -d $Distro -- bash -c "echo $B64 | base64 -d | bash"
if ($LASTEXITCODE -ne 0) {
    throw "WSL2 部署脚本执行失败，退出码：$LASTEXITCODE"
}

$HealthUrl = "http://127.0.0.1:$Port/api/health"
Write-Host "正在从 Windows 宿主机校验健康接口：$HealthUrl"
$Resp = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 10
$Resp | ConvertTo-Json -Compress
if (-not $Resp.ok) {
    throw "健康检查未通过：$HealthUrl"
}
Write-Host "部署成功！访问 http://127.0.0.1:$Port/ 或 http://127.0.0.1:$Port/admin"
