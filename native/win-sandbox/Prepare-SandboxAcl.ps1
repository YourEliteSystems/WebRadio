#requires -RunAsAdministrator
<#
.SYNOPSIS
  Einmalige Vorbereitung der Windows-AppContainer-Sandbox für WebRadio.

.DESCRIPTION
  AppContainer-Token bestehen die restricted-SID-Prüfung nur mit einem ACE für
  die Package-SID. Für den reinen Pfadzugriff (Traverse) müssen die
  Elternverzeichnisse der Sandbox-Runtime einmalig ein nicht vererbbares
  Traverse-Recht erhalten. Diese Änderung ist minimal: kein Lesen, kein
  Auflisten, keine Vererbung. Die eigentlichen Lese-/Ausführungsrechte auf
  Electron-Distribution und Plugin-Ordner setzt der Launcher zur Laufzeit
  (der Benutzer besitzt diese Ordner).

  Das Skript ist idempotent und nimmt keine Änderungen an Dateien oder
  Vererbungen vor.
#>
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^S-1-15-2-\d+(-\d+)+$')][string]$Sid,
  [string[]]$Paths
)

$ErrorActionPreference = "Stop"

function Get-Ancestors([string]$start) {
  $result = New-Object System.Collections.Generic.List[string]
  $current = $start
  while ($current) {
    $parent = Split-Path -Parent $current
    if (-not $parent) { break }
    $result.Add($parent)
    $current = $parent
  }
  return $result
}

if (-not $Paths -or $Paths.Count -eq 0) {
  $collected = New-Object System.Collections.Generic.List[string]
  foreach ($seed in @($PSScriptRoot, $env:USERPROFILE, $env:TEMP)) {
    if ($seed) {
      foreach ($ancestor in Get-Ancestors $seed) {
        if (-not $collected.Contains($ancestor)) { $collected.Add($ancestor) }
      }
    }
  }
  # Laufwerkswurzel, Benutzerprofil-Eltern und Temp-Wurzel explizit abdecken.
  foreach ($extra in @(
    "$env:SystemDrive\",
    "$env:SystemDrive\Users",
    $env:TEMP,
    (Join-Path $env:TEMP "WebRadioSandbox")
  )) {
    if ($extra -and -not $collected.Contains($extra)) { $collected.Add($extra) }
  }
  $Paths = $collected.ToArray()
}

$grant = "*${Sid}:(X)"
$failed = @()

foreach ($path in ($Paths | Select-Object -Unique)) {
  if (-not (Test-Path -LiteralPath $path -PathType Container)) {
    Write-Host "SKIP (nicht vorhanden): $path"
    continue
  }
  & icacls $path /grant $grant | Out-Null
  # Zusätzlich reines Traverse für ALL APPLICATION PACKAGES. Der Launcher
  # erzeugt pro Plugin eine eigene Package-SID; der einmalige Setup kennt
  # diese SIDs noch nicht. Traverse erlaubt kein Lesen/Auflisten und keine
  # Vererbung; die RX-Rechte auf die konkreten Plugin-/Runtime-Ordner setzt
  # der Launcher weiterhin pro Profil.
  & icacls $path /grant "*S-1-15-2-1:(X)" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    $failed += $path
    Write-Host "FEHLER: $path"
  } else {
    Write-Host "OK: $path"
  }
}

if ($failed.Count -gt 0) {
  Write-Error ("Traverse-ACL fehlgeschlagen für: " + ($failed -join ", "))
  exit 1
}
Write-Host "SANDBOX_ACL_READY"
