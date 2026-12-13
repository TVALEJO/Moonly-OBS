import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '@shared/errors'
import type { CatalogPlugin, PluginPlatformAsset } from '@shared/features'
import type { ScopedLogger } from '../logger'
import { isAllowedUrl, type InstalledRecord } from './catalog'

const run = promisify(execFile)

/**
 * Instalación de plugins sin instaladores de terceros:
 *  - macOS: el .pkg se expande con `pkgutil --expand-full` y se copia el bundle *.plugin a
 *    ~/Library/Application Support/obs-studio/plugins/ (ruta verificada en PluginModuleLoader_MacOS.mm).
 *    Después se quita la cuarentena de Gatekeeper con `xattr -dr com.apple.quarantine`.
 *  - Windows: el .zip se extrae con `tar` (incluido en Windows 10 1803+) y se copia a
 *    C:\ProgramData\obs-studio\plugins\<plugin>\ (PluginModuleLoader_Windows.cpp, OBS 33):
 *      nuevo:   <plugin>\<plugin>.dll + <plugin>\data
 *      legado:  <plugin>\bin\64bit\<plugin>.dll + <plugin>\data (sigue soportado)
 * Cada instalación guarda la versión anterior para poder revertir.
 */

export interface InstallerDeps {
  platform: NodeJS.Platform
  pluginsDir: string
  workDir: string
  backupsDir: string
  registryFile: string
  log: ScopedLogger
  fetch?: typeof fetch
  /** Para tests: permite URLs locales. */
  allowAnyUrl?: boolean
}

export class PluginInstaller {
  constructor(private readonly d: InstallerDeps) {}

  // ------------------------------------------------------------- registro

  registry(): Record<string, InstalledRecord> {
    try {
      return JSON.parse(readFileSync(this.d.registryFile, 'utf8')) as Record<string, InstalledRecord>
    } catch {
      return {}
    }
  }

  private saveRegistry(r: Record<string, InstalledRecord>): void {
    mkdirSync(dirname(this.d.registryFile), { recursive: true })
    writeFileSync(this.d.registryFile, JSON.stringify(r, null, 2))
  }

  /** ¿Hay algo con el nombre del plugin en la carpeta de plugins (instalado a mano)? */
  presentOnDisk(p: CatalogPlugin): boolean {
    if (!existsSync(this.d.pluginsDir)) return false
    const names = readdirSync(this.d.pluginsDir).map((n) => n.toLowerCase())
    const keys = [p.id, ...(p.diskNames ?? [])].map((k) => k.toLowerCase())
    return names.some((n) => keys.some((k) => n === k || n === `${k}.plugin`))
  }

  // ------------------------------------------------------------- descarga

