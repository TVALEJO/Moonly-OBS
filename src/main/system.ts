import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { LinkType } from '@shared/types'

const run = promisify(execFile)

/** `route -n get default` → "interface: en0" */
export function parseMacDefaultInterface(stdout: string): string | null {
  return stdout.match(/interface:\s*(\S+)/)?.[1] ?? null
}

/** `networksetup -listallhardwareports` → { en0: 'Wi-Fi', en5: 'Ethernet' … } */
export function parseMacHardwarePorts(stdout: string): Record<string, string> {
  const map: Record<string, string> = {}
  const re = /Hardware Port:\s*(.+)\s*\nDevice:\s*(\S+)/g
  for (let m = re.exec(stdout); m; m = re.exec(stdout)) map[m[2]!] = m[1]!.trim()
  return map
}

export function classifyMacPort(portName: string | undefined): LinkType {
  if (!portName) return 'unknown'
  if (/wi-?fi|airport/i.test(portName)) return 'wifi'
  if (/ethernet|lan|thunderbolt|usb.*(lan|ethernet)|10gbe/i.test(portName)) return 'ethernet'
  return 'unknown'
}

/** Salida de PowerShell: PhysicalMediaType de la interfaz con la ruta por defecto. */
export function classifyWindowsMedia(stdout: string): LinkType {
  const s = stdout.trim()
  if (/802\.11|wireless|wi-?fi/i.test(s)) return 'wifi'
  if (/802\.3|ethernet/i.test(s)) return 'ethernet'
  return 'unknown'
}

export async function detectLinkType(platform = process.platform): Promise<LinkType> {
  try {
    if (platform === 'darwin') {
      const [{ stdout: r }, { stdout: hw }] = await Promise.all([
        run('route', ['-n', 'get', 'default']),
        run('networksetup', ['-listallhardwareports'])
      ])
      const iface = parseMacDefaultInterface(r)
      return iface ? classifyMacPort(parseMacHardwarePorts(hw)[iface]) : 'unknown'
    }
    if (platform === 'win32') {
      const ps =
        '(Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1 | Get-NetAdapter).PhysicalMediaType'
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000 })
      return classifyWindowsMedia(stdout)
    }
  } catch {
    /* sin información */
  }
  return 'unknown'
}

/** Nombres de GPU (Windows) para elegir encoder por hardware. */
export async function detectGpuNames(platform = process.platform): Promise<string[]> {
  try {
    if (platform === 'win32') {
      const { stdout } = await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }'],
        { windowsHide: true, timeout: 8000 }
      )
      return stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    }
    if (platform === 'darwin') {
      const { stdout } = await run('sysctl', ['-n', 'machdep.cpu.brand_string'])
      return [stdout.trim()]
    }
  } catch {
    /* sin información */
  }
  return []
}
