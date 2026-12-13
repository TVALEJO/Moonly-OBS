/**
 * Auto-actualización: semver, sin internet, ETag, checksum inválido, ZIP peligroso, trabajo en curso,
 * flujo completo con una release falsa servida en local y el auxiliar real (bash), rollback, datos de
 * usuario intactos, copias de seguridad y git pull --ff-only.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareSemver, isNewer, parseSemver, parseSha256File, pickUpdate, validateUpdateConfig, type GhRelease } from '../src/shared/update'
import { extractSafe, installInfo, UpdateService, type UpdaterDeps } from '../src/main/update/updater'
import { readZip, writeZip, ZipError } from '../src/main/library/zip'
import { nullLogger } from '../src/main/logger'

const HELPERS = resolve(__dirname, '../resources/updater')
const canBash = process.platform !== 'win32' && existsSync('/bin/bash') && existsSync('/usr/bin/zip')

describe('Semver', () => {
  it('compara como semver, no como texto', () => {
    expect(isNewer('0.10.0', '0.9.0')).toBe(true)
    expect(isNewer('v1.0.0', '0.99.99')).toBe(true)
    expect(isNewer('0.9.0', '0.9.0')).toBe(false)
    expect(isNewer('0.9.0', '0.10.0')).toBe(false)
    // Orden del propio semver.org: 1.0.0-alpha < alpha.1 < alpha.beta < beta < beta.2 < beta.11 < rc.1 < 1.0.0
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
    for (let i = 1; i < order.length; i++) expect(compareSemver(parseSemver(order[i - 1]!)!, parseSemver(order[i]!)!), order[i]).toBe(-1)
    expect(compareSemver(parseSemver('1.0.0+build.5')!, parseSemver('1.0.0')!)).toBe(0)
    for (const bad of ['1.0', '01.0.0', '1.0.0-01', 'latest', '']) expect(parseSemver(bad), bad).toBeNull()
  })
  it('configuración: repo validado y valores por defecto', () => {
    expect(validateUpdateConfig({})).toMatchObject({ mode: 'preguntar', beta: false, intervalHours: 6 })
    expect(validateUpdateConfig({ repo: '../../etc', intervalHours: 0 })).toMatchObject({ repo: 'TVALEJO/Moonly-OBS', intervalHours: 1 })
    expect(validateUpdateConfig({ repo: 'yo/mi-app', mode: 'auto', beta: true }).repo).toBe('yo/mi-app')
  })
})

const asset = (name: string, id = 1) => ({ id, name, size: 10, browser_download_url: `https://x/${name}`, url: `https://api/${id}` })
const rel = (tag: string, o: Partial<GhRelease> = {}, files = [`OBS-Companion-${tag.replace(/^v/, '')}-mac-universal.zip`]): GhRelease => ({
  tag_name: tag,
  name: tag,
  body: `Cambios de ${tag}`,
  draft: false,
  prerelease: false,
  html_url: `https://github.com/o/r/releases/tag/${tag}`,
  published_at: null,
  assets: files.flatMap((f, i) => [asset(f, i * 2 + 1), asset(`${f}.sha256`, i * 2 + 2)]),
  ...o
})
const MAC = /^OBS-Companion-.+-mac-universal\.zip$/

describe('Elegir release', () => {
  it('la más nueva por semver; prereleases sólo con beta; sin borradores ni sin .sha256', () => {
    const list = [rel('v0.9.5'), rel('v0.10.0'), rel('v0.11.0-beta.1', { prerelease: true }), rel('v0.12.0', { draft: true }), { ...rel('v0.13.0'), assets: [asset('OBS-Companion-0.13.0-mac-universal.zip')] }]
    expect(pickUpdate(list, '0.9.0', false, MAC)?.version).toBe('0.10.0')
    expect(pickUpdate(list, '0.9.0', true, MAC)?.version).toBe('0.11.0-beta.1')
    expect(pickUpdate(list, '0.10.0', false, MAC)).toBeNull()
    expect(pickUpdate([rel('v1.0.0', {}, ['OBS-Companion-1.0.0-windows-x64.zip'])], '0.9.0', false, MAC)).toBeNull()
  })
  it('lee el .sha256', () => {
    const h = 'a'.repeat(64)
    expect(parseSha256File(`${h}  app.zip\n`, 'app.zip')).toBe(h)
    expect(parseSha256File(`${h.toUpperCase()}`, 'app.zip')).toBe(h)
    expect(parseSha256File(`${h}  otro.zip`, 'app.zip')).toBeNull()
    expect(parseSha256File('hola', 'app.zip')).toBeNull()
  })
  it('installInfo: .app en macOS, carpeta en Windows, git en desarrollo', () => {
    expect(installInfo({ platform: 'darwin', exePath: '/Applications/OBS Companion.app/Contents/MacOS/OBS Companion', isPackaged: true, appPath: '', resourcesDir: '/r' })).toMatchObject({ appRoot: '/Applications/OBS Companion.app', launch: ['/usr/bin/open', '-n', '/Applications/OBS Companion.app'] })
    expect(installInfo({ platform: 'win32', exePath: 'C:\\Users\\a\\AppData\\Local\\Programs\\OBS Companion\\OBS Companion.exe', isPackaged: true, appPath: '', resourcesDir: 'r' }).launch).toHaveLength(1)
    expect(installInfo({ platform: 'darwin', exePath: '/x', isPackaged: false, appPath: resolve(__dirname, '..'), resourcesDir: '/r' }).appRoot).toBeNull()
  })
})

describe('Extracción segura', () => {
  it('rechaza "..", rutas absolutas y enlaces que salen de la carpeta', () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-ex-'))
    const bad = (name: string) => {
      const buf = writeZip([{ name: 'ok.txt', data: Buffer.from('x') }])
      // writeZip no deja escribir nombres peligrosos: se cambia el nombre a mano en el buffer.
      const n = buf.indexOf('ok.txt')
      const n2 = buf.indexOf('ok.txt', n + 1)
      const out = Buffer.from(buf)
      if (name.length !== 6) throw new Error('nombre de 6')
      out.write(name, n, 'latin1')
      out.write(name, n2, 'latin1')
      return out
    }
    expect(() => readZip(bad('../a.x'))).toThrow(ZipError)
    expect(() => readZip(bad('/etc/p'))).toThrow(ZipError)
    expect(() => readZip(bad('C:\\a.x'))).toThrow(ZipError)
    const d = join(root, 'dst')
    expect(() => extractSafe([{ name: 'App.app/l', data: Buffer.alloc(0), link: '../../../etc' }], d)).toThrow(/enlace peligroso/)
    expect(() => extractSafe([{ name: 'App.app/l', data: Buffer.alloc(0), link: '/etc/passwd' }], d)).toThrow(/enlace peligroso/)
    // Un enlace bueno hacia dentro, y después nadie escribe a través de él (en Windows crear enlaces pide permisos especiales).
    if (process.platform === 'win32') return
    extractSafe([{ name: 'App.app/Versions/A/f', data: Buffer.from('1') }, { name: 'App.app/Versions/Current', data: Buffer.alloc(0), link: 'A' }], d)
    expect(readlinkSync(join(d, 'App.app/Versions/Current'))).toBe('A')
    expect(() => extractSafe([{ name: 'App.app/Versions/Current/g', data: Buffer.from('2') }], d)).toThrow(/a través de un enlace/)
  })
})

// ------------------------------------------------------------------ GitHub falso

interface Fake {
  server: Server
  base: string
  hits: { url: string; inm: string | null; auth: string | null }[]
  set(o: { releases?: GhRelease[]; files?: Record<string, Buffer> }): void
}

async function fakeGithub(): Promise<Fake> {
  let releases: GhRelease[] = []
  let files: Record<string, Buffer> = {}
  const hits: Fake['hits'] = []
  const server = createServer((req, res) => {
    const url = req.url ?? ''
    hits.push({ url, inm: (req.headers['if-none-match'] as string) ?? null, auth: (req.headers.authorization as string) ?? null })
    const latest = /^\/repos\/o\/r\/releases\/latest$/.test(url)
    const list = /^\/repos\/o\/r\/releases\?per_page=\d+$/.test(url)
    if (latest || list) {
      const body = JSON.stringify(latest ? releases.find((r) => !r.draft && !r.prerelease) ?? null : releases)
      if (latest && !releases.length) return res.writeHead(404).end('{}')
      const etag = `"${createHash('sha1').update(body).digest('hex')}"`
      if (req.headers['if-none-match'] === etag) return res.writeHead(304, { etag }).end()
      return res.writeHead(200, { etag, 'content-type': 'application/json' }).end(body)
    }
    // Descargas: /dl/<nombre> redirige a /cdn/<nombre> (como GitHub → su CDN).
    const m = /^\/(dl|cdn)\/(.+)$/.exec(url)
    if (m && m[1] === 'dl') return res.writeHead(302, { location: `/cdn/${m[2]}` }).end()
    if (m && files[decodeURIComponent(m[2]!)]) {
      const b = files[decodeURIComponent(m[2]!)]!
      return res.writeHead(200, { 'content-length': b.length }).end(b)
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    server,
    base,
    hits,
    set(o) {
      if (o.releases) releases = o.releases
      if (o.files) files = o.files
    }
  }
}

/** Release falsa con ZIP (y su .sha256) servida por el GitHub falso. */
function publish(f: Fake, version: string, zip: Buffer, shaOverride?: string) {
  const name = `OBS-Companion-${version}-mac-universal.zip`
  const sha = shaOverride ?? createHash('sha256').update(zip).digest('hex')
  const a = (n: string, id: number, size: number) => ({ id, name: n, size, browser_download_url: `${f.base}/dl/${encodeURIComponent(n)}`, url: `${f.base}/repos/o/r/releases/assets/${id}` })
  f.set({
    releases: [{ tag_name: `v${version}`, name: `Versión ${version}`, body: '- Cosas nuevas', draft: false, prerelease: false, html_url: `https://github.com/o/r/releases/tag/v${version}`, published_at: null, assets: [a(name, 1, zip.length), a(`${name}.sha256`, 2, 100)] }],
    files: { [name]: zip, [`${name}.sha256`]: Buffer.from(`${sha}  ${name}\n`) }
  })
}

