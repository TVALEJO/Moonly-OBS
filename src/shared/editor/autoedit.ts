/**
 * Auto-editar: un clic aplica plantilla, subtítulos con la palabra activa y efectos/sonidos en los
 * momentos clave. Reglas locales, sin IA externa, editables en un JSON
 * (`userData/editor/autoedit-rules.json`). Todo puro: el resultado son capas normales y editables.
 *
 * Momentos clave:
 *  - picos de volumen del audio ya montado (dB por encima de la mediana móvil de ~10 s);
 *  - palabras de la transcripción que coinciden con las listas de las reglas.
 */
import { buildCues, CAPTION_PRESETS, type RawWord } from './captions'
import { EFFECT_KINDS, type EffectKind } from './effects'
import { clamp, newId, timelineDuration, type EditorProject, type LayoutTemplate } from './model'
import { movingMedian, normalizeText } from './moments'
import { addEffect, addLibraryItem, applyTemplate, updateItem, type LibraryInsert } from './templates'

export type Intensity = 'poco' | 'normal' | 'mucho'
export const INTENSITIES: Intensity[] = ['poco', 'normal', 'mucho']
export const INTENSITY_LABELS: Record<Intensity, string> = { poco: 'Poco', normal: 'Normal', mucho: 'Mucho' }

export interface RuleEffect {
  tipo: EffectKind
  intensidad: number
}

export interface PeakRule {
  /** dB por encima del nivel habitual a partir de los que se aplica (se usa la primera que encaje). */
  minDb: number
  efectos: RuleEffect[]
  /** Categoría de la biblioteca de la que sacar el sonido (o null). */
  sonido: string | null
}

export interface WordRule {
  palabras: string[]
  efectos: RuleEffect[]
  sonido: string | null
}

export interface IntensityRule {
  /** Momentos como máximo por minuto de vídeo (mínimo 1 en total). */
  momentosPorMinuto: number
  separacionMinMs: number
  umbralDb: number
  /** Multiplica la intensidad de los efectos. */
  fuerza: number
}

export interface AutoEditRules {
  version: 1
  /** "auto" (cámara circular si hay cámara marcada; si no, desenfoque), un id de plantilla o "ninguna". */
  plantilla: string
  subtitulos: { activar: boolean; estilo: string; modelo: 'tiny' | 'base' | 'small' | 'medium'; idioma: string }
  /** Sólo sonidos con licencia "Libre" (si es false, los de "derechos sin verificar" piden el aviso). */
  soloLibres: boolean
  volumenSonidos: number
  intensidades: Record<Intensity, IntensityRule>
  picos: PeakRule[]
  palabras: WordRule[]
}

export const DEFAULT_AUTOEDIT_RULES: AutoEditRules = {
  version: 1,
  plantilla: 'auto',
  subtitulos: { activar: true, estilo: 'impacto', modelo: 'small', idioma: 'es' },
  soloLibres: true,
  volumenSonidos: 0.8,
  intensidades: {
    poco: { momentosPorMinuto: 2, separacionMinMs: 8000, umbralDb: 9, fuerza: 0.7 },
    normal: { momentosPorMinuto: 5, separacionMinMs: 4000, umbralDb: 6, fuerza: 1 },
    mucho: { momentosPorMinuto: 10, separacionMinMs: 2000, umbralDb: 4, fuerza: 1.25 }
  },
  picos: [
    { minDb: 12, efectos: [{ tipo: 'zoom', intensidad: 0.8 }, { tipo: 'flash', intensidad: 0.5 }], sonido: 'Épico' },
    { minDb: 8, efectos: [{ tipo: 'shake', intensidad: 0.6 }], sonido: 'Sorpresa' },
    { minDb: 0, efectos: [{ tipo: 'zoom', intensidad: 0.5 }], sonido: null }
  ],
  palabras: [
    { palabras: ['jaja', 'jajaja', 'jajajaja', 'xd'], efectos: [], sonido: 'Risas' },
    { palabras: ['no puede ser', 'qué', 'wow', 'increíble', 'madre mía', 'dios mío'], efectos: [{ tipo: 'zoom', intensidad: 0.6 }], sonido: 'Sorpresa' },
    { palabras: ['gg', 'vamos', 'brutal', 'épico', 'golazo'], efectos: [{ tipo: 'zoom', intensidad: 0.7 }, { tipo: 'flash', intensidad: 0.5 }], sonido: 'Épico' },
    { palabras: ['error', 'fallo', 'me muero', 'no no no'], efectos: [{ tipo: 'glitch', intensidad: 0.6 }], sonido: 'Fallo/Error' },
    { palabras: ['susto', 'ay'], efectos: [{ tipo: 'shake', intensidad: 0.7 }], sonido: 'Susto' }
  ]
}

