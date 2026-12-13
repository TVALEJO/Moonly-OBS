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
