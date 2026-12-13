/**
 * Biblioteca unificada de recursos (memes, sonidos, música, imágenes y animaciones).
 * Tipos y funciones puras compartidas por el proceso principal y la interfaz.
 */

export type AssetKind = 'sonido' | 'musica' | 'imagen' | 'animacion'
export const ASSET_KINDS: AssetKind[] = ['sonido', 'musica', 'imagen', 'animacion']
export const KIND_LABELS: Record<AssetKind, string> = { sonido: 'Sonidos', musica: 'Música', imagen: 'Imágenes', animacion: 'GIFs y animaciones' }

/** Estado de licencia: verde / amarillo / naranja en la interfaz. */
export type LicenseStatus = 'libre' | 'atribucion' | 'desconocida'
export const LICENSE_LABELS: Record<LicenseStatus, string> = { libre: 'Libre', atribucion: 'Atribución', desconocida: 'Derechos sin verificar' }

export const CATEGORIES = ['Risas', 'Sorpresa', 'Fallo/Error', 'Épico', 'Susto', 'Aplausos', 'Transiciones', 'Reacciones', 'Stickers', 'Música', 'Sin categoría'] as const
export type Category = (typeof CATEGORIES)[number]

export interface Asset {
  id: string
  hash: string
  name: string
  kind: AssetKind
  category: Category
  tags: string[]
  durationMs: number
  width: number
  height: number
  /** "sintético", "importado", una URL, "freesound:123", "giphy:abc"… */
  source: string
  /** Licencia declarada (p. ej. "CC0", "CC-BY 4.0") o "" si no se sabe. */
  license: string
  licenseStatus: LicenseStatus
  attribution: string
  notes: string
  /** Sonoridad integrada tras normalizar (LUFS) o null en imágenes. */
  loudness: number | null
  favorite: boolean
  uses: number
  lastUsed: number
  createdAt: number
}

export interface LibraryQuery {
  text?: string
  kind?: AssetKind | null
  category?: string | null
  favorites?: boolean
  recent?: boolean
  onlyFree?: boolean
  limit?: number
}

export type WarnMode = 'siempre' | 'una-vez' | 'nunca'
export const WARN_LABELS: Record<WarnMode, string> = { siempre: 'Avisar siempre', 'una-vez': 'Avisar una vez', nunca: 'No avisar' }

export interface LibrarySettings {
  /** Aceptación del aviso de derechos (versión del texto aceptada). */
  consent: { version: number; acceptedAt: number } | null
  warnMode: WarnMode
}

/** Si cambia el texto del aviso, sube la versión y se vuelve a preguntar. */
export const CONSENT_VERSION = 1
export const CONSENT_TITLE = 'Material con derechos sin verificar'
export const CONSENT_TEXT = [
  'Este material no tiene una licencia declarada. Si publicas un vídeo que lo usa, la plataforma puede detectarlo (Content ID y sistemas parecidos) y:',
  '• silenciar o bloquear el vídeo,',
  '• quitarte la monetización o mandarla al dueño,',
  '• darte un aviso o un strike de copyright.',
  'El copyright del material que importes es tu responsabilidad. La app no verifica licencias.'
]

export const LIBRARY_NOTICE = 'El copyright del material que importes es tu responsabilidad; si publicas clips, puede haber reclamaciones de Content ID.'

/** ¿Hay que mostrar el aviso antes de importar o insertar material "desconocida"? */
export function needsConsent(s: LibrarySettings): boolean {
  if (s.warnMode === 'nunca') return false
  if (s.warnMode === 'siempre') return true
  return !s.consent || s.consent.version !== CONSENT_VERSION
}

/** ¿Hay que mostrar el resumen antes de exportar? */
export function warnOnExport(s: LibrarySettings): boolean {
  return s.warnMode !== 'nunca'
}

export interface ImportSummary {
  added: number
  duplicates: number
  rejected: { name: string; reason: string }[]
}

export interface LibraryState {
  count: number
  /** Sube con cada cambio: la interfaz vuelve a pedir la lista. */
  rev: number
  importing: { done: number; total: number; current: string } | null
  lastImport: ImportSummary | null
  settings: LibrarySettings
  /** Fuentes en línea disponibles (sólo si hay API key en el entorno). */
  online: { freesound: boolean; giphy: boolean }
}

export interface OnlineResult {
  provider: 'freesound' | 'giphy'
  id: string
  name: string
  preview: string
  thumb: string | null
  license: string
  author: string
  durationMs: number
}

// ------------------------------------------------------------------ detección del tipo real

export type Sniffed = 'mp3' | 'wav' | 'ogg' | 'flac' | 'mp4' | 'webm' | 'png' | 'jpeg' | 'gif' | 'webp' | 'zip' | 'json' | null