  async download(asset: PluginPlatformAsset, onProgress?: (f: number) => void): Promise<string> {
    if (!this.d.allowAnyUrl && !isAllowedUrl(asset.url)) throw new AppError('PLUGIN_DOWNLOAD_FAILED', `URL no permitida: ${asset.url}`)
    mkdirSync(this.d.workDir, { recursive: true })
    const file = join(this.d.workDir, basename(asset.asset).replace(/[^\w.-]/g, '_'))
    let res: Response
    try {
      res = await (this.d.fetch ?? fetch)(asset.url, { redirect: 'follow' })
    } catch (e) {
      throw new AppError('PLUGIN_DOWNLOAD_FAILED', String(e))
    }
    if (!res.ok || !res.body) throw new AppError('PLUGIN_DOWNLOAD_FAILED', `HTTP ${res.status}`)
    if (!this.d.allowAnyUrl && res.url && !isAllowedUrl(res.url)) throw new AppError('PLUGIN_DOWNLOAD_FAILED', `Redirección no permitida: ${res.url}`)
    const hash = createHash('sha256')
    const out = createWriteStream(file)
    let got = 0
    const reader = res.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        got += value.byteLength
        if (got > asset.size * 1.05 + 1024) throw new AppError('PLUGIN_CHECKSUM', 'tamaño mayor que el del catálogo')
        hash.update(value)
        if (!out.write(value)) await new Promise((r) => out.once('drain', r))
        onProgress?.(asset.size ? got / asset.size : 0)
      }
    } finally {
      await new Promise((r) => out.end(r))
    }
    const digest = hash.digest('hex')
    if (digest !== asset.sha256) {
      rmSync(file, { force: true })
      throw new AppError('PLUGIN_CHECKSUM', `esperado ${asset.sha256}, obtenido ${digest}`)
    }
    return file
  }

  // ------------------------------------------------------------- extracción

  /** Devuelve las carpetas/bundles a copiar en la carpeta de plugins: [nombreDestino, rutaOrigen]. */
  async extract(archive: string): Promise<{ stage: string; items: [string, string][] }> {
    const stage = join(this.d.workDir, `stage-${Date.now()}`)
    rmSync(stage, { recursive: true, force: true })
    if (archive.endsWith('.pkg')) {
      // pkgutil crea el directorio destino (no debe existir).
      await run('pkgutil', ['--expand-full', archive, stage])
      const bundles = findAll(stage, (p, isDir) => isDir && p.endsWith('.plugin'))
      if (!bundles.length) throw new AppError('PLUGIN_INSTALL_FAILED', 'El paquete no contiene ningún .plugin')
      return { stage, items: topLevel(bundles).map((b) => [basename(b), b]) }
    }
    mkdirSync(stage, { recursive: true })
    await run('tar', ['-xf', archive, '-C', stage])
    return { stage, items: windowsLayout(stage) }
  }

  // ------------------------------------------------------------- instalar / revertir

  async install(p: CatalogPlugin, asset: PluginPlatformAsset, onProgress?: (f: number) => void): Promise<InstalledRecord> {
    const archive = await this.download(asset, onProgress)
    const { stage, items } = await this.extract(archive)
    const reg = this.registry()
    const backup = join(this.d.backupsDir, p.id, `${Date.now()}`)
    const moved: [string, string][] = []
    const placed: string[] = []
    try {
      mkdirSync(this.d.pluginsDir, { recursive: true })
      for (const [name, src] of items) {
        const dest = join(this.d.pluginsDir, name)
        if (existsSync(dest)) {
          mkdirSync(backup, { recursive: true })
          const bk = join(backup, name)
          renameSync(dest, bk)
          moved.push([bk, dest])
        }
        cpSync(src, dest, { recursive: true, verbatimSymlinks: true })
        placed.push(dest)
        if (this.d.platform === 'darwin') await run('xattr', ['-dr', 'com.apple.quarantine', dest]).catch(() => undefined)
      }
      if (moved.length) writeFileSync(join(backup, 'companion-plugin.json'), JSON.stringify({ id: p.id, version: reg[p.id]?.version ?? 'desconocida', paths: moved.map(([, d]) => d) }))
    } catch (e) {
      // Deshacer: quitar lo copiado y devolver lo anterior a su sitio.
      for (const d of placed) rmSync(d, { recursive: true, force: true })
      for (const [bk, dest] of moved) if (existsSync(bk)) renameSync(bk, dest)
      this.d.log.error('Instalación de plugin fallida; revertida', { id: p.id, e: String(e) })
      const code = (e as NodeJS.ErrnoException).code
      throw new AppError(
        'PLUGIN_INSTALL_FAILED',
        String(e),
        code === 'EPERM' || code === 'EACCES' ? `No tengo permiso para escribir en ${this.d.pluginsDir}. Abre OBS Companion como administrador para instalar plugins.` : undefined
      )
    } finally {
      rmSync(stage, { recursive: true, force: true })
      rmSync(archive, { force: true })
    }
    const rec: InstalledRecord = { version: p.version, installedAt: Date.now(), paths: placed }
    this.saveRegistry({ ...reg, [p.id]: rec })
    this.d.log.info('Plugin instalado', { id: p.id, version: p.version, paths: placed })
    return rec
  }

  /** Vuelve a la versión anterior guardada en la última instalación. */
  rollback(id: string): string {
    const dir = join(this.d.backupsDir, id)
    const last = existsSync(dir) ? readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a))[0] : undefined
    if (!last) throw new AppError('PLUGIN_NO_BACKUP')
    const bdir = join(dir, last)
    const meta = JSON.parse(readFileSync(join(bdir, 'companion-plugin.json'), 'utf8')) as { version: string; paths: string[] }
    const reg = this.registry()
    for (const p of reg[id]?.paths ?? []) rmSync(p, { recursive: true, force: true })
    for (const dest of meta.paths) {
      rmSync(dest, { recursive: true, force: true })
      renameSync(join(bdir, basename(dest)), dest)
    }
    rmSync(bdir, { recursive: true, force: true })
    this.saveRegistry({ ...reg, [id]: { version: meta.version, installedAt: Date.now(), paths: meta.paths } })
    return meta.version
  }

  /** Desinstala moviendo los archivos a la carpeta de copias (se puede revertir). */
  uninstall(id: string): void {
    const reg = this.registry()
    const rec = reg[id]
    if (!rec) throw new AppError('INVALID_INPUT', 'plugin no instalado por la app')
    const backup = join(this.d.backupsDir, id, `${Date.now()}`)
    mkdirSync(backup, { recursive: true })
    const paths = rec.paths.filter((p) => existsSync(p))
    for (const p of paths) renameSync(p, join(backup, basename(p)))
    writeFileSync(join(backup, 'companion-plugin.json'), JSON.stringify({ id, version: rec.version, paths }))
    const { [id]: _gone, ...rest } = reg
    this.saveRegistry(rest)
  }

  hasBackup(id: string): boolean {
    const dir = join(this.d.backupsDir, id)
    return existsSync(dir) && readdirSync(dir).some((n) => /^\d+$/.test(n))
  }
}

