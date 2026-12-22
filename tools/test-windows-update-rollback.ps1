$ErrorActionPreference = "Stop"
$root = Join-Path $env:TEMP ("secretaria-update-rollback-" + [guid]::NewGuid().ToString("N"))
$install = Join-Path $root "install"
$data = Join-Path $root "data"
$stub = Join-Path $root "backend-stub.ps1"
New-Item -ItemType Directory -Path $install, $data | Out-Null
try {
  Set-Content -LiteralPath (Join-Path $install "secretaria-backend.exe") -Value "old-backend" -NoNewline
  Set-Content -LiteralPath (Join-Path $install "secretaria-comercial-desktop.exe") -Value "old-desktop" -NoNewline
  Set-Content -LiteralPath (Join-Path $install "update.ps1") -Value "old-updater" -NoNewline
  Set-Content -LiteralPath (Join-Path $data "fixture.txt") -Value "preserve-data" -NoNewline
  @'
param([string]$Mode, [string]$Destination)
if ($Mode -eq "--update-auto-enabled") { "true"; exit 0 }
"status=ready"
"package_path=$env:SC008A_FAILURE_INSTALLER"
'@ | Set-Content -LiteralPath $stub
  $env:SC008A_FAILURE_INSTALLER = Join-Path $env:WINDIR "System32\where.exe"
  & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSScriptRoot\..\distribution\windows\update.ps1 -BackendPath $stub -InstallPath $install -DataPath $data
  $exitCode = $LASTEXITCODE
  if ($exitCode -eq 0) { throw "o instalador de falha deveria retornar erro" }
  if ((Get-Content -LiteralPath (Join-Path $install "secretaria-backend.exe") -Raw) -ne "old-backend") { throw "backend não foi restaurado" }
  if ((Get-Content -LiteralPath (Join-Path $install "secretaria-comercial-desktop.exe") -Raw) -ne "old-desktop") { throw "desktop não foi restaurado" }
  if ((Get-Content -LiteralPath (Join-Path $data "fixture.txt") -Raw) -ne "preserve-data") { throw "dados foram alterados" }
  "WINDOWS_UPDATE_ROLLBACK_OK"
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
