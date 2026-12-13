/**
 * Fase 6: memes y sonidos en el editor.
 * Animaciones de stickers (JS = ffmpeg), velocidad (cámara lenta, speed ramp, congelar),
 * glitch/viñeta/desenfoque, fundidos y mezcla sin saturar; y el criterio de aceptación
 * (un meme y un sonido sobre un clip: el MP4 coincide con la vista previa y el audio no satura).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { filterFrame, vignetteFactor, type EffectItem } from '../src/shared/editor/effects'
import { createProject, sourceSpan, sourceTimeAt, timelineDuration, validateProject, type EditorProject } from '../src/shared/editor/model'
import { stickerBox, stickerExprs, stickerFrame, type StickerItem } from '../src/shared/editor/stickers'
import { addLibraryItem, applyCombo, freezeFrame, RAMP_PARTS, speedSections, splitAt, trimItem } from '../src/shared/editor/templates'
import { atempoChain, buildRenderPlan, LIMITER } from '../src/main/editor/renderPlan'
import { ffmpegCandidates } from '../src/main/editor/service'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))

function evalExpr(expr: string, t: number): number {
  const between = (x: number, a: number, b: number) => (x >= a && x <= b ? 1 : 0)
  const lt = (a: number, b: number) => (a < b ? 1 : 0)
  const iff = (c: number, a: number, b: number) => (c ? a : b)
  // eslint-disable-next-line no-new-func
  return new Function('t', 'PI', 'sin', 'cos', 'abs', 'min', 'max', 'between', 'lt', 'iff', `return (${expr.replace(/\bif\(/g, 'iff(')})`)(t, Math.PI, Math.sin, Math.cos, Math.abs, Math.min, Math.max, between, lt, iff)
}

const sticker = (o: Partial<StickerItem> = {}): StickerItem => ({
  id: 'k1',
  startMs: 1000,
  durationMs: 2000,
  asset: 'meme.png',
  media: 'imagen',
  assetDurationMs: 0,
  aspect: 1,
  x: 0.5,
  y: 0.5,
  scale: 0.3,
  rotation: 0,
  opacity: 1,
  animIn: 'pop',
  animOut: 'none',
  fadeInMs: 0,
  fadeOutMs: 0,
  speed: 1,
  ...o
})

const base = (durationMs = 4000, hasAudio = true): EditorProject => createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1080, height: 1920, durationMs, fps: 30, hasAudio })

describe('Animaciones de stickers: vista previa = render', () => {
  for (const anim of ['pop', 'deslizar', 'vibrar', 'rebote', 'none'] as const) {
    it(`${anim}: las expresiones de ffmpeg dan lo mismo que la vista previa`, () => {
      const st = sticker({ animIn: anim, animOut: anim })
      const e = stickerExprs(st)
      for (let ms = 1000; ms <= 3000; ms += 23) {
        const f = stickerFrame(st, ms)
        const t = ms / 1000
        expect(evalExpr(e.k, t)).toBeCloseTo(f.k, 6)
        expect(st.x * 1080 + evalExpr(e.dx, t)).toBeCloseTo(f.cx, 6)
        expect(st.y * 1920 + evalExpr(e.dy, t)).toBeCloseTo(f.cy, 6)
      }
    })
  }
  it('pop: empieza en 0, se pasa un 15 % y se queda en 1', () => {
    const st = sticker()
    expect(stickerFrame(st, 1000).k).toBe(0)
    expect(stickerFrame(st, 1000 + 0.7 * 350).k).toBeCloseTo(1.15, 6)
    expect(stickerFrame(st, 1500).k).toBe(1)
  })
  it('fundidos y opacidad multiplican', () => {
    const st = sticker({ animIn: 'none', fadeInMs: 400, fadeOutMs: 400, opacity: 0.5 })
    expect(stickerFrame(st, 1200).alpha).toBeCloseTo(0.25, 6)
    expect(stickerFrame(st, 2000).alpha).toBeCloseTo(0.5, 6)
    expect(stickerFrame(st, 2800).alpha).toBeCloseTo(0.25, 6)
  })
  it('la caja cabe el pop y el giro', () => {
    const b = stickerBox({ scale: 0.3, aspect: 0.5 })
    expect(b.w).toBe(324)
    expect(b.h).toBe(162)
    expect(b.box).toBeGreaterThanOrEqual(324 * 1.15)
    expect(b.rot).toBeGreaterThanOrEqual(b.box * Math.SQRT2)
  })
  it('valida stickers (y rechaza rutas o tipos raros)', () => {
    const p = { ...base(), tracks: { ...base().tracks, stickers: [sticker()] } }
    expect(validateProject(p).tracks.stickers[0]!.animIn).toBe('pop')
    expect(() => validateProject({ ...p, tracks: { ...p.tracks, stickers: [sticker({ asset: '../x.png' })] } })).toThrow()
    expect(() => validateProject({ ...p, tracks: { ...p.tracks, stickers: [sticker({ asset: 'x.exe' })] } })).toThrow()
    const odd = validateProject({ ...p, tracks: { ...p.tracks, stickers: [sticker({ scale: 99, opacity: -1, animIn: 'rm' as never })] } }).tracks.stickers[0]!
    expect(odd).toMatchObject({ scale: 1.5, opacity: 0, animIn: 'none' })
    // Proyectos anteriores a la fase 6 (sin pista de stickers) siguen abriéndose.
    const old: any = JSON.parse(JSON.stringify(base()))
    delete old.tracks.stickers
    expect(validateProject(old).tracks.stickers).toEqual([])
  })
})

describe('Velocidad: cámara lenta, speed ramp y congelar', () => {
  it('congelar inserta un tramo sin consumir vídeo y desplaza lo de después', () => {
    let p = base()
    p = { ...p, tracks: { ...p.tracks, elements: [{ id: 'e1', startMs: 3000, durationMs: 500, text: 'x', x: 0.5, y: 0.5, size: 0.05, color: '#ffffff', outline: true }] } }
    const r = freezeFrame(p, 1500, 1000)!
    expect(timelineDuration(r.project)).toBe(5000)
    expect(r.project.tracks.video.map((s) => [s.startMs, s.durationMs, s.speed ?? 1])).toEqual([
      [0, 1500, 1],
      [1500, 1000, 0],
      [2500, 2500, 1]
    ])
    expect(sourceTimeAt(r.project, 2000)!.sourceMs).toBe(1500)
    expect(sourceTimeAt(r.project, 2600)!.sourceMs).toBe(1600)
    expect(r.project.tracks.elements[0]!.startMs).toBe(4000)
    expect(validateProject(r.project)).toBeTruthy()
  })
  it('cámara lenta y speed ramp: duraciones y tiempos del original', () => {
    const slow = speedSections(base(), 1000, [[1000, 0.5]])
    expect(slow.tracks.video.map((s) => [s.durationMs, s.speed ?? 1])).toEqual([
      [1000, 1],
      [2000, 0.5],
      [2000, 1]
    ])
    expect(sourceTimeAt(slow, 2000)!.sourceMs).toBe(1500)
    const ramp = speedSections(base(6000), 500, RAMP_PARTS)
    const src = ramp.tracks.video.reduce((a, s) => a + sourceSpan(s), 0)
    expect(src).toBeCloseTo(6000, -1)
    expect(ramp.tracks.video.filter((s) => (s.speed ?? 1) !== 1)).toHaveLength(5)
    expect(validateProject(ramp)).toBeTruthy()
    // Dividir y recortar respetan la velocidad
    const mid = slow.tracks.video[1]!
    const sp = splitAt(slow, 'video', mid.id, 2000)
    expect(sp.tracks.video[2]!.inMs).toBe(1500)
    const tr = trimItem(slow, 'video', mid.id, 'start', 400)
    expect(tr.tracks.video[1]!.inMs).toBe(1200)
  })
  it('atempo encadenado fuera de 0,5..2', () => {
    expect(atempoChain(0.25)).toBe('atempo=0.5,atempo=0.5')
    expect(atempoChain(4)).toBe('atempo=2,atempo=2')
    expect(atempoChain(0.6)).toBe('atempo=0.6')
  })
  it('combos de un clic: Fail y Épico (y se pueden deshacer porque son capas normales)', () => {
    const snd = { asset: 'error.m4a', kind: 'sonido' as const, durationMs: 800, width: 0, height: 0, lib: { id: '0123456789abcdef', name: 'Error', licenseStatus: 'libre' as const } }
    const f = applyCombo(base(), 'fail', 1000, snd)
    expect(f.tracks.video.some((s) => s.speed === 0)).toBe(true)
    expect(f.tracks.elements[0]!.text).toBe('FAIL')
    expect(f.tracks.sfx[0]!.lib?.name).toBe('Error')
    const e = applyCombo(base(), 'epico', 1000, { ...snd, asset: 'bass.m4a' })
    expect(e.tracks.effects.map((x) => x.kind).sort()).toEqual(['flash', 'zoom'])
    expect(e.tracks.sfx).toHaveLength(1)
    expect(validateProject(e)).toBeTruthy()
  })
})

function rgba(file: string, t: number, x: number, y: number): number[] {
  const b = execFileSync(ffmpeg!, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-f', 'rawvideo', 'pipe:1'])
  return [...b]
}
function run(dir: string, p: EditorProject, assets: Record<string, string>, src: string, out = 'out.mp4') {
  const plan = buildRenderPlan(p, { sourcePath: src, assetPath: (a) => assets[a]!, hasFont: false, fontsDir: null, encoder: 'libx264', outPath: out })
  for (const f of plan.files) writeFileSync(join(dir, f.name), f.content)
  execFileSync(ffmpeg!, plan.args.filter((a) => a !== '-progress' && a !== 'pipe:1'), { cwd: dir, stdio: 'pipe' })
  return { out: join(dir, out), plan }
}
function dur(file: string): number {
  return Number(execFileSync(ffmpeg!.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString())
}

// Sin ffmpeg (p. ej. en CI) ni siquiera se prepara nada: vitest ejecuta el cuerpo del describe aunque se salte.
describe.runIf(!!ffmpeg)('Render real (ffmpeg)', () => {
  if (!ffmpeg) return
  const dir = mkdtempSync(join(tmpdir(), 'oc-st-'))
  const src = join(dir, 'src.mp4')
  // Fondo gris uniforme 1080×1920 con un contador (para ver congelados) y un tono de 440 Hz.
  execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x404040:s=1080x1920:r=30:d=4', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*440*t)':s=48000:d=4", '-vf', "drawbox=x='mod(t*600,1000)':y=40:w=40:h=40:c=white:t=fill", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-c:a', 'aac', '-b:a', '192k', '-shortest', src])
  // Meme: cuadrado rojo 200×200 con un borde transparente de 20 px (PNG con alfa).
  const meme = join(dir, 'meme.png')
  execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0:s=240x240,format=rgba', '-vf', "geq=r=255:g=0:b=0:a='255*between(X,20,219)*between(Y,20,219)'", '-frames:v', '1', meme])
  // GIF animado → WebM VP9 con alfa (como hace la biblioteca).
  const anim = join(dir, 'anim.webm')
  execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', "color=c=black@0:s=120x120:r=10:d=1,format=rgba,geq=r=0:g=255:b=0:a='255*between(X,30,89)*between(Y,30,89)'", '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', anim])
  // Sonido fuerte (para comprobar el limitador).
  const boom = join(dir, 'boom.wav')
  execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.95*sin(2*PI*120*t)':s=48000:d=1", boom])
  const assets = { 'meme.png': meme, 'anim.webm': anim, 'boom.wav': boom }
  const proj = (): EditorProject => {
    let p = createProject('0123456789abcdef', 'st', { clip: src, width: 1080, height: 1920, durationMs: 4000, fps: 30, hasAudio: true })
    return { ...p, background: { kind: 'color', color: '#000000', blur: 0 }, layers: [{ id: 'g', source: 'gameplay', rect: { x: 0, y: 0, w: 1, h: 1 }, shape: 'rect', visible: true }] }
  }

  it('criterio: un meme y un sonido sobre un clip; el MP4 coincide con la vista previa y no satura', () => {
    let p = proj()
    const ins = { asset: 'meme.png', kind: 'imagen' as const, durationMs: 0, width: 240, height: 240, lib: { id: '0123456789abcdef', name: 'Meme', licenseStatus: 'desconocida' as const } }
    const r = addLibraryItem(p, ins, 1000, { x: 0.3, y: 0.6 })
    p = r.project
    const st = p.tracks.stickers[0]!
    expect(st).toMatchObject({ animIn: 'pop', x: 0.3, y: 0.6 })
    const snd = addLibraryItem(p, { asset: 'boom.wav', kind: 'sonido', durationMs: 1000, width: 0, height: 0, lib: { id: '0123456789abcdef', name: 'Boom', licenseStatus: 'libre' } }, 1000)
    p = snd.project
    p = { ...p, tracks: { ...p.tracks, sfx: p.tracks.sfx.map((a) => ({ ...a, volume: 2, fadeOutMs: 200 })) }, sourceVolume: 2 }
    const { out, plan } = run(dir, p, assets, src)
    expect(plan.graph).toContain(LIMITER)
    // Vista previa: a t=2 s el sticker está quieto (k=1). Bordes del rojo (200/240 del ancho).
    const f = stickerFrame(st, 2000)
    const b = stickerBox(st)
    const half = (b.w * (200 / 240)) / 2
    const inside = rgba(out, 2.0, Math.round(f.cx), Math.round(f.cy))
    expect(inside[0]).toBeGreaterThan(200)
    expect(inside[1]).toBeLessThan(60)
    expect(rgba(out, 2.0, Math.round(f.cx - half + 6), Math.round(f.cy))[0]).toBeGreaterThan(200)
    expect(rgba(out, 2.0, Math.round(f.cx - half - 8), Math.round(f.cy))[0]).toBeLessThan(110) // borde transparente → gris
    expect(rgba(out, 2.0, Math.round(f.cx), Math.round(f.cy + half + 8))[0]).toBeLessThan(110)
    // Antes y después no está
    expect(rgba(out, 0.5, Math.round(f.cx), Math.round(f.cy))[0]).toBeLessThan(110)
    // Pop a mitad de la entrada: tamaño = k de la vista previa
    const tp = 1200 // múltiplo exacto de 1/30 s: el fotograma que se lee es justo ese
    const fp = stickerFrame(st, tp)
    const hp = (b.w * fp.k * (200 / 240)) / 2
    expect(rgba(out, tp / 1000, Math.round(fp.cx - hp + 8), Math.round(fp.cy))[0]).toBeGreaterThan(180)
    expect(rgba(out, tp / 1000, Math.round(fp.cx - hp - 10), Math.round(fp.cy))[0]).toBeLessThan(120)
  }, 120_000)

  it('el audio exportado no pasa de -0,3 dBFS de pico', () => {
    const p0 = proj()
    const p = { ...p0, sourceVolume: 2, tracks: { ...p0.tracks, sfx: [{ id: 's1', startMs: 500, durationMs: 1000, asset: 'boom.wav', inMs: 0, assetDurationMs: 1000, volume: 2 }] } }
    const { out } = run(dir, p, assets, src, 'loud.mp4')
    const r = spawnSync(ffmpeg!, ['-hide_banner', '-nostats', '-i', out, '-af', 'astats=measure_perchannel=none', '-f', 'null', '-'], { encoding: 'utf8' })
    const peak = Number(/Peak level dB:\s*(-?[\d.]+)/.exec(r.stderr)?.[1])
    expect(peak).toBeLessThan(-0.3)
    expect(peak).toBeGreaterThan(-6)
  }, 60_000)

  it('sticker animado (WebM con alfa), girado y semitransparente', () => {
    let p = proj()
    p = { ...p, tracks: { ...p.tracks, stickers: [sticker({ asset: 'anim.webm', media: 'animacion', assetDurationMs: 1000, startMs: 500, durationMs: 2000, animIn: 'none', rotation: 45, opacity: 0.5, x: 0.5, y: 0.5, scale: 0.4 })] } }
    const { out } = run(dir, p, assets, src, 'anim.mp4')
    // Centro: verde al 50 % sobre gris 0x40
    const c = rgba(out, 1.5, 540, 960)
    expect(c[1]).toBeGreaterThan(130)
    expect(c[1]).toBeLessThan(175)
    // Esquina de la caja (fuera del cuadrado girado): gris
    const g = rgba(out, 1.5, 540 + 200, 960 + 200)
    expect(Math.abs(g[1]! - 64)).toBeLessThan(20)
  }, 60_000)

  it('congelar, cámara lenta y duración final', () => {
    const fz = freezeFrame(proj(), 1000, 1000)!.project
    const slow = speedSections(fz, 2500, [[500, 0.5]])
    expect(timelineDuration(slow)).toBe(5500)
    const { out } = run(dir, slow, assets, src, 'speed.mp4')
    expect(dur(out)).toBeCloseTo(5.5, 1)
    // Durante el congelado la imagen no cambia (el contador está quieto).
    const a = execFileSync(ffmpeg!, ['-v', 'error', '-ss', '1.2', '-i', out, '-frames:v', '1', '-vf', 'crop=1080:120:0:0,scale=108:12', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    const b = execFileSync(ffmpeg!, ['-v', 'error', '-ss', '1.8', '-i', out, '-frames:v', '1', '-vf', 'crop=1080:120:0:0,scale=108:12', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    const diff = a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length
    expect(diff).toBeLessThan(2)
  }, 120_000)

  it('glitch, viñeta y desenfoque', () => {
    const fx = (kind: EffectItem['kind'], startMs: number): EffectItem => ({ id: kind, kind, startMs, durationMs: 800, intensity: 1 })
    let p = proj()
    p = { ...p, tracks: { ...p.tracks, effects: [fx('vignette', 500), fx('glitch', 1500), fx('blur', 2500)] } }
    const { out } = run(dir, p, assets, src, 'filters.mp4')
    // Viñeta: el centro casi igual, la esquina mucho más oscura, como dice vignetteFactor.
    const ang = filterFrame(p.tracks.effects, 800).vignetteAngle
    const center = rgba(out, 0.8, 540, 960)[0]!
    const dn = Math.hypot(540 - 40, 960 - 1500) / Math.hypot(540, 960)
    const expected = 64 * vignetteFactor(ang, dn)
    const near = rgba(out, 0.8, 40, 1500)[0]!
    expect(Math.abs(center - 64)).toBeLessThan(8)
    expect(Math.abs(near - expected)).toBeLessThan(12)
    expect(rgba(out, 0.2, 40, 1500)[0]).toBeGreaterThan(55)
  }, 120_000)
})
