/**
 * Fase 5: biblioteca de recursos.
 * ZIP seguro, tipo real de archivo, anti-SSRF, y la biblioteca real con ffmpeg
 * (criterio de aceptación: carpeta con 50 sonidos y 20 GIFs, buscados y con volumen igualado).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFileType, CONSENT_VERSION, needsConsent, sniff, validateAssetPatch, warnOnExport } from '../src/shared/library'
import { checkUrl, FetchBlocked, isPublicAddress, safeDownload } from '../src/main/library/fetch'
import { readZip, safeEntryName, writeZip, ZipError } from '../src/main/library/zip'
import { LibraryService, parseLoudnorm } from '../src/main/library/library'
import { ffmpegCandidates } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))
const ffprobe = ffmpeg?.replace(/ffmpeg(\.exe)?$/, (_m, e) => `ffprobe${e ?? ''}`)
const tmp = () => mkdtempSync(join(tmpdir(), 'oc-lib-'))

/** Construye un ZIP "a mano" con un nombre de entrada arbitrario (para probar rutas peligrosas). */
function rawZip(name: string, data: Buffer, opts: { symlink?: boolean; badCrc?: boolean } = {}): Buffer {
  const z = writeZip([{ name: 'x', data }])
  // Sustituye el nombre "x" por el peligroso en cabecera local y central (misma longitud no hace falta: se reconstruye).
  const nb = Buffer.from(name)
  const lhLen = 30
  const body = z.subarray(lhLen + 1, z.readUInt32LE(z.length - 6))
  const lh = Buffer.from(z.subarray(0, lhLen))
  lh.writeUInt16LE(nb.length, 26)
  if (opts.badCrc) lh.writeUInt32LE(1, 14)
  const cdStart = z.readUInt32LE(z.length - 6)
  const ch = Buffer.from(z.subarray(cdStart, cdStart + 46))
  ch.writeUInt16LE(nb.length, 28)
  if (opts.badCrc) ch.writeUInt32LE(1, 16)
  if (opts.symlink) ch.writeUInt32LE((0o120777 << 16) >>> 0, 38)
  const local = Buffer.concat([lh, nb, body])
  const cd = Buffer.concat([ch, nb])
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(local.length, 16)
  return Buffer.concat([local, cd, end])
}

describe('ZIP seguro', () => {
  it('escribe y lee (ida y vuelta)', () => {
    const big = Buffer.alloc(100_000, 7)
    const z = writeZip([
      { name: 'a/b.txt', data: Buffer.from('hola') },
      { name: 'c.bin', data: big }
    ])
    const r = readZip(z)
    expect(r.map((e) => e.name)).toEqual(['a/b.txt', 'c.bin'])
    expect(r[1]!.data.equals(big)).toBe(true)
    // El sistema lo entiende (unzip de macOS/Linux)
    const d = tmp()
    writeFileSync(join(d, 'p.zip'), z)
    try {
      execFileSync('unzip', ['-q', join(d, 'p.zip'), '-d', join(d, 'out')])
      expect(readFileSync(join(d, 'out', 'a', 'b.txt'), 'utf8')).toBe('hola')
    } catch (e) {
      if (!String(e).includes('ENOENT')) throw e
    }
  })
  it('nombres peligrosos', () => {
    expect(safeEntryName('../x')).toBeNull()
    expect(safeEntryName('a/../../x')).toBeNull()
    expect(safeEntryName('/etc/passwd')).toBeNull()
    expect(safeEntryName('C:\\Windows\\x')).toBeNull()
    expect(safeEntryName('..\\..\\x')).toBeNull()
    expect(safeEntryName('./a/./b')).toBe('a/b')
  })
  it('rechaza ZIP con "..", rutas absolutas, enlaces simbólicos y CRC incorrecto', () => {
    const d = Buffer.from('contenido')
    expect(() => readZip(rawZip('../../evil.txt', d))).toThrow(ZipError)
    expect(() => readZip(rawZip('/tmp/evil.txt', d))).toThrow(ZipError)
    expect(() => readZip(rawZip('link', d, { symlink: true }))).toThrow(/simbólico/)
    expect(() => readZip(rawZip('ok.txt', d, { badCrc: true }))).toThrow(/CRC/)
    expect(readZip(rawZip('ok.txt', d))[0]!.name).toBe('ok.txt')
  })
  it('rechaza bombas de compresión', () => {
    const z = writeZip([{ name: 'bomba.bin', data: Buffer.alloc(50_000_000) }])
    expect(() => readZip(z)).toThrow(/demasiado grande/)
    expect(() => readZip(z, { maxEntries: 10, maxTotalBytes: 1000, maxEntryBytes: 10_000_000, maxRatio: 1e9 })).toThrow(/demasiado grande/)
    expect(() => readZip(Buffer.from('no es un zip'))).toThrow(ZipError)
  })
})

