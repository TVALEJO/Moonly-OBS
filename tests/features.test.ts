import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBackup, listBackups, restoreBackup } from '../src/main/features/backup'
import { isInside, listClips, moveIntoClips, uniqueTarget } from '../src/main/features/clips'
import { buildPreset, profileParamRequests, streamServiceRequest } from '../src/main/features/presets'
import {
  FILTER_PREFIX,
  levelsToDb,
  micFilterSpecs,
  mulToDb,
  planMicFilters,
  planTemplates,
  planTransition,
  resolveKind,
  suggestGainDb
} from '../src/main/features/scenes'
import { isValidStreamUrl, sanitizeSettings, defaultSettings } from '../src/main/settings'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `oc-${p}-`))
const param = (plan: ReturnType<typeof buildPreset>, name: string) => plan.profileParams.find(([, n]) => n === name)?.[2]

describe('Fase 2: presets', () => {
  it('Twitch alta: 1080p60, 6000 kbps (límite de services.json), modo simple y replay', () => {
    const p = buildPreset({ goal: 'stream', quality: 'alta', platform: 'twitch', encoder: 'nvenc', replaySeconds: 30, recordDir: '/v' })
    expect(p.summary).toMatchObject({ width: 1920, height: 1080, fps: 60, videoKbps: 6000 })
    expect(p.profileParams).toContainEqual(['Output', 'Mode', 'Simple'])
    expect(param(p, 'StreamEncoder')).toBe('nvenc')
    expect(param(p, 'VBitrate')).toBe('6000')
    expect(param(p, 'RecRB')).toBe('true')
    expect(param(p, 'RecRBTime')).toBe('30')
    expect(param(p, 'RecQuality')).toBe('Stream')
    expect(param(p, 'RecFormat2')).toBe('hybrid_mp4')
    expect(Number(param(p, 'RecRBSize'))).toBeGreaterThanOrEqual(512)
  })

  it('ningún preset de Twitch supera 6000 kbps ni YouTube 51000', () => {
    for (const q of ['alta', 'media', 'baja'] as const) {
      expect(buildPreset({ goal: 'stream', quality: q, platform: 'twitch', encoder: 'x264', replaySeconds: 30, recordDir: '/v' }).summary.videoKbps!).toBeLessThanOrEqual(6000)
      expect(buildPreset({ goal: 'stream', quality: q, platform: 'youtube', encoder: 'x264', replaySeconds: 30, recordDir: '/v' }).summary.videoKbps!).toBeLessThanOrEqual(51000)
    }
  })

  it('grabar: sin bitrate de stream, calidad HQ en alta y lienzo nunca menor que la salida', () => {
    const p = buildPreset({ goal: 'record', quality: 'alta', platform: null, encoder: 'apple_h264', replaySeconds: 60, recordDir: '/v', baseWidth: 1280, baseHeight: 720 })
    expect(param(p, 'VBitrate')).toBeUndefined()
    expect(param(p, 'RecQuality')).toBe('HQ')
    expect(p.video.requestData).toMatchObject({ baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60 })
    expect(profileParamRequests(p).every((r) => r.requestType === 'SetProfileParameter')).toBe(true)
  })

  it('x264 añade aviso de CPU; replay se limita a 5–600 s', () => {
    const p = buildPreset({ goal: 'record', quality: 'baja', platform: null, encoder: 'x264', replaySeconds: 9999, recordDir: '/v' })
    expect(p.summary.notes.join(' ')).toMatch(/CPU/)
    expect(p.summary.replaySeconds).toBe(600)
  })

  it('servicio de emisión por plataforma', () => {
    expect(streamServiceRequest('twitch', 'k', null).requestData).toEqual({ streamServiceType: 'rtmp_common', streamServiceSettings: { service: 'Twitch', server: 'auto', key: 'k' } })
    expect(streamServiceRequest('youtube', 'k', null).requestData).toMatchObject({ streamServiceSettings: { service: 'YouTube - RTMPS' } })
    expect(streamServiceRequest('custom_srt', '', 'srt://x:9000').requestData).toMatchObject({ streamServiceType: 'rtmp_custom', streamServiceSettings: { server: 'srt://x:9000' } })
    expect(() => streamServiceRequest('custom_rtmp', 'k', null)).toThrow()
  })

  it('URLs de servidor y ajustes nuevos se validan', () => {
    expect(isValidStreamUrl('rtmp://live.example.com/app')).toBe(true)
    expect(isValidStreamUrl('srt://1.2.3.4:9000?streamid=x')).toBe(true)
    expect(isValidStreamUrl('http://evil')).toBe(false)
    expect(isValidStreamUrl('rtmp://a b')).toBe(false)
    const s = sanitizeSettings({ clipSeconds: 3, clipHotkey: 'Ctrl+$(rm)', cloud: { provider: 'hack', rcloneRemote: '--config=/x' } } as any)
    expect(s.clipSeconds).toBe(defaultSettings().clipSeconds)
    expect(s.clipHotkey).toBe(defaultSettings().clipHotkey)
    expect(s.cloud.provider).toBe('none')
  })
})

