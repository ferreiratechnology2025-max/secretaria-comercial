param(
  [Parameter(Mandatory = $true)]
  [string]$Installer
)

$ErrorActionPreference = "Stop"
$installRoot = Join-Path $env:TEMP ("secretaria-sc006-tauri-" + [guid]::NewGuid().ToString("N"))
$runtimeData = Join-Path $env:TEMP ("secretaria-sc006-tauri-data-" + [guid]::NewGuid().ToString("N"))
$desktopProcess = $null
$appProcessIds = @()

New-Item -ItemType Directory -Path $installRoot, $runtimeData | Out-Null
try {
  $installerProcess = Start-Process -FilePath (Resolve-Path $Installer).Path -ArgumentList @("/S", "/D=$installRoot") -WindowStyle Hidden -PassThru
  $installerProcess.WaitForExit()
  if ($installerProcess.ExitCode -ne 0) { throw "NSIS installer exitou com $($installerProcess.ExitCode)" }

  $desktopPath = Join-Path $installRoot "secretaria-comercial-desktop.exe"
  if (-not (Test-Path -LiteralPath $desktopPath)) { throw "desktop executable ausente após instalação" }
  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $desktopPath
  $startInfo.WorkingDirectory = $installRoot
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.Environment["APPDATA"] = $runtimeData
  $startInfo.Environment["LOCALAPPDATA"] = $runtimeData
  $desktopProcess = [System.Diagnostics.Process]::Start($startInfo)

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    if ($desktopProcess.HasExited) { throw "desktop encerrou com código $($desktopProcess.ExitCode)" }
    try {
      $response = Invoke-WebRequest -Uri "http://127.0.0.1:28787/api/auth/status" -UseBasicParsing -TimeoutSec 1
      if ($response.StatusCode -eq 200 -and $response.Content -match "setupRequired") {
        $ready = $true
        break
      }
    } catch { }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { throw "sidecar Tauri não expôs o painel em 15 segundos" }
  Write-Output "TAURI_DESKTOP_SIDECAR_OK"
}
finally {
  if ($desktopProcess -and -not $desktopProcess.HasExited) {
    $desktopProcess.Kill()
    $desktopProcess.WaitForExit(5000) | Out-Null
  }
  Start-Sleep -Milliseconds 500
  $appProcesses = Get-CimInstance Win32_Process -Filter "Name = 'secretaria-backend.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq (Join-Path $installRoot "secretaria-backend.exe") }
  foreach ($appProcess in $appProcesses) {
    $appProcessIds += [int]$appProcess.ProcessId
    $ownedProcess = [System.Diagnostics.Process]::GetProcessById([int]$appProcess.ProcessId)
    if (-not $ownedProcess.HasExited) { $ownedProcess.Kill() }
  }
  $uninstaller = Join-Path $installRoot "uninstall.exe"
  if (Test-Path -LiteralPath $uninstaller) {
    $uninstallerProcess = Start-Process -FilePath $uninstaller -ArgumentList "/S" -WindowStyle Hidden -PassThru
    $uninstallerProcess.WaitForExit()
  }
  Start-Sleep -Milliseconds 750
  if (Test-Path -LiteralPath $installRoot) { Remove-Item -LiteralPath $installRoot -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $runtimeData) { Remove-Item -LiteralPath $runtimeData -Recurse -Force -ErrorAction SilentlyContinue }
}

