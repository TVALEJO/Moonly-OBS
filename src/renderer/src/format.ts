import type { HwEncoder } from '@shared/types'
import type { Tone } from './components/ui'

export function fmtPct(n: number): string {
  return `${Math.round(n * 10) / 10}%`
}

export function skipTone(pct: number): Tone {
  return pct >= 2 ? 'bad' : pct >= 0.5 ? 'warn' : 'ok'
}

export function encoderLabel(e: HwEncoder | null): string {
  switch (e) {
    case 'nvenc':
      return 'NVIDIA NVENC'
    case 'amd':
      return 'AMD AMF'
    case 'qsv':
      return 'Intel QuickSync'
    case 'apple_h264':
      return 'Apple VideoToolbox'
    case 'x264':
      return 'x264 (CPU)'
    default:
      return '—'
  }
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

export function fmtDuration(ms: number | null): string {
  if (ms === null || ms < 0) return '—'
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const p = (x: number) => String(x).padStart(2, '0')
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`
}

export function fmtDate(t: number): string {
  return new Date(t).toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Muestra un atajo de Electron de forma legible según el sistema. */
export function fmtHotkey(acc: string, platform: string): string {
  const mac = platform === 'darwin'
  return acc
    .split('+')
    .map((k) => (k === 'CommandOrControl' ? (mac ? 'Cmd' : 'Ctrl') : k === 'Alt' ? (mac ? 'Opción' : 'Alt') : k === 'Shift' ? 'Mayús' : k))
    .join(' + ')
}
