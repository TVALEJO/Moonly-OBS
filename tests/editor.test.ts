import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { composition, coverCrop } from '../src/shared/editor/geometry'
import { initHistory, pushHistory, redo, resizeRect, snap, snapRectMove, snapSpan, undo } from '../src/shared/editor/history'
import { createProject, timelineDuration, validateProject, type EditorProject } from '../src/shared/editor/model'
import { addAudio, addText, applyTemplate, builtInTemplates, moveItem, removeItem, splitAt, templateFromProject, trimItem } from '../src/shared/editor/templates'
import { buildRenderPlan, outputFps, parseProgress } from '../src/main/editor/renderPlan'
import { parseFfmpegVersion, parseProbe, pickEncoder } from '../src/main/editor/service'

export function loadFixture(name: string): { fixture: any; project: EditorProject } {
  const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'editor', `${name}.json`), 'utf8'))
  let p = createProject('0123456789abcdef', 'fixture', fixture.source, 1)
  p = { ...p, regions: fixture.regions }
  const t = builtInTemplates(p).find((x) => x.id === fixture.template)!
  return { fixture, project: applyTemplate(p, t) }
}

const base = () => createProject('0123456789abcdef', 'Clip', { clip: '/c/Clips OBS/a.mp4', width: 1920, height: 1080, durationMs: 10_000, fps: 59.94, hasAudio: true }, 1)

describe('Editor: geometría compartida (fixtures)', () => {
  for (const name of ['top-split', 'circle-cam']) {
    it(`${name}: las colocaciones coinciden con las calculadas a mano`, () => {
      const { fixture, project } = loadFixture(name)
      const got = composition(project).layers.map(({ source, crop, out }) => ({ source, crop, out }))
      expect(got).toEqual(fixture.expected)
    })
  }

  it('cover centrado, pares y dentro de la fuente', () => {
    const c = coverCrop({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 }, 1281, 721, 9 / 16)
    expect(c.x % 2 + c.y % 2 + c.w % 2 + c.h % 2).toBe(0)
    expect(c.x + c.w).toBeLessThanOrEqual(1281)
    expect(c.y + c.h).toBeLessThanOrEqual(721)
  })

  it('las 5 plantillas producen proyectos válidos y el grafo usa los mismos números', () => {
    const p = base()
    const ts = builtInTemplates(p)
    expect(ts.map((t) => t.name)).toEqual(['Desenfoque', 'Cámara circular', 'Cámara pequeña', 'Top Split', 'Bottom Split'])
    for (const t of ts) {
      const q = validateProject(applyTemplate(p, t))
      const plan = buildRenderPlan(q, { sourcePath: '/s.mp4', assetPath: (a) => `/a/${a}`, hasFont: true, encoder: 'libx264', outPath: 'o.mp4' })
      for (const l of composition(q).layers) {
        expect(plan.graph).toContain(`crop=${l.crop.w}:${l.crop.h}:${l.crop.x}:${l.crop.y},scale=${l.out.w}:${l.out.h}`)
        expect(plan.graph).toContain(`overlay=x=${l.out.x}:y=${l.out.y}`)
      }
      if (t.id === 'circle-cam') expect(plan.graph).toContain('geq=')
      if (t.background.kind === 'blur') expect(plan.graph).toContain('boxblur=')
    }
  })

  it('guardar como plantilla conserva la composición', () => {
    const p = applyTemplate(base(), builtInTemplates(base())[2]!)
    const t = templateFromProject(p, '  Mi plantilla  ')
    expect(t.name).toBe('Mi plantilla')
    const again = applyTemplate(base(), t)
    expect(composition(again).layers).toEqual(composition(p).layers)
  })
})

