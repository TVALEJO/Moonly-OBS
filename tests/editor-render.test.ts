/**
 * Render real con ffmpeg sobre un vídeo sintético (lavfi) y comprobación con ffprobe y píxeles:
 * cada píxel del MP4 debe tener el color que la geometría de la vista previa dice que tendrá.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { composition, type Placement } from '../src/shared/editor/geometry'
import { initHistory, pushHistory, undo } from '../src/shared/editor/history'
import { timelineDuration, type EditorProject } from '../src/shared/editor/model'
import { applyTemplate, builtInTemplates, removeItem, splitAt } from '../src/shared/editor/templates'
import { EditorService, ffmpegCandidates } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))
const W = 1280
const H = 720
// Cuadrantes: arriba-izq rojo, arriba-der verde, abajo-izq azul, abajo-der amarillo.
const QUAD: Record<string, [number, number, number]> = { tl: [255, 0, 0], tr: [0, 255, 0], bl: [0, 0, 255], br: [255, 255, 0] }
const quadAt = (sx: number, sy: number) => QUAD[(sy < H / 2 ? 't' : 'b') + (sx < W / 2 ? 'l' : 'r')]!

/** Lo que la vista previa dibuja en (x, y): la capa superior que lo cubre, mapeada al original. */
function expectedAt(layers: Placement[], x: number, y: number): [number, number, number] | null {
  for (const l of [...layers].reverse()) {
    const { out, crop } = l
    if (x < out.x || y < out.y || x >= out.x + out.w || y >= out.y + out.h) continue
    if (l.shape === 'circle') {
      const nx = (x - out.x - out.w / 2) / (out.w / 2)
      const ny = (y - out.y - out.h / 2) / (out.h / 2)
      if (nx * nx + ny * ny > 1) continue
    }
    const sx = crop.x + ((x - out.x + 0.5) * crop.w) / out.w
    const sy = crop.y + ((y - out.y + 0.5) * crop.h) / out.h
    // Lejos de los bordes de los cuadrantes (el escalado mezcla colores en la frontera).
    if (Math.abs(sx - W / 2) < 12 || Math.abs(sy - H / 2) < 12) return null
    return quadAt(sx, sy)
  }
  return null
}

function frameRgb(file: string, atSec: number): Buffer {
  return execFileSync(ffmpeg!, ['-v', 'error', '-ss', String(atSec), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 })
}