describe('Fase 3: clips', () => {
  it('mueve a "Clips OBS" sin pisar archivos y lista por fecha', () => {
    const src = tmp('src')
    const dir = join(tmp('desk'), 'Clips OBS')
    writeFileSync(join(src, 'Clip 1.mp4'), 'a')
    const a = moveIntoClips(join(src, 'Clip 1.mp4'), dir)
    writeFileSync(join(src, 'Clip 1.mp4'), 'bb')
    const b = moveIntoClips(join(src, 'Clip 1.mp4'), dir)
    expect(a).toBe(join(dir, 'Clip 1.mp4'))
    expect(b).toBe(join(dir, 'Clip 1 (2).mp4'))
    writeFileSync(join(dir, 'notas.txt'), 'x')
    expect(listClips(dir).map((c) => c.name).sort()).toEqual(['Clip 1 (2).mp4', 'Clip 1.mp4'])
    expect(uniqueTarget(dir, 'Clip 1.mp4')).toBe(join(dir, 'Clip 1 (3).mp4'))
  })

  it('isInside rechaza rutas fuera de la carpeta', () => {
    expect(isInside('/d/Clips OBS', '/d/Clips OBS/a.mp4')).toBe(true)
    expect(isInside('/d/Clips OBS', '/d/Clips OBS/../secreto')).toBe(false)
    expect(isInside('/d/Clips OBS', '/d/Clips OBSx/a.mp4')).toBe(false)
    expect(isInside('/d/Clips OBS', '/etc/passwd')).toBe(false)
  })
})

