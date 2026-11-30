# One Windows file dialog for windows/electron-shim.mjs. Prints the chosen path, or nothing.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
# An invisible owner on top, so the dialog comes up in front of the app's window.
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
$owner.Show(); $owner.Activate()
if ($env:BN_DIALOG -eq 'folder') {
  $d = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = "$env:BN_TITLE" }
  if ($env:BN_PATH -and (Test-Path -LiteralPath $env:BN_PATH)) { $d.SelectedPath = $env:BN_PATH }
  if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }
} else {
  $type = if ($env:BN_DIALOG -eq 'save') { 'System.Windows.Forms.SaveFileDialog' } else { 'System.Windows.Forms.OpenFileDialog' }
  $d = New-Object $type -Property @{ Title = "$env:BN_TITLE" }
  if ($env:BN_FILTER) { $d.Filter = $env:BN_FILTER }
  if ($env:BN_PATH) {
    $d.InitialDirectory = Split-Path -Parent $env:BN_PATH
    $d.FileName = Split-Path -Leaf $env:BN_PATH
  }
  if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.FileName) }
}
$owner.Close()
