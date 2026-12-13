/**
 * Derechos del material de la biblioteca usado en un proyecto: resumen antes de exportar y versión
 * alternativa "sin esos elementos". La app avisa, no bloquea. El proyecto nunca se modifica: la versión
 * sin esos elementos se calcula al vuelo para el render.
 */
import type { LicenseStatus, WarnMode } from '../library'
import type { EditorProject } from './model'

export type RightsTrack = 'stickers' | 'sfx' | 'music'

export interface RightsItem {
  track: RightsTrack
  id: string
  libraryId: string
  name: string
  status: LicenseStatus
  startMs: number
}

/**
 * Capas que vienen de la biblioteca con "derechos sin verificar". `statusOf` da el estado actual en la
 * biblioteca (puede haber cambiado desde que se insertó); si no lo sabe, vale el guardado en la capa.
 */
export function unverifiedItems(p: EditorProject, statusOf?: (libraryId: string) => LicenseStatus | undefined): RightsItem[] {
  const out: RightsItem[] = []
  for (const track of ['stickers', 'sfx', 'music'] as const) {
    for (const it of p.tracks[track]) {
      if (!it.lib) continue
      const status = statusOf?.(it.lib.id) ?? it.lib.licenseStatus
      if (status === 'desconocida') out.push({ track, id: it.id, libraryId: it.lib.id, name: it.lib.name, status, startMs: it.startMs })
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs)
}

/** Copia del proyecto sin esas capas (para el render alternativo). */
export function withoutItems(p: EditorProject, items: Pick<RightsItem, 'track' | 'id'>[]): EditorProject {
  const drop = new Set(items.map((i) => `${i.track}:${i.id}`))
  return {
    ...p,
    tracks: {
      ...p.tracks,
      stickers: p.tracks.stickers.filter((i) => !drop.has(`stickers:${i.id}`)),
      sfx: p.tracks.sfx.filter((i) => !drop.has(`sfx:${i.id}`)),
      music: p.tracks.music.filter((i) => !drop.has(`music:${i.id}`))
    }
  }
}

/** ¿Hay que enseñar el resumen? "una vez": sólo la primera exportación de cada proyecto. */
export function exportWarnNeeded(mode: WarnMode, n: number, warnedBefore: boolean): boolean {
  if (n === 0 || mode === 'nunca') return false
  return mode === 'siempre' || !warnedBefore
}

export function rightsSummaryText(n: number): string {
  return `Este video usa ${n} elemento${n === 1 ? '' : 's'} con derechos no verificados`
}

export const WARN_MODE_LABELS: Record<WarnMode, string> = { siempre: 'Avisar siempre', 'una-vez': 'Avisar una vez', nunca: 'No avisar' }