describe('Tipo real de archivo', () => {
  it('detecta por contenido y no por extensión', () => {
    expect(sniff(Buffer.from('GIF89a......'))).toBe('gif')
    expect(sniff(Buffer.from('ID3\x04\x00'))).toBe('mp3')
    expect(sniff(Buffer.from('MZ\x90\x00 programa'))).toBeNull()
    expect(checkFileType('.mp3', sniff(Buffer.from('MZ\x90\x00 programa')))).toMatch(/no es un audio/)
    expect(checkFileType('.png', 'mp3')).toMatch(/dice ser/)
    expect(checkFileType('.exe', 'mp3')).toMatch(/extensión/)
    expect(checkFileType('.gif', 'gif')).toBeNull()
    expect(checkFileType('.mp4', 'mp4')).toBeNull()
  })
  it('valida lo que se edita desde la interfaz', () => {
    const p = validateAssetPatch({ name: ' Risa\u0000 ', category: 'Inventada', tags: ['A', 'a', 'b'], licenseStatus: 'pirata', favorite: 'si' })
    expect(p).toEqual({ name: 'Risa', tags: ['a', 'b'] })
  })
})

describe('Anti-SSRF', () => {
  it('direcciones privadas y especiales', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1'])
      expect(isPublicAddress(ip), ip).toBe(false)
    for (const ip of ['8.8.8.8', '1.1.1.1', '151.101.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true)
  })
  it('sólo http/https y sin credenciales', () => {
    expect(() => checkUrl('file:///etc/passwd')).toThrow(FetchBlocked)
    expect(() => checkUrl('ftp://x.com/a.mp3')).toThrow(FetchBlocked)
    expect(() => checkUrl('https://user:pw@x.com/a.mp3')).toThrow(FetchBlocked)
    expect(() => checkUrl('nada')).toThrow(FetchBlocked)
    expect(checkUrl('https://x.com/a.mp3').host).toBe('x.com')
  })
  it('bloquea localhost, redes privadas y nombres que resuelven a ellas', async () => {
    const d = tmp()
    await expect(safeDownload('http://127.0.0.1:1/a.mp3', join(d, 'a'), { maxBytes: 1000 })).rejects.toThrow(/red privada/)
    await expect(safeDownload('http://[::1]:1/a.mp3', join(d, 'a'), { maxBytes: 1000 })).rejects.toThrow(/red privada/)
    await expect(safeDownload('http://localhost:1/a.mp3', join(d, 'a'), { maxBytes: 1000 })).rejects.toThrow(/red privada/)
    // DNS que devuelve una pública y una privada: se rechaza (todas deben ser públicas).
    const resolve = async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }]
    await expect(safeDownload('http://mixto.example/a.mp3', join(d, 'a'), { maxBytes: 1000, resolve })).rejects.toThrow(/red privada/)
    const meta = async () => [{ address: '169.254.169.254', family: 4 }]
    await expect(safeDownload('http://metadata.example/latest', join(d, 'a'), { maxBytes: 1000, resolve: meta })).rejects.toThrow(/red privada/)
  })

  let server: http.Server
  let base = ''
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/grande') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
        res.end(Buffer.alloc(5000))
      } else if (req.url === '/a-ftp') {
        res.writeHead(302, { Location: 'ftp://x.com/a' }).end()
      } else if (req.url === '/a-cred') {
        res.writeHead(302, { Location: 'http://u:p@127.0.0.1/a' }).end()
      } else if (req.url === '/bucle') {
        res.writeHead(302, { Location: '/bucle' }).end()
      } else res.writeHead(404).end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server.close())

  it('tamaño máximo, redirecciones comprobadas y límite de saltos', async () => {
    const d = tmp()
    const o = { maxBytes: 1000, allowPrivate: true }
    await expect(safeDownload(`${base}/grande`, join(d, 'a'), o)).rejects.toThrow(/demasiado grande/)
    await expect(safeDownload(`${base}/a-ftp`, join(d, 'a'), o)).rejects.toThrow(/http o https/)
    await expect(safeDownload(`${base}/a-cred`, join(d, 'a'), o)).rejects.toThrow(/contraseña/)
    await expect(safeDownload(`${base}/bucle`, join(d, 'a'), o)).rejects.toThrow(/redirecciones/)
  })
})

