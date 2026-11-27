<#
.SYNOPSIS
    卸载由 register_task.ps1 注册的 Windows 计划任务。

.PARAMETER TaskName
    待卸载的计划任务名称，默认 `LynkCoDailyTasks`。

.PARAMETER Preview
    仅检查任务是否存在并打印计划操作，不执行卸载。

.EXAMPLE
    .\scripts\unregister_task.ps1 -Preview
    .\scripts\unregister_task.ps1
#>
[CmdletBinding()]
param(
    [string]$TaskName = "LynkCoDailyTasks",
    [switch]$Preview
)

$ErrorActionPreference = "Stop"

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $existing) {
    Write-Output "[INFO] 未找到名称为 '$TaskName' 的计划任务，无需卸载。"
    exit 0
}

Write-Output "找到计划任务：$TaskName（状态：$($existing.State)）"

if ($Preview) {
    Write-Output "[Preview] 仅预览模式，未卸载系统计划任务。"
    exit 0
}

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Output "[OK] 已卸载计划任务 '$TaskName'。"
