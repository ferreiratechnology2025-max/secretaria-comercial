!define UPDATE_TASK_NAME "Ferreira Technology\Secretaria Comercial\Atualizações"

!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Create /TN "${UPDATE_TASK_NAME}" /SC HOURLY /MO 6 /TR "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"$INSTDIR\update.ps1\"" /F'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "${UPDATE_TASK_NAME}" /F'
!macroend
