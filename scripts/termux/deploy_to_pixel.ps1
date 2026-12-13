<#
.SYNOPSIS
    将纯净的 Termux 脱机运行包推送到 Pixel 实体机 `/sdcard/Download/lky_termux/`。

.DESCRIPTION
    严格采用白名单打包策略：
    - 仅包含：`src/`（剔除 __pycache__ 与 *.pyc）、`scripts/termux/bootstrap.sh`、
      `scripts/termux/run_daily.sh`、`requirements-termux.txt`、`.env.example` 以及适配后的 `.env` 副本；
    - 严格排除：`.venv/`、`workspace/`、`.git/`、`tests/`；
    - 适配后的 `.env` 副本自动将 `ANDROID_SERIAL` 改为 `auto-loopback`，保留已有 Bark 与解锁配置，
      且严禁在终端输出任何密钥/PIN 明文；
    - 支持 `-Preview` 仅预览文件清单、排除项与手机端收尾命令，不执行任何 `adb push`。

.PARAMETER Serial
    目标实体机 ADB 序列号；留空时自动读取本地 `.env` 中的 `ANDROID_SERIAL`。

.PARAMETER RemoteDir
    手机端目标目录，默认 `/sdcard/Download/lky_termux`。

.PARAMETER CronTime
    用于生成手机端 crontab 示例的每日触发时间（24 小时制 HH:mm），默认 `06:30`。

.PARAMETER Preview
    仅生成清单预览与手机端指引，不连接手机、不执行 `adb push`。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\termux\deploy_to_pixel.ps1 -Preview
    powershell -ExecutionPolicy Bypass -File .\scripts\termux\deploy_to_pixel.ps1 -Serial EXAMPLE0000001 -CronTime "06:30"
#>
[CmdletBinding()]
param(
    [string]$Serial = "",
    [string]$RemoteDir = "/sdcard/Download/lky_termux",
    [string]$CronTime = "06:30",
    [switch]$Preview
)

$ErrorActionPreference = "Stop"

if ($CronTime -notmatch "^([01]\d|2[0-3]):([0-5]\d)$") {
    throw "参数 -CronTime 格式无效：'$CronTime'，请使用 24 小时制 HH:mm（例如 09:05）。"
}
$CronHour = [int]$Matches[1]
$CronMinute = [int]$Matches[2]

$ScriptDir = $PSScriptRoot
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $ScriptDir)
$LocalEnvPath = Join-Path $ProjectRoot ".env"

# 从本地 .env 安全读取 ANDROID_SERIAL（仅读取该非敏感键，不打印任何敏感值）
if ([string]::IsNullOrWhiteSpace($Serial) -and (Test-Path -LiteralPath $LocalEnvPath -PathType Leaf)) {
    foreach ($line in [System.IO.File]::ReadAllLines($LocalEnvPath, [System.Text.Encoding]::UTF8)) {
        if ($line -match "^\s*ANDROID_SERIAL\s*=\s*(.+?)\s*$") {
            $Serial = $Matches[1].Trim().Trim('"').Trim("'")
            break
        }
    }
}
if ([string]::IsNullOrWhiteSpace($Serial)) {
    if ($Preview) {
        $Serial = "<ANDROID_SERIAL>"
    } else {
        throw "未指定设备序列号：请传入 -Serial 参数，或在本地 .env 中配置 ANDROID_SERIAL。"
    }
}

$StageRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("lky_termux_stage_" + (Get-Date -Format "yyyyMMdd_HHmmss"))

function Copy-TextAsLf {
    param(
        [string]$SourcePath,
        [string]$DestPath
    )
    $destDir = Split-Path -Parent $DestPath
    if (-not (Test-Path -LiteralPath $destDir)) {
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
    }
    $text = [System.IO.File]::ReadAllText($SourcePath, [System.Text.Encoding]::UTF8)
    $lfText = $text -replace "`r`n", "`n" -replace "`r", "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($DestPath, $lfText, $utf8NoBom)
}

