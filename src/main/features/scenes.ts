import type { MicPreset, TransitionChoice } from '@shared/features'
import type { ObsRequest } from '../obs/controller'
import { NAMES } from '../roles/transport'

/**
 * Plantillas de escenas, micrófono y transiciones (Fase 4). Planificadores PUROS.
 * IDs verificados en OBS 33.0.3:
 *  - Fuentes: color_source ("color", "width", "height"), text_gdiplus ("text", "font"),
 *    text_ft2_source ("text", "font"), coreaudio_input_capture / wasapi_input_capture ("device_id" = "default").
 *  - Filtros: noise_suppress_filter ("method": "rnnoise" | "speex", "suppress_level"),
 *    noise_gate_filter ("open_threshold", "close_threshold", "attack_time", "hold_time", "release_time"),
 *    compressor_filter ("ratio", "threshold", "attack_time", "release_time", "output_gain"),
 *    limiter_filter ("threshold", "release_time"), gain_filter ("db").
 *  - Transiciones: fade_transition, obs_stinger_transition ("path", "transition_point", "tp_type").
 * Los IDs registrados llevan versión (p. ej. "color_source_v3"), así que se resuelven con la lista real de OBS.
 */

export const SCENE_NAMES = {
  game: NAMES.receiveScene,
  starting: 'Companion - Iniciando',
  brb: 'Companion - Ya volvemos',
  ending: 'Companion - Fin'
} as const

export const MIC_INPUT = 'Companion - Micrófono'
export const FILTER_PREFIX = 'Companion - '

/** Orden de las escenas para los atajos Ctrl/Cmd+Alt+1…4. */
export const HOTKEY_SCENES = [SCENE_NAMES.game, SCENE_NAMES.starting, SCENE_NAMES.brb, SCENE_NAMES.ending]

/** Elige el ID real (con versión más alta) para un ID base: "color_source" → "color_source_v3". */
export function resolveKind(kinds: string[], base: string): string | null {
  const matches = kinds.filter((k) => k === base || new RegExp(`^${base}_v\\d+$`).test(k))
  if (!matches.length) return null
  const ver = (k: string) => Number(/_v(\d+)$/.exec(k)?.[1] ?? 1)
  return matches.sort((a, b) => ver(b) - ver(a))[0]!
}

export function micKind(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'wasapi_input_capture' : 'coreaudio_input_capture'
}

interface Canvas {
  width: number
  height: number
}

/** Color ABGR de OBS para el violeta nocturno #08070d. */
export const BG_COLOR = 0xff0d0708

function textSettings(kind: string, text: string, platform: NodeJS.Platform, canvas: Canvas): Record<string, unknown> {
  const size = Math.round(canvas.height / 11)
  const face = platform === 'win32' ? 'Segoe UI' : platform === 'darwin' ? 'Helvetica Neue' : 'Sans Serif'
  return kind.startsWith('text_gdiplus') ? { text, font: { face, size, style: 'Bold', flags: 1 } } : { text, font: { face, size, style: 'Bold', flags: 1 } }
}

export interface TemplatePlanInput {
  inputKinds: string[]
  existingScenes: string[]
  platform: NodeJS.Platform
  canvas: Canvas
}

export interface TemplatePlan {
  requests: ObsRequest[]
  /** Escenas a crear con el texto centrado (se coloca después, con el sceneItemId devuelto). */
  created: string[]
  skipped: string[]
  warnings: string[]
}

const TEMPLATE_TEXT: Record<'starting' | 'brb' | 'ending', string> = {
  starting: 'Iniciando…',
  brb: 'Ya volvemos',
  ending: 'Gracias por acompañarme'
}

/** Escenas de inicio / pausa / final. Nunca sobrescribe una escena existente. */
export function planTemplates(input: TemplatePlanInput): TemplatePlan {
  const color = resolveKind(input.inputKinds, 'color_source')
  const image = resolveKind(input.inputKinds, 'image_source')
  const text = resolveKind(input.inputKinds, input.platform === 'win32' ? 'text_gdiplus' : 'text_ft2_source') ?? resolveKind(input.inputKinds, 'text_gdiplus') ?? resolveKind(input.inputKinds, 'text_ft2_source')
  const plan: TemplatePlan = { requests: [], created: [], skipped: [], warnings: [] }
  if (!color) plan.warnings.push('Tu OBS no tiene la fuente de color; las escenas tendrán fondo negro.')
  if (!text) plan.warnings.push('Tu OBS no tiene fuente de texto; las escenas se crean sin título.')
  for (const key of ['starting', 'brb', 'ending'] as const) {
    const scene = SCENE_NAMES[key]
    if (input.existingScenes.includes(scene)) {
      plan.skipped.push(scene)
      continue
    }
    plan.created.push(scene)
    plan.requests.push({ requestType: 'CreateScene', requestData: { sceneName: scene } })
    if (color)
      plan.requests.push({
        requestType: 'CreateInput',
        requestData: {
          sceneName: scene,
          inputName: `${scene} · Fondo`,
          inputKind: color,
          inputSettings: { color: BG_COLOR, width: input.canvas.width, height: input.canvas.height },
          sceneItemEnabled: true
        }
      })
    // Hueco para tu imagen (vacía hasta que la elijas en Escenas y audio).
    if (image)
      plan.requests.push({
        requestType: 'CreateInput',
        requestData: { sceneName: scene, inputName: sceneImageInput(key), inputKind: image, inputSettings: { file: '' }, sceneItemEnabled: true }
      })
    if (text)
      plan.requests.push({
        requestType: 'CreateInput',
        requestData: { sceneName: scene, inputName: `${scene} · Título`, inputKind: text, inputSettings: textSettings(text, TEMPLATE_TEXT[key], input.platform, input.canvas), sceneItemEnabled: true }
      })
  }
  return plan
}

