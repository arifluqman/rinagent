/**
 * PowerShell run by editors.ts on Windows to open a file at a line in the Visual Studio whose open solution contains it
 * (each running Visual Studio is asked through its automation interface, found in Windows' Running Object Table).
 * Kept here as text so it ships inside the server, desktop app included. Exit codes: 0 opened, 3 no open solution
 * contains the file, 4 no Visual Studio running, 1 anything else. Anything but 0 falls back to `devenv /Edit`.
 */
export const VS_OPEN_PS1 = String.raw`# Opens a file at a line in the Visual Studio whose open solution contains it.
# Input comes from environment variables (no quoting issues): RINAGENT_VS_FILE, RINAGENT_VS_LINE.
# Exit codes: 0 opened, 3 no running Visual Studio has a solution containing the file, 4 no Visual Studio running, 1 error.
$ErrorActionPreference = 'Stop'
$file = $env:RINAGENT_VS_FILE
$line = [int]($env:RINAGENT_VS_LINE)
try {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class RinAgentVs {
  [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable rot);
  [DllImport("ole32.dll")] static extern int CreateBindCtx(int reserved, out IBindCtx ctx);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  // Every running Visual Studio registers its automation object as "!VisualStudio.DTE.<version>:<pid>".
  public static List<object> Running() {
    var list = new List<object>();
    IRunningObjectTable rot; IBindCtx ctx; IEnumMoniker e;
    if (GetRunningObjectTable(0, out rot) != 0 || CreateBindCtx(0, out ctx) != 0) return list;
    rot.EnumRunning(out e);
    var m = new IMoniker[1];
    while (e.Next(1, m, IntPtr.Zero) == 0) {
      string name;
      try { m[0].GetDisplayName(ctx, null, out name); } catch { continue; }
      if (name != null && name.StartsWith("!VisualStudio.DTE")) { object o; if (rot.GetObject(m[0], out o) == 0) list.Add(o); }
    }
    return list;
  }
}
'@
} catch { exit 1 }

# Visual Studio rejects automation calls while it's busy: retry for a few seconds.
function Retry([scriptblock]$call) {
  for ($i = 0; $i -lt 20; $i++) {
    try { return & $call } catch {
      if ($_.Exception.HResult -ne -2147418111 -and $_.Exception.Message -notmatch 'RPC_E_CALL_REJECTED|0x80010001') { throw }
      Start-Sleep -Milliseconds 250
    }
  }
  throw 'Visual Studio stayed busy.'
}

try {
  $all = [RinAgentVs]::Running()
  if ($all.Count -eq 0) { exit 4 }
  $full = [System.IO.Path]::GetFullPath($file)
  $pick = $null
  # 1. The solution has the file in one of its projects.
  foreach ($dte in $all) {
    try { if (Retry { $dte.Solution.FindProjectItem($full) }) { $pick = $dte; break } } catch { }
  }
  # 2. Otherwise, the file is somewhere under the solution's folder (e.g. a file not added to a project yet).
  if (-not $pick) {
    $best = 0
    foreach ($dte in $all) {
      try {
        $sln = Retry { $dte.Solution.FullName }
        if (-not $sln) { continue }
        $dir = [System.IO.Path]::GetDirectoryName($sln).TrimEnd('\') + '\'
        if ($full.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) -and $dir.Length -gt $best) { $pick = $dte; $best = $dir.Length }
      } catch { }
    }
  }
  if (-not $pick) { exit 3 }
  Retry { $pick.ItemOperations.OpenFile($full) } | Out-Null
  if ($line -gt 0) { Retry { $pick.ActiveDocument.Selection.GotoLine($line, $false) } | Out-Null }
  # Bring that window to the front (Windows may only flash its taskbar button instead).
  try {
    $hwnd = [IntPtr][long](Retry { $pick.MainWindow.HWnd })
    if ([RinAgentVs]::IsIconic($hwnd)) { [RinAgentVs]::ShowWindow($hwnd, 9) | Out-Null }
    Retry { $pick.MainWindow.Activate() } | Out-Null
    [RinAgentVs]::SetForegroundWindow($hwnd) | Out-Null
  } catch { }
  exit 0
} catch { exit 1 }
`;