try {
    New-Item -ItemType Directory -Path $StageRoot -Force | Out-Null

    # 1. 白名单复制 src/（严格排除 __pycache__ 与 .pyc/.pyo）
    $SrcRoot = Join-Path $ProjectRoot "src"
    $SrcFiles = Get-ChildItem -LiteralPath $SrcRoot -Recurse -File | Where-Object {
        $_.FullName -notmatch "[\\/]__pycache__([\\/]|$)" -and
        $_.Extension -notin @(".pyc", ".pyo")
    }
    foreach ($f in $SrcFiles) {
        $rel = $f.FullName.Substring($ProjectRoot.Length).TrimStart("\", "/")
        $dest = Join-Path $StageRoot $rel
        $destParent = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $destParent)) {
            New-Item -ItemType Directory -Path $destParent -Force | Out-Null
        }
        Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
    }

    # 2. 白名单复制 Termux 脚本（统一转为 Unix LF 行尾，防止 Termux bash 报 \r 错误）
    foreach ($shName in @("bootstrap.sh", "run_daily.sh")) {
        $srcSh = Join-Path $ScriptDir $shName
        if (-not (Test-Path -LiteralPath $srcSh -PathType Leaf)) {
            throw "缺少 Termux 脚本：$srcSh"
        }
        Copy-TextAsLf -SourcePath $srcSh -DestPath (Join-Path $StageRoot ("scripts\termux\" + $shName))
    }

    # 3. 复制精简依赖清单与 .env.example
    foreach ($rootFile in @("requirements-termux.txt", ".env.example")) {
        $srcFile = Join-Path $ProjectRoot $rootFile
        if (-not (Test-Path -LiteralPath $srcFile -PathType Leaf)) {
            throw "缺少必需文件：$srcFile"
        }
        Copy-TextAsLf -SourcePath $srcFile -DestPath (Join-Path $StageRoot $rootFile)
    }

    # 4. 生成适配 Termux 的 .env 副本（ANDROID_SERIAL -> auto-loopback，不输出任何密钥明文）
    $EnvSourceLabel = ""
    $StagedEnvPath = Join-Path $StageRoot ".env"
    if (Test-Path -LiteralPath $LocalEnvPath -PathType Leaf) {
        $rawLines = [System.IO.File]::ReadAllLines($LocalEnvPath, [System.Text.Encoding]::UTF8)
        $outLines = New-Object System.Collections.Generic.List[string]
        $replacedSerial = $false
        foreach ($line in $rawLines) {
            if ($line -match "^\s*ANDROID_SERIAL\s*=") {
                $outLines.Add("ANDROID_SERIAL=auto-loopback")
                $replacedSerial = $true
            } else {
                $outLines.Add($line)
            }
        }
        if (-not $replacedSerial) {
            $outLines.Add("ANDROID_SERIAL=auto-loopback")
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($StagedEnvPath, (($outLines -join "`n") + "`n"), $utf8NoBom)
        $EnvSourceLabel = "基于本地 .env 生成（ANDROID_SERIAL 已自动适配为 auto-loopback，其余配置原样继承且不回显明文）"
    } else {
        $EnvSourceLabel = "本地未找到 .env，将由手机端 bootstrap.sh 基于 .env.example 生成模板"
    }

    # 5. 汇总纯净打包清单
    $StagedFiles = Get-ChildItem -LiteralPath $StageRoot -Recurse -File | Sort-Object FullName
    $TotalBytes = ($StagedFiles | Measure-Object -Property Length -Sum).Sum
    $TotalKB = [math]::Round($TotalBytes / 1024.0, 2)

    Write-Output "=== Pixel 本地 Termux 部署包清单 ==="
    Write-Output "目标设备序列号 : $Serial"
    Write-Output "手机推送目录   : $RemoteDir"
    Write-Output "定时任务示例   : 每日 $CronTime (crontab: $CronMinute $CronHour * * *)"
    Write-Output "严格排除目录   : .venv/, workspace/, .git/, tests/, __pycache__/"
    Write-Output ".env 适配策略  : $EnvSourceLabel"
    Write-Output ("包含文件总计   : {0} 个（约 {1} KB）" -f $StagedFiles.Count, $TotalKB)
    Write-Output "----------------------------------------"
    foreach ($sf in $StagedFiles) {
        $relPath = $sf.FullName.Substring($StageRoot.Length).TrimStart("\", "/") -replace "\\", "/"
        Write-Output ("  {0,-48} {1,8} B" -f $relPath, $sf.Length)
    }
    Write-Output "----------------------------------------"

    if ($Preview) {
        Write-Output "[Preview] 仅预览打包清单，未执行任何 adb push。"
    } else {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $adbStateLines = (& adb -s $Serial get-state 2>&1)
        $adbRc = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        $adbStateClean = ($adbStateLines | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ -and $_ -notmatch "^\* daemon" }) -join ""
        if ($adbRc -ne 0 -or $adbStateClean -ne "device") {
            throw "目标设备 '$Serial' 未处于在线 device 状态（输出：$($adbStateLines -join ' ')），已中止推送。"
        }

        Write-Output "[1/2] 清理并重建手机目标目录 $RemoteDir ..."
        & adb -s $Serial shell "rm -rf '$RemoteDir' && mkdir -p '$RemoteDir'"
        if ($LASTEXITCODE -ne 0) {
            throw "重建手机目标目录失败。"
        }

        Write-Output "[2/2] 推送纯净运行包至 $RemoteDir ..."
        & adb -s $Serial push "$StageRoot\." "$RemoteDir/"
        if ($LASTEXITCODE -ne 0) {
            throw "adb push 执行失败。"
        }
        Write-Output "[OK] 已成功推送至 ${Serial}:${RemoteDir}"
    }

    Write-Output ""
    Write-Output "=== 手机端 Termux 收尾执行命令（推送后按序执行） ==="
    Write-Output "# 1. 复制到 Termux 私有目录（/sdcard 不支持执行权限与 venv 软链）"
    Write-Output "termux-setup-storage"
    Write-Output "rm -rf ~/lky && cp -r $RemoteDir ~/lky && cd ~/lky"
    Write-Output ""
    Write-Output "# 2. 安装预编译依赖并创建 .venv"
    Write-Output "bash scripts/termux/bootstrap.sh"
    Write-Output ""
    Write-Output "# 3. 开启「设置 -> 开发者选项 -> 无线调试」，分屏配对并连接本机回环 ADB"
    Write-Output "adb pair 127.0.0.1:<配对端口>"
    Write-Output "adb connect 127.0.0.1:<连接端口>"
    Write-Output "adb devices"
    Write-Output ""
    Write-Output "# 4. 验证 Bark 推送与首次实机试跑（含锁屏 PIN 自动解锁）"
    Write-Output "~/lky/.venv/bin/python -m src.ui_auto.runner --test-bark"
    Write-Output "bash ~/lky/scripts/termux/run_daily.sh --force"
    Write-Output ""
    Write-Output "# 5. 启动 cronie 守护并写入每日定时任务（$CronTime）"
    Write-Output "crond"
    Write-Output "(crontab -l 2>/dev/null | grep -v 'lky/scripts/termux/run_daily.sh'; echo '$CronMinute $CronHour * * * bash `$HOME/lky/scripts/termux/run_daily.sh') | crontab -"
    Write-Output "crontab -l"
}
finally {
    if (Test-Path -LiteralPath $StageRoot) {
        Remove-Item -LiteralPath $StageRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
