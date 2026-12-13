/**
 * Fase 4: efectos (zoom, flash, vibración), ducking y reencuadre.
 * Las expresiones de ffmpeg se evalúan en JS y se comparan con lo que dibuja la vista previa;
 * después se renderiza con ffmpeg real y se mide el resultado.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cropOrigin, effectExprs, effectFrame, envelope, type EffectItem } from '../src/shared/editor/effects'
import { createProject, validateProject, type EditorProject } from '../src/shared/editor/model'
import { suggestFromFaces, verticalRegion } from '../src/shared/editor/reframe'
import { addEffect, applyFaceSuggestion, splitAt } from '../src/shared/editor/templates'
import { buildRenderPlan, duckFilter } from '../src/main/editor/renderPlan'
import { EditorService, ffmpegCandidates } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'
import { batchTargets } from '../src/shared/editor/presets'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))

/** Evalúa una expresión de ffmpeg (sólo las funciones que usamos) en el instante t. */
function evalExpr(expr: string, t: number): number {
  const between = (x: number, a: number, b: number) => (x >= a && x <= b ? 1 : 0)
  const trunc = Math.trunc
  // eslint-disable-next-line no-new-func
  return new Function('t', 'PI', 'sin', 'min', 'max', 'between', 'trunc', `return (${expr})`)(t, Math.PI, Math.sin, Math.min, Math.max, between, trunc)
}

const fx = (kind: EffectItem['kind'], startMs: number, durationMs: number, intensity = 0.6): EffectItem => ({ id: `${kind}${startMs}`, kind, startMs, durationMs, intensity })

describe('Efectos: vista previa y render usan la misma curva', () => {
  it('envolvente: sube, se mantiene y baja', () => {
    const z = fx('zoom', 1000, 900)
    expect(envelope(z, 0.9)).toBe(0)
    expect(envelope(z, 1.075)).toBeCloseTo(0.5, 5)
    expect(envelope(z, 1.4)).toBe(1)
    expect(envelope(z, 1.75)).toBeCloseTo(0.5, 5)
    expect(envelope(z, 2)).toBe(0)
  })

  it('las expresiones de ffmpeg dan lo mismo que effectFrame', () => {
    const list = [fx('zoom', 500, 900, 0.8), fx('shake', 1200, 600, 1), fx('zoom', 1300, 400, 0.3), fx('flash', 200, 300)]
    const e = effectExprs(list)!
    for (let t = 0; t < 2.5; t += 0.0333) {
      const f = effectFrame(list, t * 1000)
      expect(evalExpr(e.zoom, t)).toBeCloseTo(f.zoom, 6)
      expect(evalExpr(e.dx, t)).toBeCloseTo(f.dx, 4)
      expect(evalExpr(e.dy, t)).toBeCloseTo(f.dy, 4)
    }
    expect(effectExprs([fx('flash', 0, 300)])).toBeNull()
  })

  it('flash: opacidad = intensidad y baja linealmente', () => {
    const f = [fx('flash', 1000, 400, 0.8)]
    expect(effectFrame(f, 999).flash).toBe(0)
    expect(effectFrame(f, 1000).flash).toBeCloseTo(0.8)
    expect(effectFrame(f, 1200).flash).toBeCloseTo(0.4)
    expect(effectFrame(f, 1400).flash).toBe(0)
  })

  it('la vibración nunca enseña bordes: el recorte cabe siempre', () => {
    const list = [fx('shake', 0, 2000, 1)]
    for (let t = 0; t < 2000; t += 7) {
      const f = effectFrame(list, t)
      const o = cropOrigin(f)
      expect(Math.abs(o.x - ((1080 * f.zoom - 1080) / 2 + f.dx))).toBeLessThan(1e-9)
    }
  })

  it('proyectos antiguos: la pista de efectos sin tipo pasa a zoom; ducking 0,5 por defecto', () => {
    const p = createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1920, height: 1080, durationMs: 10_000, fps: 30, hasAudio: true })
    const old: any = JSON.parse(JSON.stringify(p))
    old.tracks.effects = [{ id: 'e1', startMs: 0, durationMs: 500 }]
    delete old.musicDucking
    const v = validateProject(old)
    expect(v.tracks.effects[0]).toMatchObject({ kind: 'zoom', intensity: 0.6 })
    expect(v.musicDucking).toBe(0.5)
    old.tracks.effects[0].kind = 'rm -rf'
    old.tracks.effects[0].intensity = 99
    expect(validateProject(old).tracks.effects[0]).toMatchObject({ kind: 'zoom', intensity: 1 })
  })

  it('añadir y cortar un efecto conserva el tipo', () => {
    const p0 = createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1920, height: 1080, durationMs: 10_000, fps: 30, hasAudio: true })
    const { project, id } = addEffect(p0, 'shake', 9_800)
    expect(project.tracks.effects[0]!.startMs + project.tracks.effects[0]!.durationMs).toBeLessThanOrEqual(10_000)
    const { project: p1, id: id2 } = addEffect(project, 'flash', 2000, 0.9)
    const p2 = splitAt(p1, 'effects', id2, 2100)
    expect(p2.tracks.effects.filter((e) => e.kind === 'flash')).toHaveLength(2)
    expect(p2.tracks.effects.find((e) => e.id === id)!.kind).toBe('shake')
  })

  it('ducking: más intensidad = más compresión', () => {
    expect(duckFilter(0)).toContain('ratio=2.00')
    expect(duckFilter(1)).toContain('ratio=20.00')
  })
})

