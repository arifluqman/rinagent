# Starts RinAgent on http://localhost:4317.
# Installs packages and rebuilds the UI automatically when they're missing or out of date.
#
#   .\start.ps1        normal use: builds the UI if needed, serves everything from one port
#   .\start.ps1 -Dev   for working on RinAgent itself: live reload, opens http://localhost:4200
#                      (UI changes appear as you save; the server restarts itself when you save a server file)
param([switch]$Dev)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Name the window / Windows Terminal tab "RinAgent" (put back as it was when RinAgent stops).
# The server sets it again once it's running, because npm changes the title when it starts.
$title = if ($Dev) { "RinAgent (dev)" } else { "RinAgent" }
$previousTitle = $Host.UI.RawUI.WindowTitle
$Host.UI.RawUI.WindowTitle = $title
$env:RINAGENT_TITLE = $title
try {

function Newest([string[]]$paths) {
    $files = Get-ChildItem -Path $paths -Recurse -File -ErrorAction SilentlyContinue
    if (-not $files) { return [datetime]::MinValue }
    ($files | Measure-Object -Property LastWriteTime -Maximum).Maximum
}
function Stamp([string]$path) {
    if (Test-Path $path) { (Get-Item -Force $path).LastWriteTime } else { [datetime]::MinValue }
}

# 1. Packages: install when node_modules is missing or package.json changed since the last install.
foreach ($dir in @(".", "server", "web")) {
    $marker = Join-Path $dir "node_modules\.package-lock.json"
    if ((Stamp $marker) -lt (Stamp (Join-Path $dir "package.json"))) {
        Write-Host "Installing packages in $dir ..." -ForegroundColor Cyan
        npm install --prefix $dir
        if ($LASTEXITCODE -ne 0) { throw "npm install failed in $dir" }
    }
}

# 2. UI: rebuild when any UI source file is newer than the last build. (Dev mode serves the UI live instead.)
$built = Stamp "web\dist\rinagent-web\browser\index.html"
$source = Newest @("web\src", "web\angular.json", "web\package.json")
if (-not $Dev -and $built -lt $source) {
    Write-Host "Building the UI ..." -ForegroundColor Cyan
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "UI build failed" }
}

# 3. Make sure the port is free. An older RinAgent left running would otherwise keep serving
#    the old API, and the new pages would show 404 errors.
$port = 4317
try { $port = [int]((Get-Content "workspaces.json" -Raw | ConvertFrom-Json).port) } catch {}
if (-not $port) { $port = 4317 }

function Listener([int]$p) {
    if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) { return $null }
    Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
}

$listener = Listener $port
if ($listener) {
    $proc = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    $isRinAgent = $false
    try {
        $info = Invoke-RestMethod "http://127.0.0.1:$port/api/workspaces" -TimeoutSec 3
        $isRinAgent = $info -is [array] -or $null -ne $info.id
    } catch {}

    if ($isRinAgent) {
        Write-Host "An older RinAgent is already running on port $port (process $($proc.ProcessName), PID $($listener.OwningProcess))." -ForegroundColor Yellow
        $answer = Read-Host "Stop it and start the updated one? [Y/n]"
        if ($answer -notmatch '^(n|no)$') {
            Stop-Process -Id $listener.OwningProcess -Force
            Start-Sleep -Seconds 1
        } else {
            Write-Host "Keeping the old one. Open http://localhost:$port to use it."
            exit 0
        }
    } else {
        throw "Port $port is used by another program ($($proc.ProcessName), PID $($listener.OwningProcess)). Close it, or change ""port"" in workspaces.json."
    }
}

# 4. Start.
Write-Host ""
Write-Host "  RinAgent" -ForegroundColor Magenta -NoNewline
Write-Host "  by @heyakariin" -ForegroundColor DarkGray
Write-Host ("  http://localhost:" + $(if ($Dev) { 4200 } else { $port })) -ForegroundColor DarkGray
Write-Host ""
if ($Dev) {
    $uiPort = 4200
    $busy = Listener $uiPort
    if ($busy) {
        $p = Get-Process -Id $busy.OwningProcess -ErrorAction SilentlyContinue
        throw "Port $uiPort (the live UI) is used by $($p.ProcessName), PID $($busy.OwningProcess). An earlier '.\start.ps1 -Dev' may still be running: close that window first."
    }
    Write-Host ""
    Write-Host "Dev mode: open http://localhost:$uiPort (it opens by itself once the UI is ready)." -ForegroundColor Cyan
    Write-Host "  UI changes reload the page as you save. Server changes restart the server, which ends Claude's" -ForegroundColor Cyan
    Write-Host "  current turn; your conversation is kept and can be resumed from History." -ForegroundColor Cyan
    Write-Host "  Press Ctrl+C to stop both." -ForegroundColor Cyan
    Write-Host ""
    $env:RINAGENT_PORT = "$port"   # tells the live UI where the server is
    npm run dev
} else {
    Start-Process "http://localhost:$port"
    npm start
}
} finally {
    $Host.UI.RawUI.WindowTitle = $previousTitle
    Remove-Item Env:RINAGENT_TITLE -ErrorAction SilentlyContinue
}
