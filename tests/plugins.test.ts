import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import catalogJson from '../resources/plugins-catalog.json'
import type { CatalogPlugin } from '../src/shared/features'
import { compareVersions, isAllowedUrl, pluginView, validateCatalog } from '../src/main/plugins/catalog'
import { PluginInstaller, windowsLayout } from '../src/main/plugins/installer'
import { nullLogger } from '../src/main/logger'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `oc-${p}-`))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('Catálogo', () => {
  it('el catálogo incluido es válido, de GitHub y con SHA-256', () => {
    const c = validateCatalog(catalogJson)
    expect(c.plugins.length).toBeGreaterThanOrEqual(8)
    for (const p of c.plugins) {
      expect(p.mac ?? p.win).toBeTruthy()
      for (const a of [p.mac, p.win].filter(Boolean)) {
        expect(isAllowedUrl(a!.url)).toBe(true)
        expect(a!.sha256).toMatch(/^[a-f0-9]{64}$/)
      }
    }
    expect(c.plugins.find((p) => p.id === 'distroav')?.minObs).toBe('31.1.1')
  })

  it('descarta entradas con URL ajena o huella inválida', () => {
    const good = { asset: 'a.zip', url: 'https://github.com/o/r/releases/download/v1/a.zip', sha256: 'a'.repeat(64), size: 10 }
    const c = validateCatalog({
      schemaVersion: 1,
      catalogVersion: '1',
      generatedAt: 'x',
      plugins: [
        { id: 'ok', name: 'Ok', repo: 'o/r', version: '1.0.0', minObs: '30.0.0', mac: good, win: { ...good, url: 'https://evil.example/a.zip' } },
        { id: 'BAD ID', name: 'x', repo: 'o/r', version: '1', minObs: '30.0', mac: good, win: null },
        { id: 'nohash', name: 'x', repo: 'o/r', version: '1', minObs: '30.0', mac: { ...good, sha256: 'xyz' }, win: null }
      ]
    })
    expect(c.plugins.map((p) => p.id)).toEqual(['ok', 'nohash'])
    expect(c.plugins[0]!.win).toBeNull()
    expect(c.plugins[1]!.mac).toBeNull()
    expect(() => validateCatalog({ schemaVersion: 2 })).toThrow()
  })

  it('versiones y compatibilidad', () => {
    expect(compareVersions('33.0.3', '31.1.1')).toBe(1)
    expect(compareVersions('v1.2', '1.2.0')).toBe(0)
    expect(compareVersions('0.7.4.5', '0.7.4.10')).toBe(-1)
    const p = validateCatalog(catalogJson).plugins.find((x) => x.id === 'distroav')!
    expect(pluginView(p, 'darwin', 'arm64', '30.2.0', null, false).state).toBe('incompatible')
    expect(pluginView(p, 'darwin', 'arm64', '33.0.3', null, false).state).toBe('not_installed')
    expect(pluginView(p, 'darwin', 'arm64', '33.0.3', { version: '6.0.0', installedAt: 0, paths: [] }, true).state).toBe('update_available')
    expect(pluginView(p, 'linux', 'x64', '33.0.3', null, false).state).toBe('incompatible')
  })
})