/** Una "app" de mentira: OBS Companion.app con version.txt, un ejecutable y un enlace interno. */
function makeAppZip(dir: string, version: string): Buffer {
  const src = join(dir, `src-${version}`)
  const app = join(src, 'OBS Companion.app')
  mkdirSync(join(app, 'Contents/Frameworks/F.framework/Versions/A'), { recursive: true })
  writeFileSync(join(app, 'version.txt'), version)
  writeFileSync(join(app, 'Contents/Frameworks/F.framework/Versions/A/F'), '#!/bin/sh\necho hola\n', { mode: 0o755 })
  execFileSync('/bin/ln', ['-s', 'A', join(app, 'Contents/Frameworks/F.framework/Versions/Current')])
  const out = join(dir, `app-${version}.zip`)
  execFileSync('/usr/bin/zip', ['-qry', out, 'OBS Companion.app'], { cwd: src })
  return readFileSync(out)
}

describe.skipIf(!canBash)('Servicio de actualización (release falsa en local)', () => {
  let f: Fake
  beforeAll(async () => {
    f = await fakeGithub()
  })
  afterAll(() => f.server.close())

  const setup = (o: Partial<UpdaterDeps> & { launchScript?: string } = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'oc-upd-'))
    const apps = join(root, 'Applications')
    const appRoot = join(apps, 'OBS Companion.app')
    mkdirSync(appRoot, { recursive: true })
    writeFileSync(join(appRoot, 'version.txt'), '0.9.0')
    const userData = join(root, 'userData')
    mkdirSync(join(userData, 'editor'), { recursive: true })
    writeFileSync(join(userData, 'editor', 'proyecto.json'), '{"mi":"proyecto"}')
    writeFileSync(join(userData, 'settings.json'), '{"tema":"oscuro"}')
    const launch = o.launchScript ? ['/bin/bash', o.launchScript] : []
    const spawned: { cmd: string; args: string[] }[] = []
    const svc = new UpdateService({
      dataDir: join(userData, 'updates'),
      current: '0.9.0',
      platform: 'darwin',
      arch: 'arm64',
      install: { appRoot, launch, helperDir: HELPERS, gitDir: null },
      log: nullLogger,
      token: () => null,
      busy: () => null,
      quit: () => undefined,
      apiBase: f.base,
      allowHttp: true,
      pid: 999_999, // proceso que ya no existe: "la app se ha cerrado"
      healthTimeoutSec: 3,
      spawnHelper: (cmd, args) => {
        spawned.push({ cmd, args })
        const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000 })
        if (r.status !== 0 && r.status !== 2) throw new Error(`auxiliar: ${r.status} ${r.stderr}`)
      },
      ...o
    })
    svc.setConfig({ repo: 'o/r' })
    return { root, appRoot, userData, svc, spawned }
  }

  it('sin internet: calla al comprobar solo, informa si lo pide la persona', async () => {
    const { svc } = setup({ apiBase: 'http://127.0.0.1:9' })
    await svc.check(false)
    expect(svc.state()).toMatchObject({ phase: 'idle', candidate: null, message: null })
    await svc.check(true)
    expect(svc.state().message).toMatch(/No se pudo comprobar/)
  })

  it('usa ETag: la segunda consulta manda If-None-Match y recibe 304', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    publish(f, '0.10.0', makeAppZip(dir, '0.10.0'))
    const { svc } = setup()
    f.hits.length = 0
    await svc.check(true)
    await svc.check(true)
    const api = f.hits.filter((h) => h.url.endsWith('/releases/latest'))
    expect(api).toHaveLength(2)
    expect(api[0]!.inm).toBeNull()
    expect(api[1]!.inm).toMatch(/^"/)
    expect(svc.state()).toMatchObject({ phase: 'available', candidate: { version: '0.10.0', notes: '- Cosas nuevas' } })
    expect(api.every((h) => h.auth === null)).toBe(true) // sin token no se manda nada
  })

  it('checksum inválido: se descarta y se avisa', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    publish(f, '0.10.0', makeAppZip(dir, '0.10.0'), 'b'.repeat(64))
    const { svc, userData } = setup()
    await svc.check(true)
    await expect(svc.download()).rejects.toThrow()
    expect(svc.state().phase).toBe('error')
    expect(svc.state().message).toMatch(/SHA-256/)
    expect(existsSync(join(userData, 'updates', 'download'))).toBe(false)
    expect(existsSync(join(userData, 'updates', 'staging'))).toBe(false)
  })

  it('ZIP con un enlace que sale de la carpeta: rechazado sin escribir fuera', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    const src = join(dir, 'src')
    mkdirSync(join(src, 'OBS Companion.app'), { recursive: true })
    execFileSync('/bin/ln', ['-s', '../../../../../../../tmp', join(src, 'OBS Companion.app', 'fuera')])
    execFileSync('/usr/bin/zip', ['-qry', join(dir, 'm.zip'), 'OBS Companion.app'], { cwd: src })
    publish(f, '0.10.0', readFileSync(join(dir, 'm.zip')))
    const { svc } = setup()
    await svc.check(true)
    await expect(svc.download()).rejects.toThrow()
    expect(svc.state().message).toMatch(/no es seguro \(enlace peligroso/)
  })

  it('con un trabajo en curso no actualiza: espera y aplica al terminar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    publish(f, '0.10.0', makeAppZip(dir, '0.10.0'))
    let busy: string | null = 'una exportación en curso'
    const env = setup({ busy: () => busy, spawnHelper: (cmd, args) => env.spawned.push({ cmd, args }) })
    await env.svc.check(true)
    await env.svc.download()
    expect(() => env.svc.apply()).toThrow()
    expect(env.spawned).toHaveLength(0)
    env.svc.applyWhenFree()
    expect(env.svc.state()).toMatchObject({ phase: 'waiting', busy: 'una exportación en curso' })
    busy = null
    await new Promise((r) => setTimeout(r, 5600))
    expect(env.spawned).toHaveLength(1)
    expect(env.svc.state().phase).toBe('applying')
    env.svc.stop()
  }, 15_000)

  it('flujo completo: descarga, SHA-256, auxiliar real, relanza, salud OK; datos de usuario intactos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    publish(f, '0.10.0', makeAppZip(dir, '0.10.0'))
    // "Arrancar la app nueva" = escribir su archivo de salud (lo que hace UpdateService.start()).
    const launcher = join(dir, 'launch.sh')
    const env0 = setup()
    writeFileSync(launcher, `#!/bin/bash\nmkdir -p "${join(env0.userData, 'updates', 'health')}"\necho ok > "${join(env0.userData, 'updates', 'health', '0.10.0.ok')}"\n`)
    const { svc, appRoot, userData } = setup({ ...{}, launchScript: launcher, dataDir: join(env0.userData, 'updates'), install: { appRoot: env0.appRoot, launch: ['/bin/bash', launcher], helperDir: HELPERS, gitDir: null } })
    const before = { p: readFileSync(join(env0.userData, 'editor', 'proyecto.json'), 'utf8'), s: readFileSync(join(env0.userData, 'settings.json'), 'utf8') }
    await svc.check(true)
    await svc.download()
    expect(svc.state().phase).toBe('ready')
    svc.apply()
    expect(readFileSync(join(env0.appRoot, 'version.txt'), 'utf8')).toBe('0.10.0')
    // Permisos y enlaces de dentro del .app se conservan.
    expect(statSync(join(env0.appRoot, 'Contents/Frameworks/F.framework/Versions/A/F')).mode & 0o111).toBeTruthy()
    expect(lstatSync(join(env0.appRoot, 'Contents/Frameworks/F.framework/Versions/Current')).isSymbolicLink()).toBe(true)
    const result = JSON.parse(readFileSync(join(env0.userData, 'updates', 'result.json'), 'utf8'))
    expect(result).toMatchObject({ ok: true, version: '0.10.0', from: '0.9.0' })
    expect(readFileSync(join(env0.userData, 'editor', 'proyecto.json'), 'utf8')).toBe(before.p)
    expect(readFileSync(join(env0.userData, 'settings.json'), 'utf8')).toBe(before.s)
    // La copia de seguridad guarda la versión anterior.
    const backups = join(env0.userData, 'updates', 'backups')
    const b = execFileSync('/bin/ls', [backups], { encoding: 'utf8' }).trim().split('\n')
    expect(b).toHaveLength(1)
    expect(readFileSync(join(backups, b[0]!, 'version.txt'), 'utf8')).toBe('0.9.0')
    // La versión nueva, al arrancar, lee el resultado y lo cuenta.
    const next = new UpdateService({ dataDir: join(env0.userData, 'updates'), current: '0.10.0', platform: 'darwin', arch: 'arm64', install: { appRoot, launch: [], helperDir: HELPERS, gitDir: null }, log: nullLogger, token: () => null, busy: () => null, quit: () => undefined, apiBase: f.base, allowHttp: true })
    next.setConfig({ mode: 'desactivado' })
    next.start()
    expect(next.state().lastResult).toMatchObject({ ok: true, version: '0.10.0' })
    expect(next.state().message).toMatch(/Actualizada a la versión 0.10.0/)
    next.stop()
    void userData
  }, 30_000)

  it('rollback: si la versión nueva no da señales de vida, vuelve a la anterior', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-z-'))
    publish(f, '0.10.0', makeAppZip(dir, '0.10.0'))
    const launcher = join(dir, 'nada.sh')
    writeFileSync(launcher, '#!/bin/bash\nexit 0\n')
    const env = setup({ launchScript: launcher })
    await env.svc.check(true)
    await env.svc.download()
    env.svc.apply()
    expect(readFileSync(join(env.appRoot, 'version.txt'), 'utf8')).toBe('0.9.0')
    expect(JSON.parse(readFileSync(join(env.userData, 'updates', 'result.json'), 'utf8'))).toMatchObject({ ok: false, version: '0.10.0', from: '0.9.0' })
    expect(readFileSync(join(env.userData, 'editor', 'proyecto.json'), 'utf8')).toBe('{"mi":"proyecto"}')
    const again = new UpdateService({ dataDir: join(env.userData, 'updates'), current: '0.9.0', platform: 'darwin', arch: 'arm64', install: { appRoot: env.appRoot, launch: [], helperDir: HELPERS, gitDir: null }, log: nullLogger, token: () => null, busy: () => null, quit: () => undefined })
    again.setConfig({ mode: 'desactivado' })
    again.start()
    expect(again.state().message).toMatch(/no arrancó bien: se ha vuelto a la 0.9.0/)
    again.stop()
  }, 30_000)

  it('conserva sólo las 2 últimas copias de seguridad', () => {
    const { svc, userData } = setup()
    const dir = join(userData, 'updates', 'backups')
    for (let i = 0; i < 4; i++) {
      mkdirSync(join(dir, `0.${i}.0-${i}`), { recursive: true })
      utimesSync(join(dir, `0.${i}.0-${i}`), new Date(), new Date(Date.now() - (4 - i) * 60_000))
    }
    svc.pruneBackups()
    expect(execFileSync('/bin/ls', [dir], { encoding: 'utf8' }).trim().split('\n').sort()).toEqual(['0.2.0-2', '0.3.0-3'])
  })
})

