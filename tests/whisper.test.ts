/**
 * Transcripción: utilidades, gestor con un "Python" falso (GPU que falla → CPU, errores) y,
 * si se indica un Python con faster-whisper (OC_TEST_WHISPER_PY y OC_TEST_WHISPER_MODELS),
 * flujo completo: voz real → palabras → bloques → render con subtítulos quemados.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildCues, captionLayout, cueLines } from '../src/shared/editor/captions'
import { timelineDuration } from '../src/shared/editor/model'
import { EditorService, ffmpegCandidates } from '../src/main/editor/service'
import { FULLSCREEN_PS, isFullscreenState, parseEvent, parsePythonVersion, pythonCandidates, WhisperManager } from '../src/main/editor/whisper'
import { nullLogger } from '../src/main/logger'

const RES = resolve(__dirname, '../resources')
const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))

describe('Whisper: utilidades', () => {
  it('versión de Python mínima 3.9', () => {
    expect(parsePythonVersion('3.12.10\n')).toBe('3.12')
    expect(parsePythonVersion('3.9.0')).toBe('3.9')
    expect(parsePythonVersion('3.8.18')).toBeNull()
    expect(parsePythonVersion('2.7.18')).toBeNull()
    expect(parsePythonVersion('no encontrado')).toBeNull()
  })
  it('candidatos: en Windows primero el lanzador py -3', () => {
    const w = pythonCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\Ana\\AppData\\Local' })
    expect(w[0]).toEqual({ file: 'py', args: ['-3'] })
    expect(w.some((c) => c.file.endsWith('Python312\\python.exe') || c.file.endsWith('Python312/python.exe'))).toBe(true)
    expect(pythonCandidates('darwin', {})[0]!.file).toBe('/opt/homebrew/bin/python3')
  })
  it('eventos JSON y ruido de librerías', () => {
    expect(parseEvent('{"type": "progress", "seconds": 1}')).toEqual({ type: 'progress', seconds: 1 })
    expect(parseEvent('[ctranslate2] warning')).toBeNull()
    expect(parseEvent('{"no": "type"}')).toBeNull()
    expect(parseEvent('{roto')).toBeNull()
  })
  it('pantalla completa: QUNS_BUSY y QUNS_RUNNING_D3D_FULL_SCREEN', () => {
    expect(isFullscreenState('2\r\n')).toBe(true)
    expect(isFullscreenState('3')).toBe(true)
    expect(isFullscreenState('5')).toBe(false)
    expect(isFullscreenState('')).toBe(false)
    expect(FULLSCREEN_PS).toContain('SHQueryUserNotificationState')
  })
})

describe.skipIf(process.platform === 'win32')('Whisper: gestor con Python falso', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-wh-'))
  /** "python" que imprime los eventos que le pidamos según el modo (variable FAKE_MODE). */
  function fakePython(mode: string): string {
    const f = join(dir, `py-${mode}`)
    const events: Record<string, string[]> = {
      fallback: [
        '{"type":"info","device":"cuda","compute":"float16","model":"small"}',
        '{"type":"warning","code":"CUDA_FALLBACK","detail":"cublas64_12.dll not found"}',
        '{"type":"info","device":"cpu","compute":"int8","model":"small"}',
        'ruido de una librería',
        '{"type":"progress","seconds":1.0,"total":2.0}',
        '{"type":"result","language":"es","device":"cpu","words":[{"w":"hola","s":0.1,"e":0.4,"p":0.9},{"w":"mal","s":"x","e":1}]}'
      ],
      error: ['{"type":"error","code":"TRANSCRIBE_FAILED","detail":"boom"}']
    }
    const body = (events[mode] ?? []).map((l) => `printf '%s\\n' '${l}'`).join('\n')
    writeFileSync(
      f,
      `#!/bin/sh\ncase "$*" in *--check*) printf '%s\\n' '{"type":"check","faster_whisper":"1.2.1","ctranslate2":"4.9.3","cuda_devices":1,"python":"3.12.10"}'; exit 0;; esac\n${body}\n${mode === 'error' ? 'exit 1' : 'exit 0'}\n`
    )
    chmodSync(f, 0o755)
    return f
  }

  it('si la GPU falla avisa en español y devuelve el resultado de la CPU', async () => {
    const w = new WhisperManager({ rootDir: join(dir, 'w1'), scriptPath: 'x.py', log: nullLogger, pythonPath: fakePython('fallback'), modelsDir: join(dir, 'm') })
    await w.detect()
    expect(w.state()).toMatchObject({ status: 'ready', fasterWhisper: '1.2.1', cuda: true })
    w.beginJob('p', true)
    const r = await w.transcribe(join(dir, 'a.wav'), { model: 'small', language: 'es', durationSec: 2, lowPriority: true })
    expect(r.device).toBe('cpu')
    expect(r.words).toEqual([{ w: 'hola', s: 0.1, e: 0.4, p: 0.9 }])
    expect(w.state().job!.warnings.join(' ')).toMatch(/GPU NVIDIA no se pudo usar/)
    expect(w.state().job!.warnings.join(' ')).toMatch(/Descargando el modelo "small"/)
  })

  it('un error del script llega como WHISPER_FAILED sin detalles internos', async () => {
    const w = new WhisperManager({ rootDir: join(dir, 'w2'), scriptPath: 'x.py', log: nullLogger, pythonPath: fakePython('error'), modelsDir: join(dir, 'm') })
    await w.detect()
    w.beginJob('p', false)
    await expect(w.transcribe(join(dir, 'a.wav'), { model: 'small', language: '', durationSec: 2, lowPriority: false })).rejects.toMatchObject({ code: 'WHISPER_FAILED' })
  })

  it('no permite dos transcripciones a la vez', async () => {
    const w = new WhisperManager({ rootDir: join(dir, 'w3'), scriptPath: 'x.py', log: nullLogger, pythonPath: fakePython('fallback') })
    w.beginJob('a', false)
    expect(() => w.beginJob('b', false)).toThrow()
  })
})