describe('Estructura de zips de Windows', () => {
  it('convierte la estructura antigua obs-plugins/64bit + data/obs-plugins/<x> al formato de OBS 33', () => {
    const st = tmp('lay')
    mkdirSync(join(st, 'obs-plugins', '64bit'), { recursive: true })
    mkdirSync(join(st, 'data', 'obs-plugins', 'distroav', 'locale'), { recursive: true })
    writeFileSync(join(st, 'obs-plugins', '64bit', 'distroav.dll'), 'dll')
    writeFileSync(join(st, 'obs-plugins', '64bit', 'helper.dll'), 'dep')
    writeFileSync(join(st, 'data', 'obs-plugins', 'distroav', 'locale', 'es-ES.ini'), 'x')
    const out = windowsLayout(st)
    expect(out.map(([n]) => n)).toEqual(['distroav'])
    const root = out[0]![1]
    expect(readdirSync(root).sort()).toEqual(['data', 'distroav.dll', 'helper.dll'])
    expect(existsSync(join(root, 'data', 'locale', 'es-ES.ini'))).toBe(true)
  })

  it('acepta <x>/bin/64bit/<x>.dll (ProgramData) tal cual', () => {
    const st = tmp('lay2')
    mkdirSync(join(st, 'move-transition', 'bin', '64bit'), { recursive: true })
    mkdirSync(join(st, 'move-transition', 'data'), { recursive: true })
    writeFileSync(join(st, 'move-transition', 'bin', '64bit', 'move-transition.dll'), 'dll')
    expect(windowsLayout(st)).toEqual([['move-transition', join(st, 'move-transition')]])
  })

  it('rechaza zips sin plugin reconocible', () => {
    const st = tmp('lay3')
    writeFileSync(join(st, 'readme.txt'), 'x')
    expect(() => windowsLayout(st)).toThrow()
  })
})

