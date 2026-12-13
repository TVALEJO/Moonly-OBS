/**
 * Fase 7: Auto-editar. Reglas del JSON (validación y errores en español), momentos clave por
 * picos de volumen y palabras, intensidad Poco/Normal/Mucho, y aplicación como capas normales.
 * Con ffmpeg real: el volumen de la línea de tiempo encuentra un golpe fuerte donde está.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyAutoEdit, DEFAULT_AUTOEDIT_RULES, findAutoMoments, neededSoundCategories, pickTemplate, RulesError, validateAutoEditRules, type AutoEditRules, type Loudness } from '../src/shared/editor/autoedit'
import { createProject, validateProject, type EditorProject } from '../src/shared/editor/model'
import { builtInTemplates, type LibraryInsert } from '../src/shared/editor/templates'
import { EditorService, ffmpegCandidates, wavData } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))
const base = (durationMs = 30_000): EditorProject => createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1920, height: 1080, durationMs, fps: 30, hasAudio: true })
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

/** Volumen plano a −30 dB con golpes de +`db` en los ms indicados. */
function loud(durationMs: number, hits: [number, number][]): Loudness {
  const n = Math.round(durationMs / 250)
  const db = Array.from({ length: n }, () => -30)
  for (const [ms, d] of hits) db[Math.round(ms / 250)] = -30 + d
  return { windowMs: 250, db }
}

const snd = (name: string): LibraryInsert => ({ asset: `${name}.m4a`, kind: 'sonido', durationMs: 800, width: 0, height: 0, lib: { id: name.padEnd(16, '0').slice(0, 16), name, licenseStatus: 'libre' } })

describe('Reglas de auto-edición (JSON)', () => {
  it('las de serie son válidas y sobreviven a JSON', () => {
    expect(validateAutoEditRules(clone(DEFAULT_AUTOEDIT_RULES))).toEqual(DEFAULT_AUTOEDIT_RULES)
  })
  it('errores claros en español y valores fuera de rango limitados', () => {
    const bad = (mut: (r: any) => void) => {
      const r = clone(DEFAULT_AUTOEDIT_RULES) as any
      mut(r)
      return () => validateAutoEditRules(r)
    }
    expect(bad((r) => (r.version = 2))).toThrow(RulesError)
    expect(bad((r) => (r.picos[0].efectos[0].tipo = 'explosion'))).toThrow(/no es un efecto conocido/)
    expect(bad((r) => (r.subtitulos.modelo = 'gigante'))).toThrow(/subtitulos.modelo/)
    expect(bad((r) => delete r.intensidades.mucho)).toThrow(/intensidades.mucho/)
    expect(bad((r) => (r.palabras[0].palabras = []))).toThrow(/palabras\[0\]/)
    expect(() => validateAutoEditRules('hola')).toThrow(RulesError)
    const r = clone(DEFAULT_AUTOEDIT_RULES) as any
    r.volumenSonidos = 9
    r.picos[0].efectos[0].intensidad = 5
    const v = validateAutoEditRules(r)
    expect(v.volumenSonidos).toBe(2)
    expect(v.picos[0]!.efectos[0]!.intensidad).toBe(1)
  })
})