// ------------------------------------------------------------------ imágenes de escena

export type SceneKey = 'game' | 'starting' | 'brb' | 'ending'
export const SCENE_KEYS: readonly SceneKey[] = ['starting', 'game', 'brb', 'ending']
export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']

/** Fuente de imagen de cada escena (image_source, clave "file"; verificado en image-source.c). */
export function sceneImageInput(key: SceneKey): string {
  return `${SCENE_NAMES[key]} · Imagen`
}

/**
 * Transform para la imagen: en Iniciando / Ya volvemos / Fin cubre todo el lienzo (fondo); en Juego
 * se estira encima de la señal (para un marco PNG con transparencia).
 */
export function sceneImageTransform(key: SceneKey, canvas: Canvas): Record<string, unknown> {
  return {
    positionX: 0,
    positionY: 0,
    alignment: 5,
    boundsType: key === 'game' ? 'OBS_BOUNDS_STRETCH' : 'OBS_BOUNDS_SCALE_OUTER',
    boundsAlignment: 0,
    boundsWidth: canvas.width,
    boundsHeight: canvas.height
  }
}

/** Transform para centrar un elemento (alignment 0 = centro en OBS). */
export function centerTransform(canvas: Canvas): Record<string, unknown> {
  return { positionX: canvas.width / 2, positionY: canvas.height / 2, alignment: 0 }
}

// ------------------------------------------------------------------ micrófono

export const MIC_PRESET_LABEL: Record<MicPreset, { title: string; text: string }> = {
  suave: { title: 'Habitación tranquila', text: 'Limpieza ligera: casi no toca tu voz.' },
  normal: { title: 'Normal', text: 'Quita ventiladores y teclado suave, iguala el volumen.' },
  fuerte: { title: 'Mucho ruido', text: 'Para teclados mecánicos o casa con ruido. La voz puede sonar algo más procesada.' },
  asmr: { title: 'Voz suave (ASMR)', text: 'Voz baja y tranquila: la sube con cuidado, más cálida y con aire, sin cortar susurros.' }
}

interface FilterSpec {
  base: string
  name: string
  settings: Record<string, unknown>
}

export function micFilterSpecs(preset: MicPreset, gainDb: number): FilterSpec[] {
  const out: FilterSpec[] = []
  if (Math.abs(gainDb) >= 0.5) out.push({ base: 'gain_filter', name: `${FILTER_PREFIX}Ganancia`, settings: { db: gainDb } })
  if (preset === 'asmr') {
    // Voz suave estilo ASMR (IDs y rangos verificados en obs-filters/*.c):
    //  - rnnoise limpia el fondo sin comerse los susurros;
    //  - expansor (no puerta) 2:1 bajo −45 dB: baja la sala y respiraciones sin cortar de golpe;
    //  - EQ de 3 bandas (cortes a 800 Hz y 5 kHz): +2 graves (calidez), −1 medios, +3 agudos (aire);
    //  - compresor suave 3:1 desde −28 dB con +6 dB de ganancia: la voz baja se oye cerca y estable;
    //  - limitador a −3 dB por si te ríes o golpeas el micro.
    out.push({ base: 'noise_suppress_filter', name: `${FILTER_PREFIX}Supresión de ruido`, settings: { method: 'rnnoise' } })
    out.push({ base: 'expander_filter', name: `${FILTER_PREFIX}Expansor suave`, settings: { presets: 'expander', ratio: 2, threshold: -45, attack_time: 10, release_time: 150, output_gain: 0, detector: 'RMS' } })
    out.push({ base: 'basic_eq_filter', name: `${FILTER_PREFIX}Ecualizador cálido`, settings: { low: 2, mid: -1, high: 3 } })
    out.push({ base: 'compressor_filter', name: `${FILTER_PREFIX}Compresor`, settings: { ratio: 3, threshold: -28, attack_time: 15, release_time: 150, output_gain: 6 } })
    out.push({ base: 'limiter_filter', name: `${FILTER_PREFIX}Limitador`, settings: { threshold: -3, release_time: 60 } })
    return out
  }
  out.push({
    base: 'noise_suppress_filter',
    name: `${FILTER_PREFIX}Supresión de ruido`,
    settings: preset === 'suave' ? { method: 'speex', suppress_level: -20 } : { method: 'rnnoise' }
  })
  const gate =
    preset === 'fuerte'
      ? { open_threshold: -22, close_threshold: -30, attack_time: 25, hold_time: 200, release_time: 150 }
      : preset === 'normal'
        ? { open_threshold: -26, close_threshold: -32, attack_time: 25, hold_time: 200, release_time: 150 }
        : null
  if (gate) out.push({ base: 'noise_gate_filter', name: `${FILTER_PREFIX}Puerta de ruido`, settings: gate })
  out.push({
    base: 'compressor_filter',
    name: `${FILTER_PREFIX}Compresor`,
    settings: preset === 'fuerte' ? { ratio: 6, threshold: -20, attack_time: 6, release_time: 60, output_gain: 2 } : { ratio: 4, threshold: -18, attack_time: 6, release_time: 60, output_gain: 0 }
  })
  out.push({ base: 'limiter_filter', name: `${FILTER_PREFIX}Limitador`, settings: { threshold: -3, release_time: 60 } })
  return out
}

