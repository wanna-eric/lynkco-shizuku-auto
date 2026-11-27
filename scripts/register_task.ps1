<#
.SYNOPSIS
    注册 Windows 计划任务，每日定时通过项目 `.venv` 执行领克每日任务脚本。

.DESCRIPTION
    默认在当前用户上下文下创建计划任务（无需管理员权限），每日在指定时间运行
    `python -m src.lynkco.daily_tasks`。支持 `-Preview` 参数仅预览配置而不写入系统计划任务。

.PARAMETER TaskName
    Windows 计划任务名称，默认 `LynkCoDailyTasks`。

.PARAMETER Time
    每日触发时间（24 小时制 `HH:mm`），默认 `09:05`（避开零点高峰）。

.PARAMETER TaskArgs
    传给 `.venv\Scripts\python.exe` 的命令行参数，默认 `-m src.lynkco.daily_tasks`。

.PARAMETER Preview
    仅打印将要注册的任务配置，不修改本机计划任务。

.EXAMPLE
    .\scripts\register_task.ps1 -Preview
    .\scripts\register_task.ps1 -Time "09:05"
#>
[CmdletBinding()]
param(
    [string]$TaskName = "LynkCoDailyTasks",
    [string]$Time = "09:05",
    [string]$TaskArgs = "-m src.lynkco.daily_tasks",
    [switch]$Preview
)

$ErrorActionPreference = "Stop"

if ($Time -notmatch "^([01]\d|2[0-3]):[0-5]\d$") {
    throw "参数 -Time 格式无效：'$Time'，请使用 24 小时制 HH:mm（例如 09:05）。"
}

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PythonExe = Join-Path $ProjectRoot ".venv\Scripts\python.exe"

if (-not (Test-Path -LiteralPath $PythonExe -PathType Leaf)) {
    throw "未找到项目虚拟环境 Python：$PythonExe，请先初始化 .venv。"
}

Write-Output "=== Windows 计划任务配置 ==="
Write-Output "任务名称 : $TaskName"
Write-Output "每日时间 : $Time"
Write-Output "执行程序 : $PythonExe"
Write-Output "命令参数 : $TaskArgs"
Write-Output "工作目录 : $ProjectRoot"
Write-Output "运行身份 : $env:USERDOMAIN\$env:USERNAME (CurrentUser, Limited)"

if ($Preview) {
    Write-Output "[Preview] 仅预览模式，未修改系统计划任务。"
    exit 0
}

$action = New-ScheduledTaskAction `
    -Execute $PythonExe `
    -Argument $TaskArgs `
    -WorkingDirectory $ProjectRoot

$trigger = New-ScheduledTaskTrigger -Daily -At $Time

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

$principal = New-ScheduledTaskPrincipal `
    -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "每日通过项目 .venv 执行领克 App 签到与分享任务" `
    -Force | Out-Null

Write-Output "[OK] 已注册计划任务 '$TaskName'（每日 $Time 执行）。"
Write-Output "可使用 Get-ScheduledTask -TaskName '$TaskName' 查看状态，或运行 .\scripts\unregister_task.ps1 卸载。"