describe('Fase 4: escenas, micro y transiciones', () => {
  const kinds = ['color_source', 'color_source_v2', 'color_source_v3', 'text_ft2_source_v2', 'text_gdiplus_v3', 'image_source']
  it('resolveKind elige la versión más alta', () => {
    expect(resolveKind(kinds, 'color_source')).toBe('color_source_v3')
    expect(resolveKind(kinds, 'text_gdiplus')).toBe('text_gdiplus_v3')
    expect(resolveKind(kinds, 'nope')).toBeNull()
    expect(resolveKind(['noise_suppress_filter', 'noise_suppress_filter_v2'], 'noise_suppress_filter')).toBe('noise_suppress_filter_v2')
  })

  it('plantillas: no sobrescribe escenas existentes y usa fuentes reales', () => {
    const plan = planTemplates({ inputKinds: kinds, existingScenes: ['Companion - Fin'], platform: 'darwin', canvas: { width: 1920, height: 1080 } })
    expect(plan.created).toEqual(['Companion - Iniciando', 'Companion - Ya volvemos'])
    expect(plan.skipped).toEqual(['Companion - Fin'])
    const inputs = plan.requests.filter((r) => r.requestType === 'CreateInput').map((r) => (r.requestData as any).inputKind)
    expect(inputs).toContain('color_source_v3')
    expect(inputs).toContain('text_ft2_source_v2')
    const win = planTemplates({ inputKinds: kinds, existingScenes: [], platform: 'win32', canvas: { width: 1280, height: 720 } })
    expect(win.requests.some((r) => (r.requestData as any).inputKind === 'text_gdiplus_v3')).toBe(true)
  })

  it('filtros de micro: quita sólo los "Companion - …" y avisa de los que faltan', () => {
    const fk = ['gain_filter', 'noise_suppress_filter_v2', 'noise_gate_filter', 'compressor_filter']
    const { requests, missing } = planMicFilters('Mic', 'normal', 6, fk, ['Companion - Compresor', 'Mi filtro'])
    const removed = requests.filter((r) => r.requestType === 'RemoveSourceFilter').map((r) => (r.requestData as any).filterName)
    expect(removed).toEqual(['Companion - Compresor'])
    const created = requests.filter((r) => r.requestType === 'CreateSourceFilter').map((r) => (r.requestData as any).filterKind)
    expect(created).toEqual(['gain_filter', 'noise_suppress_filter_v2', 'noise_gate_filter', 'compressor_filter'])
    expect(missing).toEqual(['limiter_filter'])
    expect(micFilterSpecs('suave', 0).some((f) => f.base === 'gain_filter' || f.base === 'noise_gate_filter')).toBe(false)
    expect(micFilterSpecs('fuerte', 0).every((f) => f.name.startsWith(FILTER_PREFIX))).toBe(true)
  })

  it('niveles y ganancia sugerida', () => {
    expect(mulToDb(1)).toBe(0)
    expect(Math.round(mulToDb(0.5))).toBe(-6)
    expect(mulToDb(0)).toBe(-60)
    expect(levelsToDb([[0.1, 0.5, 0.5], [0.2, 0.25, 0.3]]).peakDb).toBeCloseTo(-6.02, 1)
    expect(suggestGainDb([-30, -60, -60])).toBeNull()
    const quiet = Array.from({ length: 50 }, (_, i) => -30 + (i % 5))
    expect(suggestGainDb(quiet)).toBe(14)
    expect(suggestGainDb(Array.from({ length: 50 }, () => -1))).toBe(-10)
  })

  it('transiciones: por tipo, no por nombre traducido', () => {
    const list = [
      { transitionName: 'Corte', transitionKind: 'cut_transition', transitionFixed: true },
      { transitionName: 'Desvanecer', transitionKind: 'fade_transition', transitionFixed: false }
    ]
    expect(planTransition(list, 'fade', 400, null).requests).toEqual([
      { requestType: 'SetCurrentSceneTransition', requestData: { transitionName: 'Desvanecer' } },
      { requestType: 'SetCurrentSceneTransitionDuration', requestData: { transitionDuration: 400 } }
    ])
    expect(planTransition(list, 'cut', 400, null).requests).toHaveLength(1)
    expect(planTransition(list, 'stinger', 1000, '/a.webm').missing).toBe(true)
    const withStinger = [...list, { transitionName: 'Mi stinger', transitionKind: 'obs_stinger_transition', transitionFixed: false }]
    const st = planTransition(withStinger, 'stinger', 1000, '/a.webm').requests
    expect(st[2]).toMatchObject({ requestType: 'SetCurrentSceneTransitionSettings', requestData: { transitionSettings: { path: '/a.webm', tp_type: 0, transition_point: 500 } } })
  })
})

describe('Fase 4: copias de seguridad', () => {
  function fakeObsConfig(): string {
    const d = tmp('obscfg')
    mkdirSync(join(d, 'basic', 'scenes'), { recursive: true })
    mkdirSync(join(d, 'basic', 'profiles', 'P'), { recursive: true })
    mkdirSync(join(d, 'plugin_config', 'obs-websocket'), { recursive: true })
    mkdirSync(join(d, 'plugin_config', 'move-transition'), { recursive: true })
    mkdirSync(join(d, 'logs'), { recursive: true })
    writeFileSync(join(d, 'basic', 'scenes', 'Mis escenas.json'), '{"v":1}')
    writeFileSync(join(d, 'basic', 'profiles', 'P', 'basic.ini'), '[Video]')
    writeFileSync(join(d, 'plugin_config', 'obs-websocket', 'config.json'), '{"server_password":"secreto"}')
    writeFileSync(join(d, 'plugin_config', 'move-transition', 'x.json'), '1')
    writeFileSync(join(d, 'global.ini'), '[General]')
    writeFileSync(join(d, 'logs', 'a.txt'), 'log')
    return d
  }

  it('excluye la contraseña de obs-websocket y los logs', () => {
    const cfg = fakeObsConfig()
    const out = tmp('bk')
    const b = createBackup(cfg, out, 'Prueba', new Date(2026, 0, 2, 3, 4, 5))
    expect(b.id).toBe('2026-01-02_03-04-05')
    expect(existsSync(join(b.path, 'basic', 'scenes', 'Mis escenas.json'))).toBe(true)
    expect(existsSync(join(b.path, 'plugin_config', 'move-transition', 'x.json'))).toBe(true)
    expect(existsSync(join(b.path, 'plugin_config', 'obs-websocket'))).toBe(false)
    expect(existsSync(join(b.path, 'logs'))).toBe(false)
    expect(listBackups(out)[0]).toMatchObject({ id: b.id, label: 'Prueba' })
  })

  it('restaurar guarda antes el estado actual y no toca obs-websocket', () => {
    const cfg = fakeObsConfig()
    const out = tmp('bk')
    const b = createBackup(cfg, out, 'Buena', new Date(2026, 0, 1))
    writeFileSync(join(cfg, 'basic', 'scenes', 'Mis escenas.json'), '{"v":2}')
    writeFileSync(join(cfg, 'plugin_config', 'obs-websocket', 'config.json'), '{"server_password":"nueva"}')
    const safety = restoreBackup(cfg, out, b.id)
    expect(readFileSync(join(cfg, 'basic', 'scenes', 'Mis escenas.json'), 'utf8')).toBe('{"v":1}')
    expect(readFileSync(join(cfg, 'plugin_config', 'obs-websocket', 'config.json'), 'utf8')).toContain('nueva')
    expect(readFileSync(join(safety.path, 'basic', 'scenes', 'Mis escenas.json'), 'utf8')).toBe('{"v":2}')
    expect(() => restoreBackup(cfg, out, '../../etc')).toThrow()
    expect(readdirSync(out).length).toBe(2)
  })
})

