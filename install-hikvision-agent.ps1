# Run once after completing hikvision-agent.env.
$ErrorActionPreference = "Stop"
$agentPath = Join-Path $PSScriptRoot "hikvision-agent.py"
$configPath = Join-Path $PSScriptRoot "hikvision-agent.env"
if (-not (Test-Path $agentPath)) { throw "hikvision-agent.py was not found." }
if (-not (Test-Path $configPath)) { throw "hikvision-agent.env was not found. Copy the example and fill it in first." }

$launcher = Get-Command py.exe -ErrorAction SilentlyContinue
if (-not $launcher) { throw "Python launcher py.exe was not found. Install Python 3 first." }

$taskName = "Hikvision Attendance Agent"
$action = New-ScheduledTaskAction -Execute $launcher.Source -Argument ('-3 "' + $agentPath + '"') -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Receives Hikvision access events and syncs attendance to Supabase." -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Scheduled task installed and started: $taskName"