describe('Instalador (descarga, huella, instalación, revertir)', () => {
  let server: Server
  let base = ''
  const files = new Map<string, Buffer>()
  afterAll(() => server?.close())

  async function start() {
    server = createServer((req, res) => {
      const b = files.get(req.url ?? '')
      if (!b) return res.writeHead(404).end()
      res.writeHead(200, { 'Content-Length': b.length }).end(b)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  }

  function makeZip(version: string): Buffer {
    const src = tmp('zipsrc')
    mkdirSync(join(src, 'demo', 'bin', '64bit'), { recursive: true })
    mkdirSync(join(src, 'demo', 'data'), { recursive: true })
    writeFileSync(join(src, 'demo', 'bin', '64bit', 'demo.dll'), `dll ${version}`)
    writeFileSync(join(src, 'demo', 'data', 'v.txt'), version)
    const zip = join(tmp('zip'), 'demo.zip')
    execFileSync('tar', ['-a', '-cf', zip, '--format', 'zip', '-C', src, 'demo'])
    return readFileSync(zip)
  }

  it('instala, actualiza guardando la anterior, revierte y desinstala', async () => {
    await start()
    const root = tmp('inst')
    const inst = new PluginInstaller({
      platform: 'win32',
      pluginsDir: join(root, 'plugins'),
      workDir: join(root, 'work'),
      backupsDir: join(root, 'backups'),
      registryFile: join(root, 'reg.json'),
      log: nullLogger,
      allowAnyUrl: true
    })
    const v1 = makeZip('1.0.0')
    const v2 = makeZip('2.0.0')
    files.set('/v1.zip', v1)
    files.set('/v2.zip', v2)
    const plugin = (version: string, buf: Buffer, path: string): CatalogPlugin => ({
      id: 'demo',
      name: 'Demo',
      description: '',
      repo: 'o/demo',
      homepage: '',
      version,
      publishedAt: '',
      minObs: '30.0.0',
      mac: null,
      win: { asset: 'demo.zip', url: `${base}${path}`, sha256: sha(buf), size: buf.length }
    })

    const p1 = plugin('1.0.0', v1, '/v1.zip')
    await inst.install(p1, p1.win!)
    const dataFile = join(root, 'plugins', 'demo', 'data', 'v.txt')
    expect(readFileSync(dataFile, 'utf8')).toBe('1.0.0')
    expect(inst.registry().demo?.version).toBe('1.0.0')
    expect(inst.presentOnDisk(p1)).toBe(true)

    const p2 = plugin('2.0.0', v2, '/v2.zip')
    await inst.install(p2, p2.win!)
    expect(readFileSync(dataFile, 'utf8')).toBe('2.0.0')
    expect(inst.hasBackup('demo')).toBe(true)

    expect(inst.rollback('demo')).toBe('1.0.0')
    expect(readFileSync(dataFile, 'utf8')).toBe('1.0.0')
    expect(inst.registry().demo?.version).toBe('1.0.0')

    inst.uninstall('demo')
    expect(existsSync(join(root, 'plugins', 'demo'))).toBe(false)
    expect(inst.registry().demo).toBeUndefined()
    // Desinstalar también es reversible.
    inst.rollback('demo')
    expect(readFileSync(dataFile, 'utf8')).toBe('1.0.0')
    // Sin archivos temporales colgando.
    expect(readdirSync(join(root, 'work')).length).toBe(0)
  })

  it('una huella distinta NO instala nada', async () => {
    const root = tmp('inst2')
    const inst = new PluginInstaller({ platform: 'win32', pluginsDir: join(root, 'plugins'), workDir: join(root, 'work'), backupsDir: join(root, 'b'), registryFile: join(root, 'r.json'), log: nullLogger, allowAnyUrl: true })
    const buf = files.get('/v1.zip')!
    await expect(inst.download({ asset: 'demo.zip', url: `${base}/v1.zip`, sha256: 'b'.repeat(64), size: buf.length })).rejects.toMatchObject({ code: 'PLUGIN_CHECKSUM' })
    expect(existsSync(join(root, 'plugins'))).toBe(false)
    expect(readdirSync(join(root, 'work')).length).toBe(0)
  })

  it('sin allowAnyUrl sólo descarga de GitHub', async () => {
    const root = tmp('inst3')
    const inst = new PluginInstaller({ platform: 'win32', pluginsDir: join(root, 'p'), workDir: join(root, 'w'), backupsDir: join(root, 'b'), registryFile: join(root, 'r.json'), log: nullLogger })
    await expect(inst.download({ asset: 'x.zip', url: `${base}/v1.zip`, sha256: 'a'.repeat(64), size: 10 })).rejects.toMatchObject({ code: 'PLUGIN_DOWNLOAD_FAILED' })
  })

  it.runIf(process.platform === 'darwin')('macOS: expande un .pkg real y copia el bundle .plugin sin cuarentena', async () => {
    const src = tmp('pkgsrc')
    const bundle = join(src, 'payload', 'demo.plugin', 'Contents', 'MacOS')
    mkdirSync(bundle, { recursive: true })
    writeFileSync(join(bundle, 'demo'), 'bin')
    const pkg = join(tmp('pkg'), 'demo.pkg')
    execFileSync('pkgbuild', ['--quiet', '--root', join(src, 'payload'), '--identifier', 'com.example.demo', '--version', '1.0', '--install-location', '/tmp/oc-never', pkg])
    const buf = readFileSync(pkg)
    files.set('/demo.pkg', buf)
    const root = tmp('instmac')
    const inst = new PluginInstaller({ platform: 'darwin', pluginsDir: join(root, 'plugins'), workDir: join(root, 'work'), backupsDir: join(root, 'b'), registryFile: join(root, 'r.json'), log: nullLogger, allowAnyUrl: true })
    const p: CatalogPlugin = { id: 'demo', name: 'Demo', description: '', repo: 'o/d', homepage: '', version: '1.0', publishedAt: '', minObs: '30.0', win: null, mac: { asset: 'demo.pkg', url: `${base}/demo.pkg`, sha256: sha(buf), size: buf.length } }
    const rec = await inst.install(p, p.mac!)
    expect(rec.paths).toEqual([join(root, 'plugins', 'demo.plugin')])
    expect(statSync(join(root, 'plugins', 'demo.plugin', 'Contents', 'MacOS', 'demo')).isFile()).toBe(true)
    const xattrs = execFileSync('xattr', [join(root, 'plugins', 'demo.plugin')]).toString()
    expect(xattrs).not.toMatch(/quarantine/)
  })
})
