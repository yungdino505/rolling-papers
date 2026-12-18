# Restart Rolling Papers and reopen it.
#
# The server inlines public/index.html at start, so an HTML edit needs a new process before the
# window can show it - and a relaunched window alone just refocuses the copy it already has.
# So this closes the app window, starts a fresh server, and opens the window again. No reload
# key needed: the window is a new one.
#
#   scripts\restart.cmd            (double-click)
#   powershell -File scripts\restart.ps1 [port]
#
# ASCII only on purpose: PowerShell 5.1 reads a .ps1 as ANSI, and a UTF-8 em dash contains 0x94,
# which cp1252 takes as a closing quote - the script then fails to parse at the end of the line.

$port = if ($args.Count -gt 0) { [int]$args[0] } else { 8787 }
$root = Split-Path -Parent $PSScriptRoot

$listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 900
  Write-Host "stopped the old server on $port"
} else {
  Write-Host "nothing was listening on $port"
}

Start-Process -FilePath "bun" -ArgumentList @("run", "src/server.ts") -WorkingDirectory $root
Start-Sleep -Seconds 3

try {
  $ok = (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/" -TimeoutSec 5).StatusCode
} catch {
  $ok = "no answer"
}
Write-Host "Rolling Papers on http://127.0.0.1:$port/ - $ok"

if ($ok -eq 200) {
  # Reload the window that is already open. Closing it does not work (Edge keeps the window in a
  # process whose CloseMainWindow has no effect) and killing the process would take any other Edge
  # window with it. So: bring it to the front and send Ctrl+R, which is what a person would do.
  # AppActivate is unreliable on app-mode windows, so focus goes through the window handle.
  Add-Type -Namespace RP -Name Focus -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);' -ErrorAction SilentlyContinue
  $window = Get-Process msedge -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -like "*Rolling Papers*" } | Select-Object -First 1

  if ($window) {
    [RP.Focus]::SetForegroundWindow($window.MainWindowHandle) | Out-Null
    Start-Sleep -Milliseconds 450
    (New-Object -ComObject WScript.Shell).SendKeys("^r")
    Write-Host "reloaded the app window (Ctrl+R)"
  } else {
    try { Start-Process "msedge" -ArgumentList "--app=http://127.0.0.1:$port/" -ErrorAction Stop }
    catch { Start-Process "http://127.0.0.1:$port/" }
    Write-Host "opened the app window"
  }
} else {
  Write-Host "the server did not answer - not reloading a window onto a dead port"
}
