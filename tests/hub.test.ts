import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OBSWebSocket } from 'obs-websocket-js/json'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CompanionCore } from '../src/main/core'
import { RotatingLogger } from '../src/main/logger'
import type { ObsClient } from '../src/main/obs/controller'
import type { CryptoBackend } from '../src/main/secrets'
import { defaultSettings } from '../src/main/settings'
import { startFakeObs, type FakeObs } from './helpers/fakeObsServer'

const crypto: CryptoBackend = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString()
}

describe('Fases 2–4 contra un OBS falso (obs-websocket v5 real por loopback)', () => {
  let obs: FakeObs
  let core: CompanionCore
  let dir: string
  const profiles = { current: 'Sin título', list: ['Sin título'] }
  const scenes = ['Companion - Juego']
  const inputs: string[] = []
  const filters: string[] = ['Companion - Compresor', 'Mi EQ']
  let replayActive = false
  let replayFile = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-hub-'))
    mkdirSync(join(dir, 'Desktop'))
    mkdirSync(join(dir, 'Videos'))
    // Configuración de OBS mínima para que la copia automática funcione.
    const cfgDir = process.platform === 'darwin' ? join(dir, 'Library', 'Application Support', 'obs-studio') : process.platform === 'win32' ? join(dir, 'AppData', 'Roaming', 'obs-studio') : join(dir, '.config', 'obs-studio')
    mkdirSync(join(cfgDir, 'basic', 'scenes'), { recursive: true })
    writeFileSync(join(cfgDir, 'global.ini'), '[General]')
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...defaultSettings(), role: 'broadcast', deviceName: 'MAC' }))
    obs = await startFakeObs('pw', {
      GetProfileList: () => ({ currentProfileName: profiles.current, profiles: profiles.list }),
      CreateProfile: ({ profileName }) => {
        profiles.list.push(profileName)
        profiles.current = profileName
        return {}
      },
      SetCurrentProfile: ({ profileName }) => {
        if (!profiles.list.includes(profileName)) throw new Error('no existe')
        profiles.current = profileName
        return {}
      },
      GetVideoSettings: () => ({ baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 }),
      SetVideoSettings: () => ({}),
      SetProfileParameter: () => ({}),
      SetStreamServiceSettings: () => ({}),
      StartReplayBuffer: () => {
        replayActive = true
        return {}
      },
      GetReplayBufferStatus: () => ({ outputActive: replayActive }),
      StartStream: () => ({}),
      StartRecord: () => ({}),
      SaveReplayBuffer: () => {
        setTimeout(() => obs.sendEvent('ReplayBufferSaved', { savedReplayPath: replayFile }), 20)
        return {}
      },
      GetSceneList: () => ({ currentProgramSceneName: 'Companion - Juego', scenes: scenes.map((sceneName, i) => ({ sceneName, sceneIndex: i })) }),
      GetInputKindList: () => ({ inputKinds: ['color_source_v3', 'text_ft2_source_v2', 'text_gdiplus_v3', 'coreaudio_input_capture', 'wasapi_input_capture'] }),
      CreateScene: ({ sceneName }) => {
        scenes.push(sceneName)
        return {}
      },
      CreateInput: ({ inputName }) => {
        inputs.push(inputName)
        return { sceneItemId: inputs.length }
      },
      SetSceneItemTransform: () => ({}),
      GetSceneItemId: ({ sourceName }) => {
        if (!inputs.includes(sourceName)) throw new Error('no existe')
        return { sceneItemId: inputs.indexOf(sourceName) + 1 }
      },
      SetSceneItemEnabled: () => ({}),
      GetInputList: () => ({ inputs: inputs.map((inputName) => ({ inputName })) }),
      CreateSceneItem: () => ({ sceneItemId: 99 }),
      GetInputPropertiesListPropertyItems: () => ({ propertyItems: [{ itemName: 'Predeterminado', itemValue: 'default', itemEnabled: true }, { itemName: 'USB Mic', itemValue: 'usb-1', itemEnabled: true }] }),
      GetInputSettings: () => ({ inputSettings: { device_id: 'default' } }),
      SetInputSettings: () => ({}),
      GetSourceFilterKindList: () => ({ sourceFilterKinds: ['gain_filter', 'noise_suppress_filter_v2', 'noise_gate_filter', 'compressor_filter', 'limiter_filter'] }),
      GetSourceFilterList: () => ({ filters: filters.map((filterName) => ({ filterName })) }),
      RemoveSourceFilter: () => ({}),
      CreateSourceFilter: () => ({}),
      GetSceneTransitionList: () => ({ currentSceneTransitionName: 'Fundido', transitions: [{ transitionName: 'Fundido', transitionKind: 'fade_transition', transitionFixed: false }] }),
      SetCurrentSceneTransition: () => ({}),
      SetCurrentSceneTransitionDuration: () => ({})
    })
    core = new CompanionCore({
      userDataDir: dir,
      appVersion: 'test',
      env: { platform: process.platform, home: dir },
      crypto,
      logger: new RotatingLogger({ dir: join(dir, 'logs') }),
      createObsClient: () => new OBSWebSocket() as unknown as ObsClient,
      openExternal: async () => {},
      openPath: async () => {},
      discoveryPort: 47991,
      desktopDir: join(dir, 'Desktop'),
      videosDir: join(dir, 'Videos')
    })
    await core.start()
    await core.obs.connect(`ws://127.0.0.1:${obs.port}`, 'pw')
  })

  afterAll(async () => {
    await core.stop()
    await obs.close()
  })

  it('no deja emitir sin clave y la clave no aparece en el estado', async () => {
    await expect(core.hub.startSession('stream', 'media', 'twitch')).rejects.toMatchObject({ code: 'STREAM_KEY_MISSING' })
    expect(() => core.hub.saveStreamKey('twitch', 'live_123 456', null)).toThrow()
    core.hub.saveStreamKey('twitch', 'live_123456_secreta', null)
    // Kick pide también la URL del servidor (rtmps://).
    expect(() => core.hub.saveStreamKey('kick', 'sk_abc', null)).toThrow(/URL del servidor de Kick/)
    expect(() => core.hub.saveStreamKey('kick', 'sk_abc', 'srt://x:1')).toThrow(/rtmps/)
    const st = JSON.stringify(core.getState())
    expect(st).not.toContain('live_123456_secreta')
    expect(core.getState().features.streamKeys.twitch).toBe(true)
  })

  it('aplica el preset en un perfil propio, recarga salidas y arranca la emisión', async () => {
    obs.requests.length = 0
    const summary = await core.hub.startSession('stream', 'media', 'twitch')
    expect(summary.videoKbps).toBe(4500)
    const types = obs.requests.map((r) => r.requestType)
    expect(profiles.list).toContain('OBS Companion')
    expect(profiles.current).toBe('OBS Companion')
    // Recarga de perfil: sale a otro y vuelve.
    const switches = obs.requests.filter((r) => r.requestType === 'SetCurrentProfile').map((r) => r.requestData.profileName)
    expect(switches.slice(-2)).toEqual(['Sin título', 'OBS Companion'])
    const svc = obs.requests.find((r) => r.requestType === 'SetStreamServiceSettings')!
    expect(svc.requestData.streamServiceSettings).toEqual({ service: 'Twitch', server: 'auto', key: 'live_123456_secreta' })
    expect(types.indexOf('SetStreamServiceSettings')).toBeGreaterThan(types.lastIndexOf('SetCurrentProfile'))
    expect(types.slice(-2)).toEqual(['StartReplayBuffer', 'StartStream'])
    const bitrate = obs.requests.find((r) => r.requestType === 'SetProfileParameter' && r.requestData.parameterName === 'VBitrate')
    expect(bitrate?.requestData.parameterValue).toBe('4500')
    // Copia automática antes del primer cambio.
    expect(core.getState().features.backups.length).toBe(1)
  })

  it('el clip guardado por OBS acaba en Escritorio/Clips OBS', async () => {
    const src = join(dir, 'Videos', 'Clip 2026-12-12.mp4')
    writeFileSync(src, 'video')
    replayFile = src
    await new Promise((r) => setTimeout(r, 2200)) // que el sondeo vea la repetición activa
    await core.hub.clip()
    const target = join(dir, 'Desktop', 'Clips OBS', 'Clip 2026-12-12.mp4')
    for (let i = 0; i < 50 && !existsSync(target); i++) await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(target)).toBe(true)
    expect(existsSync(src)).toBe(false)
    expect(core.getState().features.clips.map((c) => c.name)).toContain('Clip 2026-12-12.mp4')
    expect(() => core.hub.uploadClip('/etc/passwd')).toThrow()
  })

  it('crea plantillas de escenas sin tocar las existentes', async () => {
    const r = await core.hub.createTemplates()
    expect(r.created).toEqual(['Companion - Iniciando', 'Companion - Ya volvemos', 'Companion - Fin'])
    const again = await core.hub.createTemplates()
    expect(again.created).toEqual([])
    expect(again.skipped.length).toBe(3)
  })

  it('imagen de escena: se copia a la app, se coloca a pantalla completa y oculta el título', async () => {
    const img = join(dir, 'mi-fondo.png')
    writeFileSync(img, 'png')
    obs.requests.length = 0
    await core.hub.setSceneImage('brb', img)
    const set = obs.requests.find((r) => r.requestType === 'SetInputSettings' || r.requestType === 'CreateInput')!
    const file = (set.requestData.inputSettings as { file: string }).file
    expect(file.startsWith(join(dir, 'scene-images'))).toBe(true)
    expect(existsSync(file)).toBe(true)
    const tr = obs.requests.find((r) => r.requestType === 'SetSceneItemTransform')
    expect(tr?.requestData.sceneItemTransform).toMatchObject({ boundsType: 'OBS_BOUNDS_SCALE_OUTER', boundsWidth: 1920 })
    expect(obs.requests.find((r) => r.requestType === 'SetSceneItemEnabled')?.requestData).toMatchObject({ sceneName: 'Companion - Ya volvemos', sceneItemEnabled: false })
    expect(core.getState().settings.sceneImages.brb).toBe(file)
    await expect(core.hub.setSceneImage('brb', join(dir, 'virus.exe'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await core.hub.setSceneImage('brb', null)
    expect(core.getState().settings.sceneImages.brb).toBeNull()
  })

  it('micro guiado: crea la fuente, lista dispositivos y aplica filtros sin borrar los del usuario', async () => {
    const devices = await core.hub.ensureMic()
    expect(devices.map((d) => d.id)).toEqual(['default', 'usb-1'])
    await core.hub.setMicDevice('usb-1')
    await expect(core.hub.setMicDevice('inventado')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    obs.requests.length = 0
    const missing = await core.hub.applyMic('normal', 4)
    expect(missing).toEqual([])
    const removed = obs.requests.filter((r) => r.requestType === 'RemoveSourceFilter').map((r) => r.requestData.filterName)
    expect(removed).toEqual(['Companion - Compresor'])
    expect(obs.requests.filter((r) => r.requestType === 'CreateSourceFilter').length).toBe(5)
  })

  it('transición de fundido por tipo', async () => {
    obs.requests.length = 0
    await core.hub.setTransition('fade', 500, null)
    expect(obs.requests.find((r) => r.requestType === 'SetCurrentSceneTransitionDuration')?.requestData).toEqual({ transitionDuration: 500 })
    await expect(core.hub.setTransition('stinger', 1000, null)).rejects.toMatchObject({ code: 'TRANSITION_MISSING' })
  })

  it('la clave de emisión no está en claro en disco (ajustes, secretos ni registros)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const all = [join(dir, 'settings.json'), join(dir, 'secrets.json'), ...readdirSync(join(dir, 'logs')).map((f) => join(dir, 'logs', f))]
    for (const f of all) expect(readFileSync(f, 'utf8')).not.toContain('live_123456_secreta')
  })

  it('el estado de plugins se calcula con la versión real de OBS', () => {
    const items = core.getState().features.plugins.items
    expect(items.length).toBeGreaterThan(5)
    expect(items.every((i) => i.state !== 'update_available')).toBe(true)
  })
})
