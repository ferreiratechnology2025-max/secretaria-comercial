param(
  [string]$BackendPath = (Join-Path $PSScriptRoot "secretaria-backend.exe"),
  [string]$InstallPath = $PSScriptRoot,
  [string]$DataPath = (Join-Path $env:APPDATA "com.ferreira.technology.secretaria-comercial"),
  [switch]$Automatic
)

$ErrorActionPreference = "Stop"
$env:SECRETARIA_DATA_DIR = $DataPath
$staging = Join-Path $env:TEMP ("secretaria-release-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $staging | Out-Null
try {
  $enabled = (& $BackendPath --update-auto-enabled 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or $enabled -ne "true") { exit 0 }
  $output = & $BackendPath --prepare-update $staging 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Falha ao preparar atualização: $($output -join ' ')" }
  $ready = $output | Where-Object { $_ -eq "status=ready" }
  if (-not $ready) { exit 0 }
  $packageLine = $output | Where-Object { $_ -like "package_path=*" } | Select-Object -First 1
  $installer = $packageLine -replace '^package_path=', ''
  if (-not (Test-Path -LiteralPath $installer)) { throw "Instalador verificado não encontrado." }

  $marker = Join-Path $DataPath "update-request.json"
  New-Item -ItemType Directory -Path $DataPath -Force | Out-Null
  [ordered]@{ installer = $installer; installPath = $InstallPath; requestedAt = [DateTime]::UtcNow.ToString("o") } |
    ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8
  Start-Process -FilePath $installer -ArgumentList "/S", "/UPDATE" -Wait
} finally {
  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