describe('Editor: plan de render', () => {
  it('segmentos, textos, audio y sin rutas en el grafo', () => {
    let p = applyTemplate(base(), builtInTemplates(base())[3]!)
    p = splitAt(p, 'video', p.tracks.video[0]!.id, 4000)
    p = removeItem(p, 'video', p.tracks.video[0]!.id) // queda 4..10 s
    p = addText(p, 500, "Hola %{pts} 'x'").project
    p = addAudio(p, 'music', 'tema.mp3', 60_000, 0).project
    const plan = buildRenderPlan(validateProject(p), { sourcePath: '/Users/x/Clips OBS/a b.mp4', assetPath: (a) => `/r/assets/${a}`, hasFont: true, encoder: 'libx264', outPath: 'out.mp4' })
    expect(plan.durationMs).toBe(6000)
    expect(plan.fps).toBe(60)
    expect(plan.graph).toContain('[0:v]trim=start=4.000:duration=6.000')
    expect(plan.graph).toContain('textfile=t0.txt:expansion=none')
    expect(plan.files.find((f) => f.name === 't0.txt')?.content).toBe("Hola %{pts} 'x'")
    expect(plan.graph).toContain('amix=inputs=2:duration=first:normalize=0')
    expect(plan.graph).not.toContain('/Users')
    expect(plan.graph).not.toContain('/r/assets')
    expect(plan.args).toContain('-/filter_complex')
    expect(plan.args.slice(plan.args.indexOf('-t'), plan.args.indexOf('-t') + 2)).toEqual(['-t', '6.000'])
    // Sin fuente: aviso, sin drawtext.
    const noFont = buildRenderPlan(validateProject(p), { sourcePath: '/s', assetPath: (a) => a, hasFont: false, encoder: 'h264_videotoolbox', outPath: 'o' })
    expect(noFont.graph).not.toContain('drawtext')
    expect(noFont.warnings.length).toBe(1)
    expect(noFont.args).toContain('h264_videotoolbox')
  })

  it('clip sin audio: pista silenciosa', () => {
    const p = { ...base(), source: { ...base().source, hasAudio: false } }
    const plan = buildRenderPlan(p, { sourcePath: '/s', assetPath: (a) => a, hasFont: false, encoder: 'libx264', outPath: 'o' })
    expect(plan.graph).toContain('anullsrc=r=48000:cl=stereo')
    expect(plan.graph).not.toContain('[0:a]')
  })

  it('utilidades de ffmpeg', () => {
    expect(outputFps(29.97)).toBe(30)
    expect(outputFps(59.94)).toBe(60)
    expect(outputFps(120)).toBe(60)
    expect(parseProgress('frame=1\nout_time_us=1500000\nprogress=continue\n')).toBe(1500)
    expect(parseProgress('frame=1')).toBeNull()
    expect(parseFfmpegVersion('ffmpeg version 9.0.2-https://x Copyright')).toEqual({ version: '9.0.2', major: 9 })
    expect(parseFfmpegVersion('ffmpeg version n7.1 Copyright')?.major).toBe(7)
    expect(parseFfmpegVersion('ffmpeg version 6.1.1')?.major).toBe(6)
    expect(pickEncoder(' V....D libx264              libx264 H.264\n', 'darwin')).toBe('libx264')
    expect(pickEncoder(' V....D h264_videotoolbox    VideoToolbox\n', 'darwin')).toBe('h264_videotoolbox')
    expect(pickEncoder(' V....D h264_videotoolbox    VideoToolbox\n', 'win32')).toBeNull()
    const pr = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '60000/1001' }, { codec_type: 'audio' }], format: { duration: '12.5' } }))
    expect(pr).toMatchObject({ width: 1920, height: 1080, durationMs: 12500, hasAudio: true })
    expect(pr.fps).toBeCloseTo(59.94, 2)
  })
})

describe('Editor: validación (seguridad)', () => {
  it('rechaza recursos con rutas, colores raros y versiones desconocidas', () => {
    const p = addAudio(base(), 'sfx', 'boom.wav', 1000, 0).project
    expect(() => validateProject({ ...p, version: 2 })).toThrow()
    expect(() => validateProject({ ...p, tracks: { ...p.tracks, sfx: [{ ...p.tracks.sfx[0], asset: '../../etc/passwd' }] } })).toThrow()
    expect(() => validateProject({ ...p, tracks: { ...p.tracks, sfx: [{ ...p.tracks.sfx[0], asset: '.hidden' }] } })).toThrow()
    expect(() => validateProject({ ...p, background: { kind: 'color', color: 'red; x', blur: 0 } })).toThrow()
    expect(() => validateProject({ ...p, id: '../x' })).toThrow()
    expect(() => validateProject({ ...p, tracks: { ...p.tracks, video: [{ id: 'v1', startMs: 0, durationMs: 99_999, inMs: 0 }] } })).toThrow()
    const multi = addText(base(), 0, 'a\nb').project
    expect(validateProject(multi).tracks.elements[0]!.text).toBe('a b')
  })
})

