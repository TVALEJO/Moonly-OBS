/**
 * Momentos con ffmpeg real: grabación sintética de 3 min con dos gritos (40 s y 130 s) y una ráfaga
 * de cortes (100–106 s). Se deben encontrar los tres y el recorte debe acabar en "Clips OBS/Momentos".
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EditorService, ffmpegCandidates } from '../src/main/editor/service'
import { nullLogger } from '../src/main/logger'

const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))

describe.runIf(!!ffmpeg)('Momentos: análisis y recorte reales', () => {
  it('encuentra picos de audio y ráfagas de escena, y recorta el momento', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-mom-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const vod = join(root, 'Directo largo.mp4')
    const video = "color=c=blue:s=320x180:r=30:d=180,drawbox=c=red:t=fill:enable='between(t,100,102)+between(t,104,106)',drawbox=c=yellow:t=fill:enable='between(t,102,104)'"
    const audio = "aevalsrc='0.02*sin(2*PI*220*t)+(between(t,40,42)+between(t,130,132))*0.6*sin(2*PI*440*t)':s=48000:d=180"
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', video, '-f', 'lavfi', '-i', audio, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', vod])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources') })
    await svc.start()
    await svc.analyzeVod(vod, { count: 5, keywords: false, lowPriority: true })
    const st = svc.state().moments
    expect(st.status, st.error ?? '').toBe('done')
    const peaks = st.moments.map((m) => m.peakMs / 1000)
    expect(peaks.some((t) => t > 39 && t < 43)).toBe(true)
    expect(peaks.some((t) => t > 129 && t < 133)).toBe(true)
    expect(peaks.some((t) => t > 99 && t < 107)).toBe(true)
    const scene = st.moments.find((m) => m.peakMs > 99_000 && m.peakMs < 107_000)!
    expect(scene.reasons.join(' ')).toMatch(/cambios de escena/)
    expect(st.warnings.join(' ')).toMatch(/chat/)
    // Miniatura servida por el protocolo, sin salir de la carpeta.
    expect(svc.mediaFile('moment', st.vod!.id, `${st.moments[0]!.id}.jpg`)).toBeTruthy()
    expect(svc.mediaFile('moment', st.vod!.id, '../x.jpg')).toBeNull()

    const shout = st.moments.find((m) => m.peakMs > 39_000 && m.peakMs < 43_000)!
    const clip = await svc.cutMoment(shout.id)
    expect(clip.startsWith(join(clips, 'Momentos'))).toBe(true)
    const p = await svc.open(clip)
    expect(Math.abs(p.source.durationMs - (shout.endMs - shout.startMs))).toBeLessThan(150)
    expect(p.source.hasAudio).toBe(true)
  }, 180_000)
})

const PY = process.env.OC_TEST_WHISPER_PY
const MODELS = process.env.OC_TEST_WHISPER_MODELS
describe.runIf(!!ffmpeg && !!PY && !!MODELS && process.platform === 'darwin')('Momentos: palabras clave con Whisper real', () => {
  it('suma la palabra clave dicha en el momento', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oc-momk-'))
    const clips = join(root, 'Clips OBS')
    mkdirSync(clips, { recursive: true })
    const voice = join(root, 'v.aiff')
    execFileSync('/usr/bin/say', ['-v', 'Flo (Español (España))', '-o', voice, '¡No puede ser! Qué locura, increíble.'])
    const vod = join(root, 'Directo.mp4')
    execFileSync(ffmpeg!, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=30:d=90',
      '-f', 'lavfi', '-i', "aevalsrc='0.01*sin(2*PI*220*t)':s=48000:d=90", '-i', voice,
      '-filter_complex', '[2:a]aresample=48000,volume=4,adelay=delays=40000:all=1[v];[1:a][v]amix=inputs=2:duration=first:normalize=0[a]',
      '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', vod
    ])
    const svc = new EditorService({ rootDir: join(root, 'editor'), clipsDir: () => clips, log: nullLogger, resourcesDir: resolve(__dirname, '../resources'), whisperPython: PY, whisperModels: MODELS })
    await svc.start()
    await svc.analyzeVod(vod, { count: 3, keywords: true, lowPriority: false })
    const st = svc.state().moments
    expect(st.status, st.error ?? '').toBe('done')
    const m = st.moments.find((x) => x.peakMs > 39_000 && x.peakMs < 46_000)!
    expect(m).toBeTruthy()
    expect(m.keywords).toEqual(expect.arrayContaining(['no puede ser', 'increíble']))
    expect(m.reasons.join(' ')).toMatch(/Palabra clave/)
  }, 300_000)
})
