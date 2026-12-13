/**
 * Aviso de derechos: el diálogo se muestra y se recuerda, cancelar no inserta, el resumen lista los
 * elementos correctos, "sin esos elementos" renderiza sin ellos (sin tocar el proyecto) y anti-SSRF.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exportWarnNeeded, rightsSummaryText, unverifiedItems, withoutItems } from '../src/shared/editor/rights'
import { createProject, type EditorProject } from '../src/shared/editor/model'
import { addAudio, addLibraryItem, type LibraryInsert } from '../src/shared/editor/templates'
import { CONSENT_VERSION, needsConsent, withConsent, type LibrarySettings } from '../src/shared/library'
import { checkUrl, isPublicAddress } from '../src/main/library/fetch'
import { EditorService, ffmpegCandidates } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))
const base = (): EditorProject => createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1080, height: 1920, durationMs: 10_000, fps: 30, hasAudio: true })
const ins = (id: string, kind: LibraryInsert['kind'], status: 'libre' | 'atribucion' | 'desconocida'): LibraryInsert => ({
  asset: `${id}.${kind === 'imagen' ? 'png' : 'm4a'}`,
  kind,
  durationMs: kind === 'imagen' ? 0 : 900,
  width: kind === 'imagen' ? 256 : 0,
  height: kind === 'imagen' ? 256 : 0,
  lib: { id: id.padEnd(16, '0'), name: `Recurso ${id}`, licenseStatus: status }
})

describe('Aviso al importar o insertar', () => {
  it('se muestra la primera vez y se recuerda; "siempre" y "nunca" mandan', () => {
    const s: LibrarySettings = { consent: null, warnMode: 'una-vez' }
    expect(needsConsent(s)).toBe(true)
    const accepted = { ...s, consent: { version: CONSENT_VERSION, acceptedAt: Date.now() } }
    expect(needsConsent(accepted)).toBe(false)
    expect(needsConsent({ ...accepted, consent: { version: CONSENT_VERSION - 1, acceptedAt: 1 } })).toBe(true) // texto nuevo → se vuelve a preguntar
    expect(needsConsent({ ...accepted, warnMode: 'siempre' })).toBe(true)
    expect(needsConsent({ ...s, warnMode: 'nunca' })).toBe(false)
  })
  it('cancelar no inserta; aceptar sí; lo libre no pregunta', async () => {
    let asked = 0
    let ran = 0
    const run = async () => ++ran
    expect(await withConsent('desconocida', async () => (asked++, false), run)).toBeNull()
    expect(ran).toBe(0)
    expect(await withConsent('desconocida', async () => (asked++, true), run)).toBe(1)
    expect(await withConsent('libre', async () => (asked++, false), run)).toBe(2)
    expect(await withConsent('atribucion', async () => (asked++, false), run)).toBe(3)
    expect(asked).toBe(2)
  })
})

describe('Resumen al exportar', () => {
  const proj = () => {
    let p = base()
    p = addLibraryItem(p, ins('a', 'imagen', 'desconocida'), 3000).project
    p = addLibraryItem(p, ins('b', 'imagen', 'libre'), 1000).project
    p = addLibraryItem(p, ins('c', 'sonido', 'desconocida'), 500).project
    p = addLibraryItem(p, ins('d', 'sonido', 'atribucion'), 700).project
    p = addAudio(p, 'music', 'mi-musica.m4a', 5000, 0).project // archivo propio, no viene de la biblioteca
    return p
  }
  it('lista justo los elementos sin verificar, en orden de aparición', () => {
    const items = unverifiedItems(proj())
    expect(items.map((i) => [i.track, i.name])).toEqual([
      ['sfx', 'Recurso c'],
      ['stickers', 'Recurso a']
    ])
    expect(rightsSummaryText(items.length)).toBe('Este video usa 2 elementos con derechos no verificados')
    expect(rightsSummaryText(1)).toBe('Este video usa 1 elemento con derechos no verificados')
  })
  it('usa el estado actual de la biblioteca si ha cambiado', () => {
    const items = unverifiedItems(proj(), (id) => (id.startsWith('a') ? 'libre' : id.startsWith('b') ? 'desconocida' : undefined))
    expect(items.map((i) => i.name)).toEqual(['Recurso c', 'Recurso b'])
  })
  it('"sin esos elementos" no toca el proyecto', () => {
    const p = proj()
    const before = JSON.stringify(p)
    const q = withoutItems(p, unverifiedItems(p))
    expect(JSON.stringify(p)).toBe(before)
    expect(q.tracks.stickers.map((s) => s.lib?.name)).toEqual(['Recurso b'])
    expect(q.tracks.sfx.map((s) => s.lib?.name)).toEqual(['Recurso d'])
    expect(q.tracks.music).toHaveLength(1)
  })
  it('modos: siempre / una vez / no avisar', () => {
    expect(exportWarnNeeded('siempre', 2, true)).toBe(true)
    expect(exportWarnNeeded('una-vez', 2, false)).toBe(true)
    expect(exportWarnNeeded('una-vez', 2, true)).toBe(false)
    expect(exportWarnNeeded('nunca', 2, false)).toBe(false)
    expect(exportWarnNeeded('siempre', 0, false)).toBe(false)
  })
})

describe('Importar por enlace: anti-SSRF', () => {
  it('rechaza esquemas, credenciales y direcciones internas', () => {
    expect(() => checkUrl('file:///etc/passwd')).toThrow()
    expect(() => checkUrl('ftp://example.com/a.mp3')).toThrow()
    expect(() => checkUrl('https://user:pw@example.com/a.mp3')).toThrow()
    for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.10', '172.16.0.1', '169.254.169.254', '::1', 'fc00::1', '::ffff:127.0.0.1', '0.0.0.0', '100.64.0.1']) expect(isPublicAddress(ip), ip).toBe(false)
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true)
  })
})

describe.skipIf(!ffmpeg)('Con ffmpeg real', () => {
  it('"Exportar sin esos elementos" renderiza sin el sticker sin verificar y el proyecto sigue igual', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-rights-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const f = join(clips, 'negro.mp4')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:r=30:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', f])
    const png = join(root, 'rojo.png')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=256x256', '-frames:v', '1', png])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources') })
    await svc.start()
    const sum = await svc.library.importPaths([png], { licenseStatus: 'desconocida' })
    expect(sum.added).toBe(1)
    const asset = svc.library.list({})[0]!
    const id = (await svc.open(f)).id
    let p = svc.load(id)
    p = { ...p, layers: [{ id: 'g', source: 'gameplay', rect: { x: 0, y: 0, w: 1, h: 1 }, shape: 'rect', visible: true }], background: { kind: 'color', color: '#000000', blur: 0 } }
    const st = addLibraryItem(p, svc.addLibraryAsset(id, asset.id), 0)
    p = { ...st.project, tracks: { ...st.project.tracks, stickers: st.project.tracks.stickers.map((s) => ({ ...s, durationMs: 3000, animIn: 'none' as const, fadeOutMs: 0, x: 0.5, y: 0.5 })) } }
    svc.save(p)
    expect(svc.rightsSummary(id).map((i) => i.name)).toEqual([asset.name])

    const pix = (file: string) => {
      const out = execFileSync(ffmpeg!, ['-v', 'error', '-ss', '1.5', '-i', file, '-frames:v', '1', '-vf', 'crop=2:2:539:959', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
      return [out[0]!, out[1]!, out[2]!]
    }
    await svc.render(id)
    const all = await svc.waitRender(id)
    expect(all.status).toBe('done')
    expect(pix(all.output!)[0]).toBeGreaterThan(200) // con el sticker rojo
    await svc.renderWithoutUnverified(id)
    const without = await svc.waitRender(id)
    expect(without.status).toBe('done')
    expect(basename(without.output!)).toMatch(/sin elementos sin verificar/)
    expect(pix(without.output!)[0]).toBeLessThan(30) // sin él
    // El proyecto guardado sigue teniendo el sticker.
    expect(svc.load(id).tracks.stickers).toHaveLength(1)
    // Si en la biblioteca pasa a "Libre", ya no aparece en el resumen.
    svc.library.update(asset.id, { licenseStatus: 'libre' })
    expect(svc.rightsSummary(id)).toEqual([])
    svc.stop()
  }, 120_000)
})