describe('Reencuadre a partir de las caras', () => {
  const frames = (faces: [number, number, number, number][], n = 10, miss = 0) => Array.from({ length: n }, (_, i) => ({ t: i, faces: i < miss ? [] : faces }))

  it('cara pequeña y fija → webcam superpuesta', () => {
    const s = suggestFromFaces(frames([[0.82, 0.7, 0.05, 0.09]], 10, 2), 1920, 1080)
    expect(s.kind).toBe('overlay')
    expect(s.support).toBeCloseTo(0.8)
    const c = s.camera!
    expect(c.x).toBeLessThan(0.82)
    expect(c.x + c.w).toBeGreaterThan(0.87)
    expect(c.y + c.h).toBeLessThanOrEqual(1)
    // 4:3 en píxeles
    expect((c.w * 1920) / (c.h * 1080)).toBeCloseTo(4 / 3, 1)
  })

  it('cara grande → cámara a pantalla completa con recorte 9:16 en la cara', () => {
    const s = suggestFromFaces(frames([[0.6, 0.2, 0.2, 0.35]]), 1920, 1080)
    expect(s.kind).toBe('fullcam')
    const r = verticalRegion(s.focus!.x, 1920, 1080)
    expect((r.w * 1920) / 1080).toBeCloseTo(9 / 16, 3)
    expect(r.x + r.w / 2).toBeCloseTo(0.7, 3)
    expect(verticalRegion(0.99, 1920, 1080).x + verticalRegion(0.99, 1920, 1080).w).toBeLessThanOrEqual(1)
  })

  it('caras sueltas o ninguna → sin propuesta', () => {
    expect(suggestFromFaces(frames([]), 1920, 1080).kind).toBe('none')
    expect(suggestFromFaces(frames([[0.5, 0.5, 0.05, 0.05]], 10, 8), 1920, 1080).kind).toBe('none')
  })

  it('aplicar: webcam → zona de cámara + plantilla circular; pantalla completa → zona 9:16 a todo el lienzo', () => {
    const p = createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1920, height: 1080, durationMs: 10_000, fps: 30, hasAudio: true })
    const a = applyFaceSuggestion(p, suggestFromFaces(frames([[0.82, 0.7, 0.05, 0.09]]), 1920, 1080))
    expect(a.templateId).toBe('circle-cam')
    expect(a.regions.camera).not.toBeNull()
    const b = applyFaceSuggestion(p, suggestFromFaces(frames([[0.6, 0.2, 0.2, 0.35]]), 1920, 1080))
    expect(b.regions.camera).toBeNull()
    expect(b.layers).toHaveLength(1)
    expect(b.layers[0]!.rect.h).toBeCloseTo(1, 2)
    expect(validateProject(b)).toBeTruthy()
  })
})