/** Tipo real por los primeros bytes (no por la extensión). */
export function sniff(b: Uint8Array): Sniffed {
  const s = (o: number, t: string) => t.split('').every((c, i) => b[o + i] === c.charCodeAt(0))
  if (b.length < 4) return null
  if (s(0, 'ID3') || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0)) return 'mp3'
  if (s(0, 'RIFF') && s(8, 'WAVE')) return 'wav'
  if (s(0, 'RIFF') && s(8, 'WEBP')) return 'webp'
  if (s(0, 'OggS')) return 'ogg'
  if (s(0, 'fLaC')) return 'flac'
  if (s(4, 'ftyp')) return 'mp4'
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm'
  if (b[0] === 0x89 && s(1, 'PNG')) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (s(0, 'GIF87a') || s(0, 'GIF89a')) return 'gif'
  if (s(0, 'PK\x03\x04')) return 'zip'
  return null
}

const EXT_FAMILY: Record<string, 'audio' | 'image' | 'video' | 'zip'> = {
  '.mp3': 'audio', '.wav': 'audio', '.ogg': 'audio', '.oga': 'audio', '.opus': 'audio', '.flac': 'audio', '.m4a': 'audio', '.aac': 'audio',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  '.mp4': 'video', '.m4v': 'video', '.mov': 'video', '.webm': 'video', '.mkv': 'video',
  '.zip': 'zip'
}
const SNIFF_FAMILY: Record<Exclude<Sniffed, null>, string[]> = {
  mp3: ['audio'], wav: ['audio'], ogg: ['audio', 'video'], flac: ['audio'], mp4: ['audio', 'video'], webm: ['audio', 'video'],
  png: ['image'], jpeg: ['image'], gif: ['image', 'video'], webp: ['image'], zip: ['zip'], json: []
}

/** null si se acepta; si no, el motivo en español. Rechaza extensiones que no cuadran con el contenido. */
export function checkFileType(ext: string, kind: Sniffed): string | null {
  const fam = EXT_FAMILY[ext.toLowerCase()]
  if (!fam) return 'extensión no admitida'
  if (!kind) return 'el contenido no es un audio, imagen o vídeo reconocible'
  if (!SNIFF_FAMILY[kind].includes(fam)) return `dice ser ${ext} pero el contenido es ${kind}`
  return null
}

const RULES: [RegExp, Category][] = [
  [/(risa|jaja|haha|lol|laugh|xd)/, 'Risas'],
  [/(sorpres|wow|omg|surprise|whoa|ding)/, 'Sorpresa'],
  [/(fail|error|fallo|bruh|oof|nope)/, 'Fallo/Error'],
  [/(epic|[ée]pico|bass|drop|boom|hype)/, 'Épico'],
  [/(susto|scream|grito|jumpscare|scare|terror)/, 'Susto'],
  [/(aplaus|clap|applause|ovaci)/, 'Aplausos'],
  [/(whoosh|swoosh|transi|swipe|woosh)/, 'Transiciones'],
  [/(flecha|arrow|circulo|círculo|circle|sticker)/, 'Stickers']
]

export function categoryFor(name: string, kind: AssetKind): Category {
  const n = name.toLowerCase()
  for (const [re, c] of RULES) if (re.test(n)) return c
  if (kind === 'musica') return 'Música'
  if (kind === 'imagen' || kind === 'animacion') return 'Reacciones'
  return 'Sin categoría'
}

export function tagsFor(name: string): string[] {
  return [...new Set(name.toLowerCase().replace(/\.[a-z0-9]+$/, '').split(/[^a-z0-9áéíóúñü]+/).filter((w) => w.length > 2 && !/^\d+$/.test(w)))].slice(0, 12)
}

export interface AssetPatch {
  name?: string
  category?: string
  tags?: string[]
  favorite?: boolean
  licenseStatus?: LicenseStatus
  license?: string
  attribution?: string
  notes?: string
}

/** Valida lo que llega de la interfaz al editar un recurso. */
export function validateAssetPatch(v: unknown): AssetPatch {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: AssetPatch = {}
  const str = (x: unknown, max: number) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : undefined)
  if (o.name !== undefined) out.name = str(o.name, 120) || undefined
  if (o.category !== undefined && (CATEGORIES as readonly string[]).includes(String(o.category))) out.category = String(o.category)
  if (Array.isArray(o.tags)) out.tags = [...new Set(o.tags.map((t) => str(t, 40)?.toLowerCase()).filter((t): t is string => !!t))].slice(0, 20)
  if (typeof o.favorite === 'boolean') out.favorite = o.favorite
  if (o.licenseStatus === 'libre' || o.licenseStatus === 'atribucion' || o.licenseStatus === 'desconocida') out.licenseStatus = o.licenseStatus
  if (o.license !== undefined) out.license = str(o.license, 80) ?? ''
  if (o.attribution !== undefined) out.attribution = str(o.attribution, 500) ?? ''
  if (o.notes !== undefined) out.notes = str(o.notes, 1000) ?? ''
  return out
}

/**
 * Inserta (o importa) pidiendo antes el aviso si el material tiene derechos sin verificar.
 * Si la persona cancela, no se hace nada y devuelve null.
 */
export async function withConsent<T>(status: LicenseStatus, ask: () => Promise<boolean>, run: () => Promise<T>): Promise<T | null> {
  if (status === 'desconocida' && !(await ask())) return null
  return run()
}