describe('Aviso de derechos (reglas)', () => {
  it('una vez, siempre o nunca; y vuelve a preguntar si cambia el texto', () => {
    expect(needsConsent({ consent: null, warnMode: 'una-vez' })).toBe(true)
    expect(needsConsent({ consent: { version: CONSENT_VERSION, acceptedAt: 1 }, warnMode: 'una-vez' })).toBe(false)
    expect(needsConsent({ consent: { version: CONSENT_VERSION - 1, acceptedAt: 1 }, warnMode: 'una-vez' })).toBe(true)
    expect(needsConsent({ consent: { version: CONSENT_VERSION, acceptedAt: 1 }, warnMode: 'siempre' })).toBe(true)
    expect(needsConsent({ consent: null, warnMode: 'nunca' })).toBe(false)
    expect(warnOnExport({ consent: null, warnMode: 'nunca' })).toBe(false)
    expect(warnOnExport({ consent: null, warnMode: 'una-vez' })).toBe(true)
  })
  it('parseLoudnorm lee el JSON de ffmpeg', () => {
    const m = parseLoudnorm('x\n[Parsed_loudnorm_0 @ 0x1] \n{\n"input_i" : "-21.75",\n"input_tp" : "-18.06",\n"input_lra" : "0.00",\n"input_thresh" : "-31.75",\n"target_offset" : "0.05"\n}\n')
    expect(m).toEqual({ input_i: -21.75, input_tp: -18.06, input_lra: 0, input_thresh: -31.75, target_offset: 0.05 })
    expect(parseLoudnorm('sin json')).toBeNull()
  })
})