describe('Editor: línea de tiempo', () => {
  it('dividir, eliminar (con ripple), mover y recortar', () => {
    let p = base()
    const v0 = p.tracks.video[0]!.id
    p = splitAt(p, 'video', v0, 3000)
    expect(p.tracks.video.map((s) => [s.startMs, s.durationMs, s.inMs])).toEqual([[0, 3000, 0], [3000, 7000, 3000]])
    // Mover el segundo segmento al principio lo reordena.
    p = moveItem(p, 'video', p.tracks.video[1]!.id, -1)
    expect(p.tracks.video.map((s) => s.inMs)).toEqual([3000, 0])
    p = trimItem(p, 'video', p.tracks.video[0]!.id, 'start', 1000)
    expect(p.tracks.video[0]).toMatchObject({ startMs: 0, durationMs: 6000, inMs: 4000 })
    // No se puede alargar más allá del final del clip.
    p = trimItem(p, 'video', p.tracks.video[0]!.id, 'end', 99_999)
    expect(p.tracks.video[0]!.durationMs).toBe(6000)
    expect(timelineDuration(p)).toBe(9000)
    p = addText(p, 8000).project
    p = removeItem(p, 'video', p.tracks.video[0]!.id)
    // El texto que quedaba fuera del nuevo final se elimina.
    expect(timelineDuration(p)).toBe(3000)
    expect(p.tracks.elements).toEqual([])
    // Nunca se queda sin vídeo.
    expect(removeItem(p, 'video', p.tracks.video[0]!.id).tracks.video.length).toBe(1)
  })
})

describe('Editor: deshacer/rehacer e imán', () => {
  it('deshacer y rehacer, con agrupación de arrastres', () => {
    let h = initHistory(1)
    h = pushHistory(h, 2, 'drag', 1000)
    h = pushHistory(h, 3, 'drag', 1200)
    h = pushHistory(h, 4, 'drag', 1300)
    expect(h.past).toEqual([1])
    h = pushHistory(h, 5, 'other', 1400)
    expect(h.past).toEqual([1, 4])
    h = undo(h)
    expect(h.present).toBe(4)
    h = undo(h)
    expect(h.present).toBe(1)
    expect(undo(h)).toBe(h)
    h = redo(h)
    expect(h.present).toBe(4)
    h = pushHistory(h, 9)
    expect(h.future).toEqual([])
    expect(redo(h)).toBe(h)
    // Mismo arrastre pero tras una pausa larga: paso nuevo.
    let k = pushHistory(initHistory(0), 1, 'd', 0)
    k = pushHistory(k, 2, 'd', 5000)
    expect(k.past).toEqual([0, 1])
  })

  it('imán en tiempo y en el lienzo', () => {
    expect(snap(1040, [0, 1000, 2000], 50)).toEqual({ value: 1000, target: 1000 })
    expect(snap(1100, [0, 1000, 2000], 50)).toEqual({ value: 1100, target: null })
    expect(snapSpan(980, 500, [1500], 30)).toEqual({ value: 1000, target: 1500 })
    const r = snapRectMove({ x: 0.26, y: 0.01, w: 0.5, h: 0.2 }, { x: [0, 0.5, 1], y: [0, 0.5, 1] }, 0.02)
    expect(r.rect.x).toBeCloseTo(0.25)
    expect(r.gx).toBe(0.5)
    expect(r.rect.y).toBe(0)
    const sq = resizeRect({ x: 0, y: 0, w: 0.2, h: 0.2 }, 0.1, 0, { aspect: 1 })
    expect(sq.w).toBeCloseTo(0.3)
    expect(sq.h).toBeCloseTo(0.3)
  })
})

describe('Editor: protocolo oc-media (Range)', () => {
  it('interpreta rangos válidos y rechaza los imposibles', async () => {
    const { parseRange } = await import('../src/main/editor/protocol')
    expect(parseRange('bytes=0-99', 1000)).toEqual([0, 99])
    expect(parseRange('bytes=900-', 1000)).toEqual([900, 999])
    expect(parseRange('bytes=-100', 1000)).toEqual([900, 999])
    expect(parseRange('bytes=0-5000', 1000)).toEqual([0, 999])
    expect(parseRange('bytes=2000-', 1000)).toBeNull()
    expect(parseRange('bytes=5-1', 1000)).toBeNull()
    expect(parseRange('items=0-1', 1000)).toBeNull()
    expect(parseRange(null, 1000)).toBeNull()
  }, 30_000)
})