function luma(file: string, t: number, x: number, y: number, w: number, h: number): number {
  const buf = execFileSync(ffmpeg!, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=${w}:${h}:${x}:${y},scale=1:1:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'])
  return buf[0]!
}

describe.runIf(!!ffmpeg)('Efectos y ducking con ffmpeg real', () => {
  it('zoom: el borde del cuadrado cae donde dice la vista previa; flash aclara; vibración renderiza', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-fx-'))
    const src = join(dir, 'src.mp4')
    // Lienzo negro 1080×1920 con un cuadrado blanco de x=700..1000.
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', "color=c=black:s=1080x1920:r=30:d=3,drawbox=x=700:y=900:w=300:h=300:c=white:t=fill", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', join(dir, 'src.mp4')])
    let p: EditorProject = createProject('0123456789abcdef', 'fx', { clip: src, width: 1080, height: 1920, durationMs: 3000, fps: 30, hasAudio: false })
    p = { ...p, background: { kind: 'color', color: '#000000', blur: 0 }, layers: [{ id: 'g', source: 'gameplay', rect: { x: 0, y: 0, w: 1, h: 1 }, shape: 'rect', visible: true }] }
    p = { ...p, tracks: { ...p.tracks, effects: [fx('zoom', 500, 1000, 1), fx('flash', 2000, 400, 0.8), fx('shake', 2500, 400, 1)] } }
    const plan = buildRenderPlan(p, { sourcePath: src, assetPath: () => '', hasFont: false, fontsDir: null, encoder: 'libx264', outPath: 'out.mp4' })
    for (const f of plan.files) writeFileSync(join(dir, f.name), f.content)
    execFileSync(ffmpeg!, plan.args.filter((a) => a !== '-progress' && a !== 'pipe:1'), { cwd: dir, stdio: 'ignore' })
    const out = join(dir, 'out.mp4')

    // t = 1.0 s: zoom completo (1,35). Borde izquierdo esperado del cuadrado: 700·z − origen.
    const f = effectFrame(p.tracks.effects, 1000)
    const o = cropOrigin(f)
    const edge = 700 * f.zoom - o.x
    expect(luma(out, 1.0, Math.round(edge) - 12, 1100, 8, 8)).toBeLessThan(40)
    expect(luma(out, 1.0, Math.round(edge) + 4, 1100, 8, 8)).toBeGreaterThan(215)
    const top = 900 * f.zoom - o.y
    expect(luma(out, 1.0, 1000, Math.round(top) - 12, 8, 8)).toBeLessThan(40)
    expect(luma(out, 1.0, 1000, Math.round(top) + 4, 8, 8)).toBeGreaterThan(215)
    // Sin efecto (t = 0,2) el borde está en 700.
    expect(luma(out, 0.2, 690, 1000, 8, 8)).toBeLessThan(40)
    expect(luma(out, 0.2, 704, 1000, 8, 8)).toBeGreaterThan(215)
    // Flash: al empezar, el negro pasa a ~80 % de blanco; al final vuelve a negro.
    expect(luma(out, 2.0, 100, 100, 32, 32)).toBeGreaterThan(170)
    expect(luma(out, 2.45, 100, 100, 32, 32)).toBeLessThan(30)
  }, 120_000)

  it('ducking: la música baja mientras suena el clip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-duck-'))
    const src = join(dir, 'src.mp4')
    // Clip: voz (300 Hz) entre 2 y 4 s. Música: tono de 3 kHz constante.
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=30:d=6', '-f', 'lavfi', '-i', "aevalsrc='between(t,2,4)*0.5*sin(2*PI*300*t)':s=48000:d=6", '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '192k', '-shortest', src])
    const music = join(dir, 'music.wav')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.2*sin(2*PI*3000*t)':s=48000:d=6", music])
    const level = (out: string, from: number) => {
      const r = execFileSync(ffmpeg!, ['-v', 'error', '-ss', String(from), '-t', '1', '-i', out, '-af', 'highpass=f=2000,highpass=f=2000,astats=metadata=1:measure_overall=RMS_level:measure_perchannel=none,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-'], { cwd: dir }).toString()
      const vals = [...r.matchAll(/RMS_level=(-?[\d.]+)/g)].map((m) => Number(m[1]))
      return vals[vals.length - 1]!
    }
    const render = (duck: number) => {
      let p = createProject('0123456789abcdef', 'duck', { clip: src, width: 320, height: 180, durationMs: 6000, fps: 30, hasAudio: true })
      p = { ...p, musicDucking: duck, tracks: { ...p.tracks, music: [{ id: 'm', startMs: 0, durationMs: 6000, asset: 'music.wav', inMs: 0, assetDurationMs: 6000, volume: 1 }] } }
      const out = `out${duck}.mp4`
      const plan = buildRenderPlan(p, { sourcePath: src, assetPath: () => music, hasFont: false, fontsDir: null, encoder: 'libx264', outPath: out })
      for (const f of plan.files) writeFileSync(join(dir, f.name), f.content)
      execFileSync(ffmpeg!, plan.args.filter((a) => a !== '-progress' && a !== 'pipe:1'), { cwd: dir, stdio: 'ignore' })
      return join(dir, out)
    }
    const off = render(0)
    const on = render(1)
    const dropOff = level(off, 0.5) - level(off, 2.7)
    const dropOn = level(on, 0.5) - level(on, 2.7)
    expect(Math.abs(dropOff)).toBeLessThan(1.5)
    expect(dropOn).toBeGreaterThan(8)
    // Tras la voz, la música vuelve (suelta de 400 ms).
    expect(Math.abs(level(on, 0.5) - level(on, 4.8))).toBeLessThan(1.5)
  }, 120_000)
})

