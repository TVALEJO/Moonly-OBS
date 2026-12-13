/**
 * Auto-actualización desde GitHub Releases: tipos y funciones puras (semver, elección de la release y
 * del archivo para esta plataforma, lectura del .sha256).
 *
 * API usada (docs.github.com/en/rest/releases): GET /repos/{owner}/{repo}/releases/latest ("la más
 * reciente que no es borrador ni prerelease") y, con el canal beta, GET /repos/{owner}/{repo}/releases
 * (per_page ≤ 100). Campos: tag_name, name, body, draft, prerelease, html_url, published_at, assets[]
 * (id, name, size, browser_download_url, url).
 */

export interface SemVer {
  major: number
  minor: number
  patch: number
  pre: (string | number)[]
}

/** Semver 2.0.0 (acepta una "v" delante). null si no es válido. */
export function parseSemver(v: string): SemVer | null {
  const m = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(v.trim())
  if (!m) return null
  const pre = m[4] ? m[4].split('.').map((x) => (/^(0|[1-9]\d*)$/.test(x) ? Number(x) : x)) : []
  if (m[4] && m[4].split('.').some((x) => /^0\d+$/.test(x))) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre }
}

/** Compara según semver (las prereleases van antes que la versión final; la build no cuenta). */
export function compareSemver(a: SemVer, b: SemVer): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseSemver(candidate)
  const b = parseSemver(current)
  return !!a && !!b && compareSemver(a, b) > 0
}

export type UpdateMode = 'auto' | 'preguntar' | 'desactivado'
export const UPDATE_MODE_LABELS: Record<UpdateMode, string> = { auto: 'Automático', preguntar: 'Preguntar', desactivado: 'Desactivado' }

export interface UpdateConfig {
  /** owner/repo de GitHub. */
  repo: string
  mode: UpdateMode
  beta: boolean
  intervalHours: number
}

export const DEFAULT_UPDATE_REPO = 'TVALEJO/Moonly-OBS'
export const DEFAULT_UPDATE_CONFIG: UpdateConfig = { repo: DEFAULT_UPDATE_REPO, mode: 'preguntar', beta: false, intervalHours: 6 }

export function validRepo(r: unknown): r is string {
  return typeof r === 'string' && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(r) && !r.includes('..')
}

export function validateUpdateConfig(v: unknown): UpdateConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const d = DEFAULT_UPDATE_CONFIG
  return {
    repo: validRepo(o.repo) ? o.repo : d.repo,
    mode: o.mode === 'auto' || o.mode === 'preguntar' || o.mode === 'desactivado' ? o.mode : d.mode,
    beta: o.beta === true,
    intervalHours: typeof o.intervalHours === 'number' && Number.isFinite(o.intervalHours) ? Math.min(168, Math.max(1, o.intervalHours)) : d.intervalHours
  }
}

/** Lo que usamos de una release de la API. */
export interface GhAsset {
  id: number
  name: string
  size: number
  browser_download_url: string
  url: string
}
export interface GhRelease {
  tag_name: string
  name: string | null
  body: string | null
  draft: boolean
  prerelease: boolean
  html_url: string
  published_at: string | null
  assets: GhAsset[]
}

/** Nombre del ZIP de la app para esta plataforma (igual que `artifactName` de electron-builder.yml). */
export function assetPattern(platform: string, arch: string): RegExp | null {
  if (platform === 'darwin') return /^OBS-Companion-.+-mac-universal\.zip$/
  if (platform === 'win32' && arch === 'x64') return /^OBS-Companion-.+-windows-x64\.zip$/
  return null
}

export interface UpdateCandidate {
  version: string
  name: string
  notes: string
  url: string
  publishedAt: string | null
  prerelease: boolean
  asset: GhAsset
  sha256Asset: GhAsset
}

/**
 * Elige la release más nueva (semver real) que sea mayor que `current`, no sea borrador, sólo sea
 * prerelease con el canal beta, y tenga el ZIP de esta plataforma con su `.sha256`.
 */
export function pickUpdate(releases: GhRelease[], current: string, beta: boolean, pattern: RegExp): UpdateCandidate | null {
  let best: { r: GhRelease; v: SemVer } | null = null
  for (const r of releases) {
    if (!r || r.draft || (r.prerelease && !beta) || typeof r.tag_name !== 'string') continue
    const v = parseSemver(r.tag_name)
    if (!v || (v.pre.length && !beta)) continue
    if (!isNewer(r.tag_name, current)) continue
    const asset = (r.assets ?? []).find((a) => pattern.test(a.name))
    if (!asset || !(r.assets ?? []).some((a) => a.name === `${asset.name}.sha256`)) continue
    if (!best || compareSemver(v, best.v) > 0) best = { r, v }
  }
  if (!best) return null
  const r = best.r
  const asset = r.assets.find((a) => pattern.test(a.name))!
  return {
    version: r.tag_name.replace(/^v/, ''),
    name: r.name || r.tag_name,
    notes: (r.body ?? '').slice(0, 20_000),
    url: r.html_url,
    publishedAt: r.published_at,
    prerelease: r.prerelease,
    asset,
    sha256Asset: r.assets.find((a) => a.name === `${asset.name}.sha256`)!
  }
}

/** Lee un .sha256 ("<hash>  <archivo>" o sólo el hash). Comprueba el nombre si viene. */
export function parseSha256File(text: string, fileName: string): string | null {
  const line = text.trim().split(/\r?\n/)[0] ?? ''
  const m = /^([a-fA-F0-9]{64})(?:\s+\*?(.+))?$/.exec(line.trim())
  if (!m) return null
  if (m[2] && m[2].trim() !== fileName) return null
  return m[1]!.toLowerCase()
}

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'waiting' | 'applying' | 'error'

export interface UpdateState {
  current: string
  config: UpdateConfig
  phase: UpdatePhase
  candidate: Omit<UpdateCandidate, 'asset' | 'sha256Asset'> | null
  progress: number
  lastCheck: number | null
  /** Mensaje para la persona (en español) o null. */
  message: string | null
  /** Motivo por el que se espera (render, transcripción…). */
  busy: string | null
  /** La app corre desde un clon de git (se ofrece git pull --ff-only). */
  git: boolean
  /** Se puede instalar sobre sí misma (app empaquetada en una carpeta con permiso de escritura). */
  canApply: boolean
  /** Hay token para un repo privado (de entorno o del llavero). */
  hasToken: boolean
  /** Resultado de la última actualización (tras relanzar). */
  lastResult: { ok: boolean; version: string; message: string } | null
}
