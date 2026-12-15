<#
.SYNOPSIS
  Windows 零 Mac iPhone 真机调试助手（基于 pymobiledevice3 + Apple Mobile Device Service）。
.DESCRIPTION
  用于检查 Windows Apple USB 驱动状态、探测已连接 iPhone、列出领克/脚本宿主/代理相关已装 App、
  以及截取实时真机画面或查看过滤日志（输出保存在 workspace/ios_debug/，绝不提交到 Git）。
.EXAMPLE
  .\ios\tools\iphone_debug.ps1 -Action check
  .\ios\tools\iphone_debug.ps1 -Action apps
  .\ios\tools\iphone_debug.ps1 -Action screenshot
#>
[CmdletBinding()]
param(
    [ValidateSet("check", "apps", "screenshot", "syslog")]
    [string]$Action = "check",
    [string]$Match = "lynkco|Shadowrocket|Scriptable|Loon|Surge|Stash|Quantumult|Bark",
    [int]$SyslogSeconds = 10
)

$ErrorActionPreference = "Stop"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

function Resolve-Pmd3 {
    $cmd = Get-Command pymobiledevice3 -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $localBin = Join-Path $env:USERPROFILE ".local\bin\pymobiledevice3.exe"
    if (Test-Path $localBin) { return $localBin }
    throw "未找到 pymobiledevice3。请先运行: uv tool install pymobiledevice3（或 pip install pymobiledevice3）"
}

$pmd3 = Resolve-Pmd3
$amds = Get-Service -Name "Apple Mobile Device Service" -ErrorAction SilentlyContinue
if (-not $amds -or $amds.Status -ne "Running") {
    Write-Warning "Apple Mobile Device Service 未运行，pymobiledevice3 可能无法连接 usbmuxd。"
} else {
    Write-Host "[OK] Apple Mobile Device Service 正在运行"
}

$rawDevices = & $pmd3 usbmux list | Out-String
$devices = $rawDevices | ConvertFrom-Json
if (-not $devices -or $devices.Count -eq 0) {
    throw "未检测到已连接的 iPhone，请检查 USB 数据线并在手机上点击「信任此电脑」。"
}

Write-Host ("[OK] 检测到 {0} 台 iOS 设备：" -f $devices.Count)
foreach ($d in $devices) {
    Write-Host ("  - 连接={0} | 类型={1} | iOS={2}" -f $d.ConnectionType, $d.DeviceClass, $d.ProductVersion)
}

if ($Action -eq "check") {
    exit 0
}

if ($Action -eq "apps") {
    $appsJson = & $pmd3 apps list --type User | Out-String
    # PowerShell 5.1 ConvertFrom-Json 在遇到 Info.plist 大小写重名键（如 BUILD_ID/build_id）时会抛异常，
    # 因此优先使用 Node.js 严格区分大小写解析 JSON。
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        throw "解析 iPhone 应用列表需要 Node.js（规避 PowerShell 5.1 大小写重名键限制）"
    }
    $jsFilter = @'
const chunks = [];
process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', () => {
  const re = new RegExp(process.env.MATCH_RE || '.', 'i');
  const raw = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
  const apps = JSON.parse(raw);
  const rows = [];
  for (const [bid, info] of Object.entries(apps)) {
    const name = String(info.CFBundleDisplayName || info.CFBundleName || '');
    const ver = String(info.CFBundleShortVersionString || '');
    if (re.test(bid + ' ' + name)) rows.push({ bid, name, ver });
  }
  rows.sort((a, b) => a.bid.localeCompare(b.bid));
  for (const r of rows) {
    console.log(`${r.bid.padEnd(42)} | ${r.name.padEnd(18)} | ${r.ver}`);
  }
});
'@
    $env:MATCH_RE = $Match
    $appsJson | & $nodeCmd.Source -e $jsFilter
    exit 0
}

if ($Action -eq "screenshot") {
    $repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
    $outDir = Join-Path $repoRoot "workspace\ios_debug"
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    $ts = Get-Date -Format "yyyyMMdd_HHmmss"
    $outFile = Join-Path $outDir ("iphone_{0}.png" -f $ts)
    & $pmd3 developer dvt screenshot $outFile
    Write-Host "[OK] 已保存截屏: $outFile"
    exit 0
}

if ($Action -eq "syslog") {
    Write-Host "[INFO] 开始监听设备日志（过滤正则: $Match，持续 ${SyslogSeconds}s）..."
    $proc = Start-Process -FilePath $pmd3 -ArgumentList @("syslog", "live", "-m", $Match) -NoNewWindow -PassThru
    Start-Sleep -Seconds $SyslogSeconds
    if (-not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force
    }
    exit 0
}
