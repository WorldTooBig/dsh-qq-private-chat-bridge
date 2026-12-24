import { execFile } from 'node:child_process'
import path from 'node:path'

const CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DshQqWindow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  public static long Pick(uint[] pids) {
    long best = 0;
    long bestArea = 0;
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) < 0) return true;
      if (IsWindowVisible(h)) return true;
      var title = new StringBuilder(256);
      GetWindowText(h, title, title.Capacity);
      if (title.ToString() != "QQ") return true;
      var cls = new StringBuilder(256);
      GetClassName(h, cls, cls.Capacity);
      if (cls.ToString() != "Chrome_WidgetWin_1") return true;
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      long w = Math.Max(0, r.Right - r.Left);
      long hgt = Math.Max(0, r.Bottom - r.Top);
      long area = w * hgt;
      if (area > bestArea) { bestArea = area; best = h.ToInt64(); }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static bool Show(long h) { return ShowWindow(new IntPtr(h), 4); }
  public static bool Hide(long h) { return ShowWindow(new IntPtr(h), 0); }
}
`

const REVEAL_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@ -Language CSharp
[uint32[]]$pids = @(Get-Process QQ -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
if ($pids.Length -eq 0) { Write-Output 'NO_QQ_PROCESS'; exit 0 }
$h = [DshQqWindow]::Pick($pids)
if ($h -eq 0) { Write-Output 'NO_HIDDEN_WINDOW'; exit 0 }
[void][DshQqWindow]::Show([long]$h)
Write-Output ('HANDLE ' + $h)
`

function revealScript (windowId) {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@ -Language CSharp
[DshQqWindow]::Hide([long]${windowId}) | Out-Null
Write-Output 'HIDDEN'
`
}

function runPowerShell (script, timeoutMs = 8000) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Win32 window recovery is only available on Windows'))
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message).trim().slice(-500)
        reject(new Error(`Win32 QQ window helper failed: ${detail}`))
        return
      }
      resolve(String(stdout || '').trim())
    })
  })
}

export function parseRevealResult (stdout) {
  const match = /^HANDLE (\d+)\s*$/m.exec(stdout || '')
  if (match) return { shown: true, windowId: match[1] }
  return { shown: false, reason: String(stdout || '').trim().slice(0, 200) || 'NO_HIDDEN_WINDOW' }
}

/**
 * Make the largest hidden QQ main window visible without activating it so the
 * CUA helper can admit its HWND. The caller hides it again after reading.
 */
export async function revealHiddenQqWindow () {
  return parseRevealResult(await runPowerShell(REVEAL_PS))
}

export async function hideQqWindow (windowId) {
  if (!/^\d+$/.test(String(windowId))) throw new Error('invalid QQ window id')
  await runPowerShell(revealScript(String(windowId)))
}