export class RulesError extends Error {}

const MODELS = ['tiny', 'base', 'small', 'medium'] as const

/** Valida (y limita) las reglas leídas del JSON. Lanza RulesError con un mensaje en español. */
export function validateAutoEditRules(v: unknown): AutoEditRules {
  const o = v as Record<string, any>
  if (!o || typeof o !== 'object') throw new RulesError('el archivo no es un objeto JSON')
  if (o.version !== 1) throw new RulesError('"version" tiene que ser 1')
  const num = (x: unknown, lo: number, hi: number, name: string): number => {
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new RulesError(`"${name}" tiene que ser un número`)
    return clamp(x, lo, hi)
  }
  const str = (x: unknown, name: string, max = 60): string => {
    if (typeof x !== 'string' || x.length > max) throw new RulesError(`"${name}" tiene que ser un texto`)
    return x
  }
  const effects = (x: unknown, name: string): RuleEffect[] => {
    if (!Array.isArray(x) || x.length > 6) throw new RulesError(`"${name}" tiene que ser una lista (máx. 6)`)
    return x.map((e, i) => {
      if (!EFFECT_KINDS.includes(e?.tipo)) throw new RulesError(`"${name}[${i}].tipo" no es un efecto conocido (${EFFECT_KINDS.join(', ')})`)
      return { tipo: e.tipo as EffectKind, intensidad: num(e.intensidad, 0.05, 1, `${name}[${i}].intensidad`) }
    })
  }
  const sound = (x: unknown, name: string): string | null => (x === null || x === undefined ? null : str(x, name))
  const s = o.subtitulos ?? {}
  if (!MODELS.includes(s.modelo)) throw new RulesError(`"subtitulos.modelo" tiene que ser uno de: ${MODELS.join(', ')}`)
  if (typeof s.idioma !== 'string' || !/^([a-z]{2,3})?$/.test(s.idioma)) throw new RulesError('"subtitulos.idioma" tiene que ser un código como "es" o vacío')
  const ints = {} as Record<Intensity, IntensityRule>
  for (const k of INTENSITIES) {
    const r = o.intensidades?.[k]
    if (!r) throw new RulesError(`falta "intensidades.${k}"`)
    ints[k] = {
      momentosPorMinuto: num(r.momentosPorMinuto, 0, 30, `intensidades.${k}.momentosPorMinuto`),
      separacionMinMs: num(r.separacionMinMs, 500, 60_000, `intensidades.${k}.separacionMinMs`),
      umbralDb: num(r.umbralDb, 1, 40, `intensidades.${k}.umbralDb`),
      fuerza: num(r.fuerza, 0.1, 2, `intensidades.${k}.fuerza`)
    }
  }
  if (!Array.isArray(o.picos) || o.picos.length > 20) throw new RulesError('"picos" tiene que ser una lista (máx. 20)')
  if (!Array.isArray(o.palabras) || o.palabras.length > 50) throw new RulesError('"palabras" tiene que ser una lista (máx. 50)')
  return {
    version: 1,
    plantilla: str(o.plantilla, 'plantilla', 80),
    subtitulos: { activar: s.activar !== false, estilo: str(s.estilo, 'subtitulos.estilo'), modelo: s.modelo, idioma: s.idioma },
    soloLibres: o.soloLibres !== false,
    volumenSonidos: num(o.volumenSonidos, 0, 2, 'volumenSonidos'),
    intensidades: ints,
    picos: o.picos.map((r: any, i: number) => ({ minDb: num(r?.minDb, 0, 60, `picos[${i}].minDb`), efectos: effects(r?.efectos, `picos[${i}].efectos`), sonido: sound(r?.sonido, `picos[${i}].sonido`) })),
    palabras: o.palabras.map((r: any, i: number) => {
      if (!Array.isArray(r?.palabras) || !r.palabras.length || r.palabras.length > 50) throw new RulesError(`"palabras[${i}].palabras" tiene que ser una lista de textos`)
      return { palabras: r.palabras.map((w: unknown, j: number) => str(w, `palabras[${i}].palabras[${j}]`)), efectos: effects(r.efectos, `palabras[${i}].efectos`), sonido: sound(r.sonido, `palabras[${i}].sonido`) }
    })
  }
}