describe('Momentos clave', () => {
  const R = DEFAULT_AUTOEDIT_RULES
  it('encuentra los picos donde están y elige la regla por su fuerza', () => {
    const m = findAutoMoments(30_000, loud(30_000, [[5000, 15], [15_000, 9], [25_000, 7]]), [], R, 'normal')
    expect(m.map((x) => x.atMs)).toEqual([5000, 15_000, 25_000])
    expect(m[0]!.sonido).toBe('Épico')
    expect(m[1]!.sonido).toBe('Sorpresa')
    expect(m[2]!.efectos[0]!.tipo).toBe('zoom')
  })
  it('Poco < Normal < Mucho, y respeta la separación mínima', () => {
    const hits: [number, number][] = Array.from({ length: 20 }, (_, i) => [1500 + i * 3000, 5 + (i % 7)])
    const l = loud(60_000, hits)
    const n = (i: 'poco' | 'normal' | 'mucho') => findAutoMoments(60_000, l, [], R, i)
    expect(n('poco').length).toBeLessThan(n('normal').length)
    expect(n('normal').length).toBeLessThan(n('mucho').length)
    for (const i of ['poco', 'normal', 'mucho'] as const) {
      const at = n(i).map((x) => x.atMs)
      for (let k = 1; k < at.length; k++) expect(at[k]! - at[k - 1]!).toBeGreaterThanOrEqual(R.intensidades[i].separacionMinMs)
    }
    // Un pico pequeño no cuenta con "poco" (umbral 9 dB) pero sí con "mucho".
    const small = loud(30_000, [[10_000, 5]])
    expect(findAutoMoments(30_000, small, [], R, 'poco')).toEqual([])
    expect(findAutoMoments(30_000, small, [], R, 'mucho')).toHaveLength(1)
  })
  it('palabras y frases de la transcripción (sin acentos ni mayúsculas)', () => {
    const words = [
      { text: 'Bueno', startMs: 1000 },
      { text: 'NO', startMs: 4000 },
      { text: 'puede', startMs: 4300 },
      { text: 'ser!', startMs: 4600 },
      { text: 'jajaja', startMs: 12_000 },
      { text: 'Epico', startMs: 20_000 }
    ]
    const m = findAutoMoments(30_000, null, words, R, 'normal')
    expect(m.map((x) => [x.atMs, x.sonido])).toEqual([
      [4000, 'Sorpresa'],
      [12_000, 'Risas'],
      [20_000, 'Épico']
    ])
    expect(neededSoundCategories(m).sort()).toEqual(['Risas', 'Sorpresa', 'Épico'])
  })
  it('sin audio ni palabras no inventa nada', () => {
    expect(findAutoMoments(30_000, null, [], R, 'mucho')).toEqual([])
    expect(findAutoMoments(30_000, { windowMs: 250, db: [] }, [], R, 'mucho')).toEqual([])
  })
})

describe('Aplicar', () => {
  const R = DEFAULT_AUTOEDIT_RULES
  it('plantilla, subtítulos con palabra activa, efectos y sonidos como capas normales y válidas', () => {
    const p = base()
    const templates = builtInTemplates(p)
    const moments = findAutoMoments(30_000, loud(30_000, [[5000, 15], [15_000, 15]]), [], R, 'normal')
    const words = [
      { w: 'hola', s: 1, e: 1.4 },
      { w: 'qué', s: 1.5, e: 1.8 },
      { w: 'tal', s: 1.9, e: 2.3 }
    ]
    const r = applyAutoEdit(p, { rules: R, intensity: 'normal', templates, moments, sounds: { Épico: [snd('a'), snd('b')] }, words })
    const q = r.project
    expect(q.templateId).toBe('blur')
    expect(q.captions.mode).toBe('highlight')
    expect(q.captions.preset).toBe('impacto')
    expect(q.tracks.subtitles.flatMap((c) => c.words.map((w) => w.text))).toEqual(['hola', 'qué', 'tal'])
    expect(q.tracks.effects.map((e) => e.kind)).toEqual(['zoom', 'flash', 'zoom', 'flash'])
    // Los sonidos se alternan y llevan el volumen de las reglas.
    expect(q.tracks.sfx.map((s) => s.asset)).toEqual(['a.m4a', 'b.m4a'])
    expect(q.tracks.sfx.every((s) => s.volume === R.volumenSonidos)).toBe(true)
    expect(r.summary).toMatchObject({ template: 'Desenfoque', captions: 2, effects: 4, sounds: 2, missingSounds: [] })
    expect(() => validateProject(JSON.parse(JSON.stringify(q)))).not.toThrow()
    // El original no se toca (un solo paso de deshacer).
    expect(p.tracks.effects).toEqual([])
  })
  it('intensidad: "mucho" da efectos más fuertes; faltan sonidos → se avisa', () => {
    const moments = findAutoMoments(30_000, loud(30_000, [[5000, 9]]), [], R, 'mucho')
    const a = applyAutoEdit(base(), { rules: R, intensity: 'mucho', templates: [], moments, sounds: {}, words: null })
    const b = applyAutoEdit(base(), { rules: R, intensity: 'poco', templates: [], moments, sounds: {}, words: null })
    expect(a.project.tracks.effects[0]!.intensity).toBeGreaterThan(b.project.tracks.effects[0]!.intensity)
    expect(a.summary.missingSounds).toEqual(['Sorpresa'])
    expect(a.project.tracks.subtitles).toEqual([])
  })
  it('plantilla: auto con cámara → cámara circular; por nombre; ninguna', () => {
    const p = { ...base(), regions: { ...base().regions, camera: { x: 0.7, y: 0.7, w: 0.25, h: 0.25 } } }
    const t = builtInTemplates(p)
    expect(pickTemplate(p, 'auto', t)?.id).toBe('circle-cam')
    expect(pickTemplate(p, 'top split', t)?.id).toBe('top-split')
    expect(pickTemplate(p, 'ninguna', t)).toBeNull()
  })
})