/**
 * Peticiones para dejar el micro con la cadena de filtros del preset.
 * Primero quita los filtros "Companion - …" previos (no toca los del usuario).
 */
export function planMicFilters(inputName: string, preset: MicPreset, gainDb: number, filterKinds: string[], existingFilters: string[]): { requests: ObsRequest[]; missing: string[] } {
  const requests: ObsRequest[] = existingFilters
    .filter((f) => f.startsWith(FILTER_PREFIX))
    .map((filterName) => ({ requestType: 'RemoveSourceFilter', requestData: { sourceName: inputName, filterName }, optional: true }))
  const missing: string[] = []
  for (const f of micFilterSpecs(preset, gainDb)) {
    const kind = resolveKind(filterKinds, f.base)
    if (!kind) {
      missing.push(f.base)
      continue
    }
    requests.push({ requestType: 'CreateSourceFilter', requestData: { sourceName: inputName, filterName: f.name, filterKind: kind, filterSettings: f.settings } })
  }
  return { requests, missing }
}

/** Convierte multiplicador lineal (InputVolumeMeters) a dBFS, con suelo en −60. */
export function mulToDb(mul: number): number {
  if (!(mul > 0)) return -60
  return Math.max(-60, Math.min(0, 20 * Math.log10(mul)))
}

/** Del array inputLevelsMul [[magnitud, pico, picoEntrada] por canal] saca el máximo. */
export function levelsToDb(levels: number[][]): { peakDb: number; magDb: number } {
  let peak = 0
  let mag = 0
  for (const ch of levels) {
    mag = Math.max(mag, ch[0] ?? 0)
    peak = Math.max(peak, ch[1] ?? 0)
  }
  return { peakDb: mulToDb(peak), magDb: mulToDb(mag) }
}

/**
 * Ganancia sugerida para que los picos de voz queden cerca de −12 dBFS.
 * Ignora silencios (< −50 dB) y usa el percentil 90 de los picos.
 */
export function suggestGainDb(peaksDb: number[], target = -12): number | null {
  const voice = peaksDb.filter((p) => p > -50).sort((a, b) => a - b)
  if (voice.length < 10) return null
  const p90 = voice[Math.min(voice.length - 1, Math.floor(voice.length * 0.9))]!
  const g = Math.max(-10, Math.min(20, target - p90))
  return Math.round(g * 2) / 2
}

// ---------------------------------------------------------------- transiciones

export interface TransitionInfo {
  transitionName: string
  transitionKind: string
  transitionFixed: boolean
}

export function planTransition(list: TransitionInfo[], choice: TransitionChoice, durationMs: number, stingerPath: string | null): { requests: ObsRequest[]; missing: boolean } {
  const kind = choice === 'cut' ? 'cut_transition' : choice === 'fade' ? 'fade_transition' : 'obs_stinger_transition'
  const t = list.find((x) => x.transitionKind === kind)
  if (!t) return { requests: [], missing: true }
  const requests: ObsRequest[] = [{ requestType: 'SetCurrentSceneTransition', requestData: { transitionName: t.transitionName } }]
  if (!t.transitionFixed) requests.push({ requestType: 'SetCurrentSceneTransitionDuration', requestData: { transitionDuration: Math.max(50, Math.min(20000, Math.round(durationMs))) } })
  if (choice === 'stinger' && stingerPath)
    // tp_type 0 = punto de transición en milisegundos.
    requests.push({ requestType: 'SetCurrentSceneTransitionSettings', requestData: { transitionSettings: { path: stingerPath, tp_type: 0, transition_point: Math.round(durationMs / 2) }, overlay: true } })
  return { requests, missing: false }
}