// ------------------------------------------------------------------ momentos

export interface AutoMoment {
  atMs: number
  reason: string
  efectos: RuleEffect[]
  sonido: string | null
  score: number
}

/** Volumen (dB por ventana) de la línea de tiempo ya montada. */
export interface Loudness {
  windowMs: number
  db: number[]
}

/** Palabras (en ms de la línea de tiempo) de la transcripción. */
export interface TimedWord {
  text: string
  startMs: number
}

/** Busca los momentos clave con las reglas y la intensidad elegida. Puro y determinista. */
export function findAutoMoments(durationMs: number, loud: Loudness | null, words: TimedWord[], rules: AutoEditRules, intensity: Intensity): AutoMoment[] {
  const ir = rules.intensidades[intensity]
  const max = Math.max(ir.momentosPorMinuto > 0 ? 1 : 0, Math.round((ir.momentosPorMinuto * durationMs) / 60_000))
  if (!max) return []
  const cands: AutoMoment[] = []
  // Picos de volumen.
  if (loud && loud.db.length > 4) {
    const win = Math.max(5, Math.round(10_000 / loud.windowMs) | 1)
    const base = movingMedian(loud.db, win)
    // Sin suavizar: un golpe dura a veces una sola ventana de 250 ms; la separación mínima ya evita duplicados.
    const ex = loud.db.map((v, i) => (v < -60 ? 0 : v - base[i]!))
    for (let i = 1; i < ex.length - 1; i++) {
      const e = ex[i]!
      if (e < ir.umbralDb || e < ex[i - 1]! || e < ex[i + 1]!) continue
      const rule = rules.picos.find((r) => e >= r.minDb)
      if (!rule) continue
      cands.push({ atMs: Math.round(i * loud.windowMs), reason: `Pico de audio +${Math.round(e)} dB`, efectos: rule.efectos, sonido: rule.sonido, score: e * 10 })
    }
  }
  // Palabras clave (también frases de varias palabras).
  const norm = words.map((w) => normalizeText(w.text))
  rules.palabras.forEach((r) => {
    for (const phrase of r.palabras) {
      const parts = normalizeText(phrase).split(' ').filter(Boolean)
      if (!parts.length) continue
      for (let i = 0; i + parts.length <= norm.length; i++) {
        if (parts.every((p, j) => norm[i + j] === p)) cands.push({ atMs: words[i]!.startMs, reason: `Palabra "${phrase}"`, efectos: r.efectos, sonido: r.sonido, score: 100 + parts.length * 10 })
      }
    }
  })
  cands.sort((a, b) => b.score - a.score || a.atMs - b.atMs)
  const picked: AutoMoment[] = []
  for (const c of cands) {
    if (picked.length >= max) break
    if (c.atMs < 0 || c.atMs > durationMs - 300) continue
    if (picked.some((p) => Math.abs(p.atMs - c.atMs) < ir.separacionMinMs)) continue
    picked.push(c)
  }
  return picked.sort((a, b) => a.atMs - b.atMs)
}