function findAll(root: string, pred: (p: string, isDir: boolean) => boolean, depth = 0): string[] {
  if (depth > 8) return []
  const out: string[] = []
  for (const n of readdirSync(root)) {
    const p = join(root, n)
    const st = statSync(p)
    if (pred(p, st.isDirectory())) out.push(p)
    else if (st.isDirectory()) out.push(...findAll(p, pred, depth + 1))
  }
  return out
}

/** Quita bundles anidados dentro de otros bundles. */
function topLevel(paths: string[]): string[] {
  return paths.filter((p) => !paths.some((o) => o !== p && p.startsWith(o + '/')))
}

/**
 * Detecta la estructura de un zip de plugin para Windows y la convierte al formato de OBS 33.
 * Devuelve [nombre de carpeta destino, carpeta preparada].
 */
export function windowsLayout(stage: string): [string, string][] {
  const out: [string, string][] = []
  // a) Estructura "legacy portable": obs-plugins/64bit/<x>.dll + data/obs-plugins/<x>/
  const legacyBins = findAll(stage, (p, isDir) => !isDir && /[\\/]obs-plugins[\\/]64bit[\\/][^\\/]+\.dll$/i.test(p))
  if (legacyBins.length) {
    const binDir = dirname(legacyBins[0]!)
    const root = dirname(dirname(binDir))
    const dataRoot = join(root, 'data', 'obs-plugins')
    const pluginNames = existsSync(dataRoot) ? readdirSync(dataRoot) : []
    const mainDlls = legacyBins.filter((b) => pluginNames.includes(basename(b, '.dll')))
    const mains = mainDlls.length ? mainDlls : legacyBins.slice(0, 1)
    for (const dll of mains) {
      const name = basename(dll, '.dll')
      const prepared = join(stage, '__oc', name)
      mkdirSync(prepared, { recursive: true })
      // Todas las DLL de la carpeta (dependencias incluidas) junto a la principal.
      for (const f of readdirSync(binDir)) if (/\.(dll|pdb)$/i.test(f) && (mains.length === 1 || basename(f, '.dll') === name || !pluginNames.includes(basename(f, '.dll')))) cpSync(join(binDir, f), join(prepared, f))
      const data = join(dataRoot, name)
      if (existsSync(data)) cpSync(data, join(prepared, 'data'), { recursive: true })
      out.push([name, prepared])
    }
    return out
  }
  // b) Estructura ProgramData: <x>/bin/64bit/<x>.dll (+ data) o <x>/<x>.dll (+ data)
  const dlls = findAll(stage, (p, isDir) => !isDir && /\.dll$/i.test(p))
  for (const dll of dlls) {
    const name = basename(dll, '.dll')
    const parent = dirname(dll)
    const root = /[\\/]bin[\\/]64bit$/i.test(parent) ? dirname(dirname(parent)) : parent
    if (basename(root).toLowerCase() === name.toLowerCase() && !out.some(([, r]) => r === root)) out.push([basename(root), root])
  }
  if (!out.length) throw new AppError('PLUGIN_INSTALL_FAILED', 'Estructura de zip no reconocida')
  return out
}
