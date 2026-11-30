<#
.SYNOPSIS
  Sets Better Notes up on Windows PCs that block unsigned apps (Smart App Control).

.DESCRIPTION
  Runs the desktop app on parts Windows trusts: Node.js and Microsoft Edge. Same features as the installer, the Claude
  Code panel included; boards are kept in %APPDATA%\better-notes as usual.

  From the release zip (Better-Notes-windows.zip) the app is already built. From a clone of the repository it is built
  here first. Run this again after updating the folder. Keep the folder where it is: the shortcuts point into it.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File windows\install.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File windows\install.ps1 -Uninstall
#>
param([switch]$Uninstall, [switch]$Rebuild)
$ErrorActionPreference = 'Stop'

$AppDir    = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$HostJs    = Join-Path $AppDir 'windows\host.mjs'
$State     = Join-Path $env:LOCALAPPDATA 'better-notes-windows'
$Icon      = Join-Path $State 'better-notes.ico'
$Shortcuts = @(
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Better Notes.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Better Notes.lnk'))
$Conhost   = Join-Path $env:WINDIR 'System32\conhost.exe'

function Step($msg) { Write-Host "  $msg" }
function Invoke-Npm([string[]]$npmArgs) {
  Push-Location $AppDir
  try { & npm.cmd @npmArgs --no-audit --no-fund | Out-Host; if ($LASTEXITCODE) { throw "npm $($npmArgs -join ' ') failed" } } finally { Pop-Location }
}

if ($Uninstall) {
  if (Get-Command node -ErrorAction SilentlyContinue) { & node $HostJs --quit | Out-Null }
  Remove-Item $Shortcuts -ErrorAction SilentlyContinue
  Step 'removed the Start menu and desktop shortcuts'
  Write-Host "Done. Left in place: this folder, your boards (%APPDATA%\better-notes) and the window's own data ($State)."
  return
}

Write-Host "Setting up Better Notes in $AppDir"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node -or [version]((& node --version).TrimStart('v')) -lt [version]'22.15.0') {
  throw 'Node.js 22.15 or newer is needed: https://nodejs.org  (or  winget install OpenJS.NodeJS.LTS)'
}
& node $HostJs --quit | Out-Null

$built = Test-Path (Join-Path $AppDir 'dist\index.html')
if (Test-Path (Join-Path $AppDir 'src')) {
  # a clone of the repository: everything needed to build, then build
  Step 'installing what it needs (npm)'
  $env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
  Invoke-Npm @('ci')
  if ($Rebuild -or -not $built) { Step 'building'; Push-Location $AppDir; try { & npx.cmd --no-install vite build | Out-Host; if ($LASTEXITCODE) { throw 'build failed' } } finally { Pop-Location } }
} else {
  if (-not $built) { throw 'dist\index.html is missing: download Better-Notes-windows.zip again.' }
  Step 'installing what it needs (npm)'
  Invoke-Npm @('ci', '--omit=dev')
}

# the shortcut's icon: the app's own picture, as a 256 px .ico
New-Item -ItemType Directory -Force $State | Out-Null
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Join-Path $AppDir 'build\icon.png'))
$bmp = New-Object System.Drawing.Bitmap $src, 256, 256
$png = New-Object System.IO.MemoryStream
$bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$src.Dispose(); $bmp.Dispose()
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
$w.Write($png.ToArray())
[IO.File]::WriteAllBytes($Icon, $out.ToArray())

$sh = New-Object -ComObject WScript.Shell
foreach ($path in $Shortcuts) {
  $lnk = $sh.CreateShortcut($path)
  # conhost --headless runs Node without a console window
  $lnk.TargetPath = $Conhost
  $lnk.Arguments = "--headless node `"$HostJs`""
  $lnk.WorkingDirectory = $AppDir
  $lnk.Description = 'Better Notes'
  $lnk.IconLocation = "$Icon,0"
  $lnk.Save()
}
Step '"Better Notes" is on the desktop and in the Start menu'
Write-Host 'Ready.'
