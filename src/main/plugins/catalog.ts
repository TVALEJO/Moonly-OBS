import type { CatalogPlugin, PluginCatalog, PluginPlatformAsset, PluginState, PluginView } from '@shared/features'

/** Hosts desde los que se permite descargar plugins (GitHub Releases y su CDN). */
export const ALLOWED_DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']

export function isAllowedUrl(u: string): boolean {
  try {
    const url = new URL(u)
    return url.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.includes(url.hostname)
  } catch {
    return false
  }
}

/** Compara versiones "1.2.3" (ignora prefijo "v" y sufijos tipo "-beta"). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split(/[.-]/)
      .slice(0, 4)
      .map((x) => (/^\d+$/.test(x) ? Number(x) : 0))
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

function validAsset(a: unknown): a is PluginPlatformAsset {
  const x = a as PluginPlatformAsset
  return !!x && typeof x.asset === 'string' && isAllowedUrl(x.url) && /^[a-f0-9]{64}$/.test(x.sha256) && Number.isInteger(x.size) && x.size > 0
}

/** Valida el catálogo; descarta entradas mal formadas en lugar de confiar en ellas. */
export function validateCatalog(raw: unknown): PluginCatalog {
  const c = raw as PluginCatalog
  if (!c || c.schemaVersion !== 1 || !Array.isArray(c.plugins)) throw new Error('Catálogo con formato desconocido')
  const plugins: CatalogPlugin[] = []
  for (const p of c.plugins) {
    if (!p || !/^[a-z0-9-]{2,40}$/.test(p.id) || typeof p.name !== 'string' || typeof p.version !== 'string') continue
    if (!/^[\w.-]+\/[\w.-]+$/.test(p.repo) || !/^\d+\.\d+(\.\d+)?$/.test(p.minObs)) continue
    plugins.push({ ...p, mac: validAsset(p.mac) ? p.mac : null, win: validAsset(p.win) ? p.win : null })
  }
  return { schemaVersion: 1, catalogVersion: String(c.catalogVersion), generatedAt: String(c.generatedAt), plugins }
}

export function assetFor(p: CatalogPlugin, platform: NodeJS.Platform): PluginPlatformAsset | null {
  return platform === 'darwin' ? p.mac : platform === 'win32' ? p.win : null
}

export interface InstalledRecord {
  version: string
  installedAt: number
  /** Rutas instaladas (bundle .plugin en Mac, carpeta del plugin en Windows). */
  paths: string[]
}

export function pluginView(p: CatalogPlugin, platform: NodeJS.Platform, arch: string, obsVersion: string | null, installed: InstalledRecord | null, presentOnDisk: boolean): PluginView {
  const asset = assetFor(p, platform)
  let state: PluginState = installed || presentOnDisk ? 'installed' : 'not_installed'
  let reason: string | null = null
  if (!asset) {
    state = installed || presentOnDisk ? 'installed' : 'incompatible'
    reason = 'No hay versión para este sistema en el catálogo.'
  } else if (platform === 'darwin' && arch === 'arm64' && /x86_64|intel/i.test(asset.asset) && !/universal|arm64/i.test(asset.asset)) {
    state = 'incompatible'
    reason = 'Sólo hay versión para Mac Intel.'
  } else if (obsVersion && compareVersions(obsVersion, p.minObs) < 0) {
    state = 'incompatible'
    reason = `Necesita OBS ${p.minObs} o superior (tienes ${obsVersion}).`
  } else if (installed && compareVersions(p.version, installed.version) > 0) state = 'update_available'
  return { ...p, state, installedVersion: installed?.version ?? (presentOnDisk ? 'desconocida' : null), reason }
}