/** Mide la sonoridad integrada (LUFS) con loudnorm en modo medida. */
function lufsOf(file: string): number {
  const r = spawnSync(ffmpeg!, ['-hide_banner', '-nostats', '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], { encoding: 'utf8' })
  return parseLoudnorm(r.stderr)?.input_i ?? NaN
}

describe.skipIf(!ffmpeg)('Biblioteca real con ffmpeg', () => {
  const root = tmp()
  const src = tmp()
  let lib: LibraryService
  let server: http.Server
  let base = ''

  beforeAll(async () => {
    lib = new LibraryService({
      rootDir: join(root, 'library'),
      log: nullLogger,
      tools: () => ({ ffmpeg: ffmpeg!, ffprobe: ffprobe! }),
      env: { FREESOUND_API_KEY: 'clave-fs', GIPHY_API_KEY: 'clave-gp' },
      fetchOverrides: { allowPrivate: true }
    })
    lib.start()
    // 50 sonidos con volúmenes muy distintos y 20 GIFs animados con transparencia.
    const snd = join(src, 'pack', 'sonidos')
    const gif = join(src, 'pack', 'gifs', 'sub')
    mkdirSync(snd, { recursive: true })
    mkdirSync(gif, { recursive: true })
    const names = ['risa', 'aplausos', 'error', 'whoosh', 'susto']
    for (let i = 0; i < 50; i++) {
      const vol = [0.02, 0.1, 0.4, 0.9][i % 4]
      const ext = ['wav', 'mp3', 'ogg', 'flac'][i % 4]
      execFileSync(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${200 + i * 23}:d=${0.6 + (i % 5) * 0.3},volume=${vol}`, join(snd, `${names[i % 5]}-${i}.${ext}`)])
    }
    for (let i = 0; i < 20; i++) {
      execFileSync(ffmpeg!, [
        '-v', 'error', '-y', '-f', 'lavfi',
        '-i', `color=c=black@0:s=96x96:r=10:d=1,format=rgba,geq=r='255*lt(X,48)':g=${i * 12}:b='255*gte(X,48)':a='255*between(X,20+mod(N*3,30),60)*between(Y,24,72)'`,
        '-filter_complex', '[0]split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128',
        join(gif, `reaccion-${i}.gif`)
      ])
    }
    // Archivos que deben rechazarse
    writeFileSync(join(snd, 'virus.mp3'), Buffer.from('MZ\x90\x00 esto no es audio'))
    writeFileSync(join(snd, 'notas.txt'), 'hola')

    server = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x')
      if (u.pathname === '/sonido.mp3') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
        res.end(readFileSync(join(snd, 'aplausos-1.mp3')))
      } else if (u.pathname === '/pagina.gif') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<html>no soy un gif</html>')
      } else if (u.pathname === '/apiv2/search/') {
        expect(u.searchParams.get('filter')).toBe('license:"Creative Commons 0"')
        expect(u.searchParams.get('token')).toBe('clave-fs')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            results: [
              { id: 1, name: 'Campana', license: 'http://creativecommons.org/publicdomain/zero/1.0/', username: 'ana', duration: 1.2, previews: { 'preview-hq-mp3': `${base}/sonido.mp3?fs` } },
              { id: 2, name: 'Con atribución', license: 'http://creativecommons.org/licenses/by/4.0/', username: 'b', duration: 1, previews: { 'preview-hq-mp3': `${base}/x.mp3` } }
            ]
          })
        )
      } else if (u.pathname === '/v1/gifs/search') {
        expect(u.searchParams.get('api_key')).toBe('clave-gp')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'abc', title: 'Baile', username: 'gp', images: { original: { url: `${base}/gif.gif` }, fixed_height_small: { url: `${base}/gif.gif` } } }] }))
      } else if (u.pathname === '/gif.gif') {
        res.writeHead(200, { 'Content-Type': 'image/gif' })
        res.end(readFileSync(join(gif, 'reaccion-3.gif')))
      } else res.writeHead(404).end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 120_000)
  afterAll(() => {
    lib.stop()
    server.close()
  })

  it('criterio: importa una carpeta con 50 sonidos y 20 GIFs, todo catalogado y con volumen igualado', async () => {
    const t0 = Date.now()
    const r = await lib.importPaths([join(src, 'pack')])
    expect(r.added).toBe(70)
    expect(r.rejected.map((x) => x.name).sort()).toEqual(['notas.txt', 'virus.mp3'])
    expect(lib.state().count).toBe(70)
    const sounds = lib.list({ kind: 'sonido' })
    const anims = lib.list({ kind: 'animacion' })
    expect(sounds).toHaveLength(50)
    expect(anims).toHaveLength(20)
    // Categorías automáticas por nombre
    expect(lib.list({ category: 'Risas' })).toHaveLength(10)
    expect(lib.list({ category: 'Transiciones' })).toHaveLength(10)
    // Búsqueda por texto
    expect(lib.list({ text: 'aplausos' })).toHaveLength(10)
    expect(lib.list({ text: 'reaccion 1' }).length).toBeGreaterThan(0)
    // Volumen igualado: los muy bajos y los muy altos acaban cerca de -16 LUFS.
    for (const a of sounds.slice(0, 8)) {
      expect(a.loudness).toBe(-16)
      const l = lufsOf(lib.filePath(a.id)!)
      expect(Math.abs(l - -16), `${a.name}: ${l}`).toBeLessThan(1.6)
    }
    // Miniatura (forma de onda) y vista previa
    for (const a of [...sounds.slice(0, 3), ...anims.slice(0, 3)]) expect(existsSync(lib.mediaFile(a.id, 'thumb')!)).toBe(true)
    console.log(`importación de 70 recursos: ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  }, 300_000)

  it('el GIF se convierte a WebM VP9 con transparencia', () => {
    const a = lib.list({ kind: 'animacion' })[0]!
    const f = lib.filePath(a.id)!
    expect(f.endsWith('.webm')).toBe(true)
    expect(a.width).toBe(96)
    const px = (x: number, y: number) => execFileSync(ffmpeg!, ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', f, '-frames:v', '1', '-vf', `format=rgba,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-'])
    expect(px(2, 2)[3]).toBeLessThan(10) // esquina transparente
    expect(px(40, 48)[3]).toBeGreaterThan(240) // contenido opaco
  })

  it('no duplica (hash) y el tipo real manda', async () => {
    const r = await lib.importPaths([join(src, 'pack', 'sonidos')])
    expect(r.added).toBe(0)
    expect(r.duplicates).toBe(50)
  }, 120_000)

  it('favoritos, edición y quitar', () => {
    const [a, b] = lib.list({ kind: 'sonido' })
    lib.update(a!.id, { favorite: true, tags: ['meme', 'Top'], licenseStatus: 'libre', name: 'Mi risa' })
    lib.update(b!.id, { favorite: true })
    expect(lib.favorites().map((x) => x.id)).toEqual(expect.arrayContaining([a!.id, b!.id]))
    expect(lib.list({ favorites: true })).toHaveLength(2)
    expect(lib.list({ onlyFree: true }).map((x) => x.id)).toEqual([a!.id])
    expect(lib.list({ text: 'top' })[0]!.name).toBe('Mi risa')
    lib.markUsed(b!.id)
    expect(lib.list({ recent: true })[0]!.id).toBe(b!.id)
    expect(lib.mediaFile('../../etc', 'file')).toBeNull()
    expect(lib.mediaFile('0123456789abcdef', 'file')).toBeNull()
    const f = lib.filePath(b!.id)!
    lib.remove(b!.id)
    expect(existsSync(f)).toBe(false)
    expect(lib.get(b!.id)).toBeNull()
  })

  it('exporta un pack y otra biblioteca lo importa con sus datos (manifest.json)', async () => {
    const free = lib.list({ onlyFree: true })
    const ids = [...free.map((a) => a.id), ...lib.list({ kind: 'animacion' }).slice(0, 2).map((a) => a.id)]
    const pack = join(tmp(), 'pack.zip')
    expect(lib.exportPack(ids, pack)).toBe(3)
    const other = new LibraryService({ rootDir: join(tmp(), 'lib2'), log: nullLogger, tools: () => ({ ffmpeg: ffmpeg!, ffprobe: ffprobe! }) })
    other.start()
    const r = await other.importPaths([pack])
    expect(r.added).toBe(3)
    const mine = other.list({ text: 'mi risa' })
    expect(mine).toHaveLength(1)
    expect(mine[0]!.licenseStatus).toBe('libre')
    expect(mine[0]!.tags).toEqual(['meme', 'top'])
    other.stop()
  }, 120_000)

  it('importa por enlace directo y rechaza lo que no es multimedia', async () => {
    const before = lib.state().count
    const r = await lib.importUrl(`${base}/sonido.mp3`)
    // Es el mismo audio que aplausos-1.mp3 → repetido
    expect(r.duplicates).toBe(1)
    await expect(lib.importUrl(`${base}/pagina.gif`)).rejects.toMatchObject({ code: 'LIBRARY_URL' })
    await expect(lib.importUrl('http://127.0.0.1:1/x.mp3'.replace('127.0.0.1', '[::1]'))).rejects.toMatchObject({ code: 'LIBRARY_URL' })
    expect(lib.state().count).toBe(before)
  }, 60_000)

  it('sin permiso de red privada, el enlace local se bloquea (anti-SSRF)', async () => {
    const strict = new LibraryService({ rootDir: join(tmp(), 'lib3'), log: nullLogger, tools: () => ({ ffmpeg: ffmpeg!, ffprobe: ffprobe! }) })
    strict.start()
    await expect(strict.importUrl(`${base}/sonido.mp3`)).rejects.toThrow(/red privada/)
    expect(strict.state().online).toEqual({ freesound: false, giphy: false })
    strict.stop()
  })

  it('Freesound (sólo CC0) y GIPHY con su clave del entorno', async () => {
    const withApi = new LibraryService({
      rootDir: join(tmp(), 'lib4'),
      log: nullLogger,
      tools: () => ({ ffmpeg: ffmpeg!, ffprobe: ffprobe! }),
      env: { FREESOUND_API_KEY: 'clave-fs', GIPHY_API_KEY: 'clave-gp' },
      fetchOverrides: { allowPrivate: true },
      apiBase: { freesound: base, giphy: base }
    })
    withApi.start()
    expect(withApi.state().online).toEqual({ freesound: true, giphy: true })
    const fs = await withApi.searchOnline('freesound', 'campana')
    expect(fs.map((x) => x.name)).toEqual(['Campana'])
    expect(JSON.stringify(fs)).not.toContain('clave-fs')
    await withApi.downloadOnline(fs[0]!.id)
    const got = withApi.list({ text: 'campana' })[0]!
    expect(got.licenseStatus).toBe('libre')
    expect(got.attribution).toContain('ana')
    const gp = await withApi.searchOnline('giphy', 'baile')
    await withApi.downloadOnline(gp[0]!.id)
    const g = withApi.list({ text: 'baile' })[0]!
    expect(g.kind).toBe('animacion')
    expect(g.licenseStatus).toBe('desconocida')
    expect(g.source).toBe('giphy:abc')
    withApi.stop()
  }, 60_000)

  it('aviso: se guarda la aceptación con fecha y versión, y "no volver a preguntar"', () => {
    expect(lib.state().settings.consent).toBeNull()
    lib.acceptConsent(false)
    const s = lib.state().settings
    expect(s.consent?.version).toBe(CONSENT_VERSION)
    expect(needsConsent(s)).toBe(false)
    // Persiste en disco
    const again = new LibraryService({ rootDir: join(root, 'library'), log: nullLogger, tools: () => null })
    expect(again.state().settings.consent?.version).toBe(CONSENT_VERSION)
    lib.acceptConsent(true)
    expect(lib.state().settings.warnMode).toBe('nunca')
    lib.setWarnMode('siempre')
    expect(needsConsent(lib.state().settings)).toBe(true)
  })

  it('contenido de arranque sintético y libre', async () => {
    const fresh = new LibraryService({ rootDir: join(tmp(), 'lib5'), log: nullLogger, tools: () => ({ ffmpeg: ffmpeg!, ffprobe: ffprobe! }) })
    fresh.start()
    expect(await fresh.seedStarter()).toBe(8)
    const all = fresh.list()
    expect(all.every((a) => a.licenseStatus === 'libre' && a.source === 'sintético')).toBe(true)
    expect(all.map((a) => a.name)).toEqual(expect.arrayContaining(['Whoosh', 'Pop', 'Ding', 'Bass drop', 'Flecha', 'Círculo de resalte']))
    expect(await fresh.seedStarter()).toBe(0)
    fresh.stop()
  }, 60_000)
})