describe.runIf(!!ffmpeg)('Editor: render real (ffmpeg + ffprobe)', () => {
  let root: string
  let clips: string
  let clip: string
  let svc: EditorService

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'oc-ed-'))
    clips = join(root, 'Desktop', 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    clip = join(clips, 'Clip sintético.mp4')
    const lavfi = `color=c=red:s=${W}x${H}:r=30:d=4,drawbox=x=${W / 2}:y=0:w=${W / 2}:h=${H / 2}:color=lime:t=fill,drawbox=x=0:y=${H / 2}:w=${W / 2}:h=${H / 2}:color=blue:t=fill,drawbox=x=${W / 2}:y=${H / 2}:w=${W / 2}:h=${H / 2}:color=yellow:t=fill`
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', lavfi, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip])
    svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger })
    await svc.start()
  }, 60_000)

  it('abre el clip, aplica plantilla, edita, deshace, cierra y reabre, exporta y el MP4 coincide con la vista previa', async () => {
    expect(svc.state().ffmpeg.ok).toBe(true)
    let p: EditorProject = await svc.open(clip)
    expect(p.source).toMatchObject({ width: W, height: H, hasAudio: true })
    expect(p.source.durationMs).toBeGreaterThan(3900)
    // Plantilla Top Split con la cámara en el cuadrante superior derecho.
    p = { ...p, regions: { gameplay: { x: 0, y: 0, w: 1, h: 1 }, camera: { x: 0.5, y: 0, w: 0.5, h: 0.5 } } }
    p = applyTemplate(p, builtInTemplates(p).find((t) => t.id === 'top-split')!)
    let h = initHistory(p)
    // Edición: cortar a 1 s y borrar el primer trozo → 3 s.
    const cut = splitAt(h.present, 'video', h.present.tracks.video[0]!.id, 1000)
    h = pushHistory(h, removeItem(cut, 'video', cut.tracks.video[0]!.id))
    expect(timelineDuration(h.present)).toBeLessThan(3100)
    // Otra edición que se deshace.
    h = pushHistory(h, applyTemplate(h.present, builtInTemplates(h.present).find((t) => t.id === 'blur')!))
    h = undo(h)
    expect(h.present.templateId).toBe('top-split')
    svc.save(h.present)

    // Cerrar y reabrir (otra instancia del servicio): el proyecto sigue igual.
    const svc2 = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger })
    await svc2.start()
    const reopened = await svc2.open(clip)
    expect(reopened.tracks).toEqual(h.present.tracks)
    expect(reopened.layers).toEqual(h.present.layers)
    expect(svc2.state().projects.length).toBe(1)

    // Exportar.
    await svc2.render(reopened.id)
    const job = await svc2.waitRender(reopened.id)
    expect(job.status).toBe('done')
    expect(job.output!.startsWith(join(clips, 'Editados'))).toBe(true)

    // ffprobe: 1080×1920, duración de la línea de tiempo, audio presente.
    const info = JSON.parse(execFileSync(ffmpeg!.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', job.output!]).toString())
    const v = info.streams.find((s: any) => s.codec_type === 'video')
    expect([v.width, v.height]).toEqual([1080, 1920])
    expect(info.streams.some((s: any) => s.codec_type === 'audio')).toBe(true)
    expect(Math.abs(Number(info.format.duration) * 1000 - timelineDuration(reopened))).toBeLessThan(120)

    // Píxeles: el MP4 coincide con lo que dibuja la vista previa (misma geometría).
    const layers = composition(reopened).layers
    const rgb = frameRgb(job.output!, 1)
    let checked = 0
    for (let y = 20; y < 1920; y += 37) {
      for (let x = 20; x < 1080; x += 41) {
        const exp = expectedAt(layers, x, y)
        if (!exp) continue
        const i = (y * 1080 + x) * 3
        const got = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!]
        for (let c = 0; c < 3; c++) expect(Math.abs(got[c]! - exp[c]!), `(${x},${y}) ${got} vs ${exp}`).toBeLessThan(40)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(500)
  }, 120_000)

  it('cámara circular: dentro del círculo es la cámara, en las esquinas de su caja no', async () => {
    let p = svc.load(EditorService.idFor(realpathSync(clip)))
    p = applyTemplate(p, builtInTemplates(p).find((t) => t.id === 'circle-cam')!)
    svc.save(p)
    await svc.render(p.id)
    const job = await svc.waitRender(p.id)
    expect(job.status).toBe('done')
    const cam = composition(p).layers.find((l) => l.source === 'camera')!
    const rgb = frameRgb(job.output!, 1)
    const px = (x: number, y: number) => {
      const i = (y * 1080 + x) * 3
      return [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!]
    }
    const center = px(cam.out.x + cam.out.w / 2, cam.out.y + cam.out.h / 2)
    expect(center[1]).toBeGreaterThan(200) // verde (cuadrante de la cámara)
    expect(center[0]).toBeLessThan(60)
    const corner = px(cam.out.x + 6, cam.out.y + 6)
    // La esquina es fondo desenfocado, que no es verde puro.
    expect(corner[1]! < 200 || corner[0]! > 60).toBe(true)
  }, 120_000)

  it('rechaza clips fuera de "Clips OBS" y proyectos manipulados', async () => {
    const outside = join(root, 'fuera.mp4')
    writeFileSync(outside, 'x')
    await expect(svc.open(outside)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(svc.open(join(clips, '..', '..', 'fuera.mp4'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(svc.open(join(clips, 'no-existe.mp4'))).rejects.toMatchObject({ code: 'EDITOR_NOT_FOUND' })
    const p = svc.load(EditorService.idFor(realpathSync(clip)))
    // Aunque la interfaz mande otra ruta de origen, se conserva la de disco.
    svc.save({ ...p, source: { ...p.source, clip: '/etc/passwd' } })
    expect(svc.load(p.id).source.clip).toBe(p.source.clip)
    expect(() => svc.save({ ...p, tracks: { ...p.tracks, music: [{ id: 'm1', startMs: 0, durationMs: 1000, asset: 'noexiste.mp3', inMs: 0, assetDurationMs: 1000, volume: 1 }] } })).toThrow()
    expect(svc.mediaFile('asset', p.id, '../project.json')).toBeNull()
    expect(svc.mediaFile('proxy', '../../etc', undefined)).toBeNull()
  })

  it('importa audio al proyecto y lo mezcla en el render', async () => {
    const wav = join(root, 'pitido.wav')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', wav])
    const id = EditorService.idFor(realpathSync(clip))
    const a = await svc.importAudio(id, wav)
    expect(a.asset).toBe('pitido.wav')
    expect(a.durationMs).toBeGreaterThan(900)
    await expect(svc.importAudio(id, join(root, 'fuera.mp4'))).rejects.toMatchObject({ code: 'EDITOR_MEDIA' })
    const { addAudio } = await import('../src/shared/editor/templates')
    svc.save(addAudio(svc.load(id), 'sfx', a.asset, a.durationMs, 500).project)
    await svc.render(id)
    expect((await svc.waitRender(id)).status).toBe('done')
  }, 120_000)
})

describe.runIf(!!ffmpeg)('Editor: vista previa tras cerrar a medias', () => {
  it('al cargar un proyecto sin proxy (quedó proxy.tmp.mp4) se vuelve a preparar', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-px-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const clip = join(clips, 'Partida.mp4')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', clip])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger })
    await svc.start()
    const id = (await svc.open(clip)).id
    svc.cancel(id) // no afecta al proxy; sólo para dejar claro que no hay render
    // Simula el cierre a medias: sin proxy.mp4 y con un temporal.
    const dir = join(root, 'editor', 'projects', id)
    for (let i = 0; i < 100 && !existsSync(join(dir, 'proxy.mp4')); i++) await new Promise((r) => setTimeout(r, 100))
    rmSync(join(dir, 'proxy.mp4'), { force: true })
    writeFileSync(join(dir, 'proxy.tmp.mp4'), 'a medias')
    const svc2 = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger })
    await svc2.start()
    expect(svc2.state().proxies[id]).toBeUndefined()
    svc2.load(id)
    for (let i = 0; i < 100 && svc2.state().proxies[id] !== 'ready'; i++) await new Promise((r) => setTimeout(r, 100))
    expect(svc2.state().proxies[id]).toBe('ready')
    expect(existsSync(join(dir, 'proxy.mp4'))).toBe(true)
  }, 60_000)
})