describe('Kick', () => {
  it('servicio personalizado con la URL del panel y como mucho 8000 kbps', () => {
    for (const q of ['alta', 'media', 'baja'] as const) {
      const p = buildPreset({ goal: 'stream', quality: q, platform: 'kick', encoder: 'nvenc', replaySeconds: 30, recordDir: '/v' })
      expect(p.summary.videoKbps!).toBeLessThanOrEqual(8000)
      expect(p.summary.width).toBeLessThanOrEqual(1920)
      expect(p.summary.fps).toBeLessThanOrEqual(60)
    }
    expect(buildPreset({ goal: 'stream', quality: 'alta', platform: 'kick', encoder: 'x264', replaySeconds: 30, recordDir: '/v' }).summary.notes.join(' ')).toMatch(/8000 kbps/)
    const url = 'rtmps://fa723fc1b171.global-contribute.live-video.net/app'
    expect(streamServiceRequest('kick', 'sk_us-west-2_abc', url).requestData).toEqual({ streamServiceType: 'rtmp_custom', streamServiceSettings: { server: url, key: 'sk_us-west-2_abc', use_auth: false } })
    expect(() => streamServiceRequest('kick', 'k', null)).toThrow()
  })
})

describe('Micro: voz suave (ASMR)', () => {
  it('expansor suave, EQ cálido y compresor con ganancia, dentro de los rangos de OBS', async () => {
    const { micFilterSpecs, planMicFilters } = await import('../src/main/features/scenes')
    const f = micFilterSpecs('asmr', 0)
    const by = (b: string) => f.find((x) => x.base === b)!.settings as Record<string, number | string>
    expect(f.map((x) => x.base)).toEqual(['noise_suppress_filter', 'expander_filter', 'basic_eq_filter', 'compressor_filter', 'limiter_filter'])
    expect(by('expander_filter')).toMatchObject({ presets: 'expander', detector: 'RMS' })
    expect(by('expander_filter').ratio).toBeGreaterThanOrEqual(1)
    expect(by('expander_filter').ratio).toBeLessThanOrEqual(20)
    for (const k of ['low', 'mid', 'high']) expect(Math.abs(by('basic_eq_filter')[k] as number)).toBeLessThanOrEqual(20)
    expect(by('compressor_filter').threshold).toBeGreaterThanOrEqual(-60)
    expect(f.some((x) => x.base === 'noise_gate_filter')).toBe(false)
    const plan = planMicFilters('Mic', 'asmr', 2, ['gain_filter', 'noise_suppress_filter_v2', 'expander_filter', 'basic_eq_filter', 'compressor_filter', 'limiter_filter'], [])
    expect(plan.missing).toEqual([])
    expect(plan.requests.map((r) => (r.requestData as { filterKind: string }).filterKind)).toContain('noise_suppress_filter_v2')
  })
})
