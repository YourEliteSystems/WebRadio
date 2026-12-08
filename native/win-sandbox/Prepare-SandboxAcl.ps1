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
  $paths = New-Object System.Collections.Generic.List[string]
  foreach ($seed in @($PSScriptRoot, $env:USERPROFILE, $env:TEMP)) {
    if ($seed) {
      foreach ($ancestor in Get-Ancestors $seed) {
     