const PY = process.env.OC_TEST_WHISPER_PY
const MODELS = process.env.OC_TEST_WHISPER_MODELS
const canSay = process.platform === 'darwin' && existsSync('/usr/bin/say')

describe.runIf(!!ffmpeg && !!PY && !!MODELS && canSay)('Whisper real: voz → subtítulos → MP4', () => {
  it('transcribe en español con tiempos por palabra y quema los subtítulos donde dice la vista previa', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-asr-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const aiff = join(root, 'voz.aiff')
    execFileSync('/usr/bin/say', ['-v', 'Flo (Español (España))', '-o', aiff, 'Hola a todos, bienvenidos a la partida. Mirad esta jugada increíble.'])
    const clip = join(clips, 'Partida con voz.mp4')
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x204060:s=1280x720:r=30:d=6', '-i', aiff, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: RES, whisperPython: PY, whisperModels: MODELS })
    await svc.start()
    await svc.whisper.ensureDetected()
    expect(svc.state().whisper.status).toBe('ready')
    expect(svc.state().captionFonts).toBe(true)
    let p = await svc.open(clip)
    const r = await svc.transcribe(p.id, { model: 'small', language: 'es', lowPriority: true })
    expect(svc.state().whisper.job).toMatchObject({ status: 'done', lowPriority: true })
    const text = r.words.map((w) => w.w.toLowerCase()).join(' ')
    expect(text).toContain('bienvenidos')
    expect(text).toContain('partida')
    // Tiempos crecientes y dentro del clip.
    for (let i = 1; i < r.words.length; i++) expect(r.words[i]!.s).toBeGreaterThanOrEqual(r.words[i - 1]!.s)
    expect(r.words[r.words.length - 1]!.e * 1000).toBeLessThanOrEqual(timelineDuration(p) + 50)

    // Bloques + estilo "Simple" (sin resaltado: todo blanco) y render.
    const cues = buildCues(r.words, 3, timelineDuration(p), () => `s${Math.random().toString(36).slice(2, 8)}`)
    p = { ...p, background: { kind: 'color', color: '#000000', blur: 0 }, layers: [], tracks: { ...p.tracks, subtitles: cues }, captions: { ...p.captions, mode: 'static', color: '#ffffff', outline: false } }
    svc.save(p)
    await svc.render(p.id)
    const job = await svc.waitRender(p.id)
    expect(job.status, job.error ?? '').toBe('done')

    // En mitad del primer bloque, los píxeles blancos están entre la línea base y la altura de línea.
    const c0 = cues[0]!
    const lines = cueLines(c0.words.map((w) => w.text)).length
    const lay = captionLayout(p.captions, lines)
    const t = (c0.startMs + c0.durationMs / 2) / 1000
    const gray = execFileSync(ffmpeg!, ['-v', 'error', '-ss', t.toFixed(3), '-i', job.output!, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 })
    let y0 = 1e9
    let y1 = -1
    for (let y = 0; y < 1920; y++) for (let x = 0; x < 1080; x++) if (gray[y * 1080 + x]! > 200) ((y0 = Math.min(y0, y)), (y1 = Math.max(y1, y)))
    expect(y1).toBeGreaterThan(0)
    expect(y0).toBeGreaterThanOrEqual(lay.bottom - lines * lay.sizePx - 4)
    expect(y1).toBeLessThanOrEqual(lay.bottom + 4)
  }, 300_000)
})