/** Categorías de sonido que harán falta (para pedir sólo esos recursos a la biblioteca). */
export function neededSoundCategories(moments: AutoMoment[]): string[] {
  return [...new Set(moments.map((m) => m.sonido).filter((s): s is string => !!s))]
}

// ------------------------------------------------------------------ aplicar

export interface AutoEditInput {
  rules: AutoEditRules
  intensity: Intensity
  templates: LayoutTemplate[]
  moments: AutoMoment[]
  /** Sonidos ya copiados al proyecto, por categoría (se van alternando). */
  sounds: Record<string, LibraryInsert[]>
  /** Palabras de la transcripción en segundos de la línea de tiempo (null = no tocar subtítulos). */
  words: RawWord[] | null
}

export interface AutoEditSummary {
  template: string | null
  captions: number
  effects: number
  sounds: number
  moments: { atMs: number; reason: string }[]
  missingSounds: string[]
}

/** Elige la plantilla según la regla ("auto", un id o "ninguna"). */
export function pickTemplate(p: EditorProject, rule: string, templates: LayoutTemplate[]): LayoutTemplate | null {
  if (rule === 'ninguna') return null
  if (rule === 'auto') return templates.find((t) => t.id === (p.regions.camera ? 'circle-cam' : 'blur')) ?? null
  return templates.find((t) => t.id === rule || t.name.toLowerCase() === rule.toLowerCase()) ?? null
}

/** Aplica la auto-edición. Devuelve un proyecto nuevo (un solo paso de deshacer) y un resumen. */
export function applyAutoEdit(p0: EditorProject, inp: AutoEditInput): { project: EditorProject; summary: AutoEditSummary } {
  let p = p0
  const sum: AutoEditSummary = { template: null, captions: 0, effects: 0, sounds: 0, moments: inp.moments.map((m) => ({ atMs: m.atMs, reason: m.reason })), missingSounds: [] }
  const tpl = pickTemplate(p, inp.rules.plantilla, inp.templates)
  if (tpl) {
    p = applyTemplate(p, tpl)
    sum.template = tpl.name
  }
  if (inp.words && inp.words.length) {
    const preset = CAPTION_PRESETS.find((x) => x.id === inp.rules.subtitulos.estilo) ?? CAPTION_PRESETS.find((x) => x.id === 'impacto')!
    const captions = { preset: preset.id, ...preset.style, mode: preset.style.mode === 'static' ? ('highlight' as const) : preset.style.mode }
    const subtitles = buildCues(inp.words, captions.maxWords, timelineDuration(p), () => newId('c'))
    p = { ...p, captions, tracks: { ...p.tracks, subtitles } }
    sum.captions = subtitles.length
  }
  const k = inp.rules.intensidades[inp.intensity].fuerza
  const used: Record<string, number> = {}
  for (const m of inp.moments) {
    for (const e of m.efectos) {
      // Los efectos empiezan un poco antes del pico para que el golpe coincida con él.
      p = addEffect(p, e.tipo, Math.max(0, m.atMs - 120), clamp(e.intensidad * k, 0.05, 1)).project
      sum.effects++
    }
    if (m.sonido) {
      const list = inp.sounds[m.sonido] ?? []
      if (!list.length) {
        if (!sum.missingSounds.includes(m.sonido)) sum.missingSounds.push(m.sonido)
        continue
      }
      const i = used[m.sonido] ?? 0
      used[m.sonido] = i + 1
      const r = addLibraryItem(p, list[i % list.length]!, Math.max(0, m.atMs - 60))
      p = r.track === 'sfx' ? updateItem(r.project, 'sfx', r.id, { volume: inp.rules.volumenSonidos }) : r.project
      sum.sounds++
    }
  }
  return { project: p, summary: sum }
}