describe.skipIf(!ffmpeg)('Con ffmpeg real', () => {
  it('el volumen de la línea de tiempo encuentra el golpe; reglas en userData con errores explicados', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-auto-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const f = join(clips, 'golpe.mp4')
    // Tono suave y un golpe fuerte de 0,3 s a los 6 s.
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=12', '-f', 'lavfi', '-i', "aevalsrc='0.02*sin(2*PI*300*t)+0.9*between(t,6,6.3)*sin(2*PI*120*t)':s=48000:d=12", '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', f])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources') })
    await svc.start()
    const id = (await svc.open(f)).id
    const l = await svc.timelineLoudness(id)
    expect(l.db.length).toBeGreaterThan(40)
    const m = findAutoMoments(12_000, l, [], DEFAULT_AUTOEDIT_RULES, 'normal')
    expect(m).toHaveLength(1)
    expect(Math.abs(m[0]!.atMs - 6100)).toBeLessThan(400)
    // Reglas: se crean con las de serie; un error se explica y se usan las de serie.
    const file = svc.autoEditRulesFile()
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1)
    expect(svc.autoEditRules().warning).toBeNull()
    const edited = clone(DEFAULT_AUTOEDIT_RULES) as AutoEditRules
    edited.intensidades.normal.momentosPorMinuto = 1
    writeFileSync(file, JSON.stringify(edited))
    expect(svc.autoEditRules().rules.intensidades.normal.momentosPorMinuto).toBe(1)
    writeFileSync(file, '{ "version": 1, ')
    const bad = svc.autoEditRules()
    expect(bad.warning).toMatch(/JSON no válido/)
    expect(bad.rules).toEqual(DEFAULT_AUTOEDIT_RULES)
    svc.resetAutoEditRules()
    expect(svc.autoEditRules().warning).toBeNull()
    svc.stop()
  }, 60_000)

  it('wavData salta bloques LIST', () => {
    const fmt = Buffer.alloc(24)
    fmt.write('fmt ', 0)
    fmt.writeUInt32LE(16, 4)
    const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc\0')])
    const data = Buffer.concat([Buffer.from('data'), Buffer.from([4, 0, 0, 0]), Buffer.from([1, 2, 3, 4])])
    const body = Buffer.concat([Buffer.from('WAVE'), fmt, list, data])
    const head = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0])])
    expect([...wavData(Buffer.concat([head, body]))]).toEqual([1, 2, 3, 4])
  })
})
