/**
 * Destinos de exportación. Las tres plataformas aceptan el mismo archivo (MP4 H.264 + AAC,
 * 1080×1920, ≤ 60 fps), que es lo que ya genera el render; lo que cambia es la duración máxima
 * y la carpeta. Límites según la ayuda oficial (diciembre de 2026):
 *  - YouTube Shorts: hasta 3 minutos (support.google.com/youtube/answer/15424877).
 *  - Instagram Reels: se recomiendan a quien no te sigue si duran ≤ 3 min (about.instagram.com/features/reels);
 *    se pueden subir más largos, pero no se promocionan.
 *  - TikTok: subidas de hasta 30 minutos (support.tiktok.com, "making a post").
 */
export type ExportPresetId = 'tiktok' | 'shorts' | 'reels'

export interface ExportPreset {
  id: ExportPresetId
  name: string
  /** Carpeta dentro de "Clips OBS/Editados". */
  folder: string
  maxMs: number
  /** Qué pasa si se pasa de la duración. */
  overLimit: string
}

export const EXPORT_PRESETS: ExportPreset[] = [
  { id: 'tiktok', name: 'TikTok', folder: 'TikTok', maxMs: 30 * 60_000, overLimit: 'TikTok admite subidas de hasta 30 minutos.' },
  { id: 'shorts', name: 'YouTube Shorts', folder: 'YouTube Shorts', maxMs: 3 * 60_000, overLimit: 'Un Short puede durar como mucho 3 minutos.' },
  { id: 'reels', name: 'Instagram Reels', folder: 'Instagram Reels', maxMs: 3 * 60_000, overLimit: 'Instagram sólo recomienda Reels de hasta 3 minutos.' }
]

export const presetById = (id: string): ExportPreset | undefined => EXPORT_PRESETS.find((p) => p.id === id)

export interface BatchItem {
  projectId: string
  name: string
  status: 'pending' | 'running' | 'done' | 'error' | 'canceled'
  progress: number
  outputs: string[]
  warnings: string[]
  error: string | null
}

export interface BatchState {
  status: 'idle' | 'running' | 'done' | 'canceled'
  presets: ExportPresetId[]
  items: BatchItem[]
}

/** Qué plataformas admiten un clip de `durMs` y avisos para las que no. */
export function batchTargets(durMs: number, presets: ExportPresetId[]): { ok: ExportPreset[]; warnings: string[] } {
  const ok: ExportPreset[] = []
  const warnings: string[] = []
  for (const id of presets) {
    const pr = presetById(id)
    if (!pr) continue
    if (durMs > pr.maxMs) warnings.push(`${pr.name}: no se exporta. ${pr.overLimit} Este clip dura ${Math.round(durMs / 1000)} s.`)
    else ok.push(pr)
  }
  return { ok, warnings }
}