describe('Destinos de exportación', () => {
  it('se salta las plataformas cuyo límite supera el clip', () => {
    const r = batchTargets(200_000, ['tiktok', 'shorts', 'reels'])
    expect(r.ok.map((p) => p.id)).toEqual(['tiktok'])
    expect(r.warnings).toHaveLength(2)
    expect(r.warnings[0]).toMatch(/YouTube Shorts.*3 minutos.*200 s/)
    expect(batchTargets(180_000, ['shorts']).ok).toHaveLength(1)
    expect(batchTargets(10_000, ['x' as never]).ok).toHaveLength(0)
  })
})

describe.runIf(!!ffmpeg)('Exportación por lotes con ffmpeg real', () => {
  it('dos proyectos × dos plataformas → cuatro archivos en sus carpetas', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-batch-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources') })
    await svc.start()
    const ids: string[] = []
    for (const n of ['Uno', 'Dos']) {
      const f = join(clips, `${n}.mp4`)
      execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', f])
      ids.push((await svc.open(f)).id)
    }
    expect(() => svc.startBatch([], ['tiktok'])).toThrow()
    svc.startBatch([...ids, 'ffffffffffffffff'], ['tiktok', 'shorts', 'bogus' as never])
    expect(() => svc.startBatch(ids, ['tiktok'])).toThrow()
    await svc.waitBatch()
    const batch = svc.state().batch
    expect(batch.status).toBe('done')
    expect(batch.items).toHaveLength(2)
    for (const it of batch.items) {
      expect(it.status, it.error ?? '').toBe('done')
      expect(it.outputs).toHaveLength(2)
      expect(it.outputs[0]).toContain(join('Editados', 'TikTok'))
      expect(it.outputs[1]).toContain(join('Editados', 'YouTube Shorts'))
      for (const o of it.outputs) expect(statSync(o).size).toBeGreaterThan(10_000)
    }
    // render normal: sigue yendo a "Editados".
    await svc.render(ids[0]!)
    const job = await svc.waitRender(ids[0]!)
    expect(dirname(job.output!)).toBe(join(clips, 'Editados'))
    await expect(svc.render(ids[0]!, [join(root, 'fuera')])).rejects.toThrow()
  }, 180_000)
})

const PY = process.env.OC_TEST_WHISPER_PY
describe.runIf(!!ffmpeg && !!PY)('OpenCV real (entorno de pruebas con opencv-python-headless)', () => {
  it('sin caras → ninguna propuesta; la detección corre de verdad', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-cv-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const f = join(clips, 'juego.mp4')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', f])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources'), whisperPython: PY, whisperModels: process.env.OC_TEST_WHISPER_MODELS ?? root })
    await svc.start()
    await svc.whisper.detect()
    expect(svc.state().whisper.opencv).toMatch(/^4\./)
    const id = (await svc.open(f)).id
    const s = await svc.detectCamera(id)
    expect(s.kind).toBe('none')
    const faceVideo = process.env.OC_TEST_FACE_VIDEO
    if (faceVideo) {
      const g = join(clips, 'cara.mp4')
      copyFileSync(faceVideo, g)
      const s2 = await svc.detectCamera((await svc.open(g)).id)
      expect(s2.kind).not.toBe('none')
    }
  }, 120_000)
})