describe.skipIf(!canBash || !existsSync('/usr/bin/git'))('Clon de git', () => {
  it('git pull --ff-only, y nada si hay cambios locales', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-git-'))
    const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' })
    mkdirSync(join(root, 'origin'))
    g(join(root, 'origin'), 'init', '-q', '-b', 'main')
    writeFileSync(join(root, 'origin', 'a.txt'), '1')
    g(join(root, 'origin'), 'add', '.')
    g(join(root, 'origin'), 'commit', '-qm', 'uno')
    g(root, 'clone', '-q', join(root, 'origin'), 'clone')
    writeFileSync(join(root, 'origin', 'a.txt'), '2')
    writeFileSync(join(root, 'origin', 'package-lock.json'), '{}')
    g(join(root, 'origin'), 'add', '.')
    g(join(root, 'origin'), 'commit', '-qm', 'dos')
    const clone = join(root, 'clone')
    const svc = new UpdateService({ dataDir: join(root, 'ud'), current: '0.9.0', platform: 'darwin', arch: 'arm64', install: { appRoot: null, launch: [], helperDir: HELPERS, gitDir: clone }, log: nullLogger, token: () => null, busy: () => null, quit: () => undefined })
    expect(svc.state().git).toBe(true)
    writeFileSync(join(clone, 'a.txt'), 'cambio local')
    expect(await svc.gitPull()).toMatch(/cambios locales/)
    expect(readFileSync(join(clone, 'a.txt'), 'utf8')).toBe('cambio local')
    g(clone, 'checkout', '-q', '--', 'a.txt')
    expect(await svc.gitPull()).toMatch(/npm install/)
    expect(readFileSync(join(clone, 'a.txt'), 'utf8')).toBe('2')
    const busy = new UpdateService({ dataDir: join(root, 'ud2'), current: '0.9.0', platform: 'darwin', arch: 'arm64', install: { appRoot: null, launch: [], helperDir: HELPERS, gitDir: clone }, log: nullLogger, token: () => null, busy: () => 'una transcripción en curso', quit: () => undefined })
    await expect(busy.gitPull()).rejects.toThrow()
  })
})
