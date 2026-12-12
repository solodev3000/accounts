# Creates (or updates) the nightly Windows task. Run once per PC; safe to run again.
# It runs as you, only while you are signed in: the Supabase sign-in is kept in your Windows account.
$node = (Get-Command node.exe).Source
$script = Join-Path $PSScriptRoot 'backup.mjs'
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$script`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At '04:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'Accounts Backup' -Description 'Nightly copy of the Monteworks accounts database (W:\Accounts\backup)' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force
