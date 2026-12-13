import { mkdtempSync, writeFileSync } from 'node:fs'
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

const dirs: Record<string, string> = {}

/** Con `reuse`, arranca otra vez sobre los mismos datos (como al abrir la app al día siguiente). */
function makeCore(role: 'game' | 'broadcast', ports: { peer: number; udp: number }, reuse = false) {
  const dir = reuse ? dirs[role]! : (dirs[role] = mkdtempSync(join(tmpdir(), `oc-e2e-${role}-`)))
  if (!reuse)
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ ...defaultSettings(), role, deviceName: role === 'game' ? 'PC-JUEGO' : 'MAC', peerPort: ports.peer, udpTestPort: ports.udp })
    )
  return new CompanionCore({
    userDataDir: dir,
    appVersion: '0.1.0-test',
    env: { platform: process.platform, home: dir },
    crypto,
    logger: new RotatingLogger({ dir: join(dir, 'logs') }),
    createObsClient: () => new OBSWebSocket() as unknown as ObsClient,
    openExternal: async () => {},
    openPath: async () => {},
    discoveryPort: 47990
  })
}

describe('E2E: PC de juego ↔ PC de emisión (OBS falsos, red real por loopback)', () => {
  let game: CompanionCore
  let mac: CompanionCore
  let obsGame: FakeObs
  let obsMac: FakeObs
  const ports = { peer: 47950 + Math.floor(Math.random() * 20), udp: 47975 + Math.floor(Math.random() * 10) }

  beforeAll(async () => {
    obsGame = await startFakeObs('pw-game', {
      GetSourceFilterKindList: () => ({ sourceFilterKinds: ['ndi_filter', 'color_filter'] }),
      SetVideoSettings: () => ({}),
      CreateScene: () => ({}),
      CreateInput: () => ({ sceneItemId: 1 }),
      SetCurrentProgramScene: () => ({}),
      StopStream: () => ({}),
      RemoveSourceFilter: () => ({}),
      CreateSourceFilter: () => ({}),
      SetProfileParameter: () => ({}),
      SetStreamServiceSettings: () => ({}),
      StartStream: () => ({})
    })
    obsMac = await startFakeObs('pw-mac', {
      GetInputKindList: () => ({ inputKinds: ['ndi_source', 'ffmpeg_source', 'coreaudio_input_capture'] }),
      CreateScene: () => ({}),
      RemoveInput: () => ({}),
      CreateInput: () => ({ inputUuid: 'u', sceneItemId: 7 }),
      GetVideoSettings: () => ({ baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 }),
      SetSceneItemTransform: () => ({}),
      GetInputPropertiesListPropertyItems: () => ({
        propertyItems: [
          { itemName: 'MAC (Cámara)', itemValue: 'MAC (Cámara)', itemEnabled: true },
          { itemName: 'PC-JUEGO (OBS Companion Juego)', itemValue: 'PC-JUEGO (OBS Companion Juego)', itemEnabled: true }
        ]
      }),
      SetInputSettings: () => ({}),
      SetCurrentProgramScene: () => ({})
    })
    game = makeCore('game', ports)
    mac = makeCore('broadcast', ports)
    await game.start()
    await mac.start()
    await game.obs.connect(`ws://127.0.0.1:${obsGame.port}`, 'pw-game')
    await mac.obs.connect(`ws://127.0.0.1:${obsMac.port}`, 'pw-mac')
  })

  afterAll(async () => {
    await game?.stop()
    await mac?.stop()
    await obsGame?.close()
    await obsMac?.close()
  })

  it('empareja con el código que muestra la PC de juego', async () => {
    game.startPairing()
    const code = game.getState().pairing.code!
    expect(code).toHaveLength(8)
    await expect(mac.pairWith('127.0.0.1', ports.peer, 'ZZZZ2222')).rejects.toMatchObject({ code: 'PEER_BAD_CODE' })
    await mac.pairWith('127.0.0.1', ports.peer, `${code.slice(0, 4)} ${code.slice(4)}`)
    expect(mac.getState().settings.pairedPeer?.name).toBe('PC-JUEGO')
    expect(game.getState().settings.pairedPeer?.name).toBe('MAC')
    expect(game.getState().pairing.open).toBe(false)
    expect(mac.getState().peer.reachable).toBe(true)
    expect(mac.getState().peer.status?.obs.connected).toBe(true)
  })

  it('conecta la señal por NDI: filtro en la PC de juego y fuente NDI en la Mac', async () => {
    mac.updateSettings({ transport: 'ndi', linkQuality: '1080p60' })
    await mac.connectLink()
    const filter = obsGame.requests.find((r) => r.requestType === 'CreateSourceFilter')
    expect(filter?.requestData).toMatchObject({ filterKind: 'ndi_filter', sourceName: 'Companion - Envío' })
    const set = obsMac.requests.find((r) => r.requestType === 'SetInputSettings')
    expect(set?.requestData).toMatchObject({ inputName: 'Companion - PC de juego', inputSettings: { ndi_source_name: 'PC-JUEGO (OBS Companion Juego)' } })
    const tr = obsMac.requests.find((r) => r.requestType === 'SetSceneItemTransform')
    expect(tr?.requestData).toMatchObject({ sceneItemId: 7, sceneItemTransform: { boundsWidth: 1920, boundsHeight: 1080 } })
  })

  it('conecta por SRT: la Mac escucha y la PC de juego transmite a la IP de la Mac', async () => {
    mac.updateSettings({ transport: 'srt', linkQuality: '720p60', srtBitrateKbps: 20000, srtLatencyMs: 150 })
    await mac.connectLink()
    const input = obsMac.requests.filter((r) => r.requestType === 'CreateInput').at(-1)
    expect(input?.requestData).toMatchObject({ inputKind: 'ffmpeg_source' })
    expect(String(input?.requestData.inputSettings.input)).toMatch(/^srt:\/\/0\.0\.0\.0:\d+\?mode=listener&latency=150000/)
    const svc = obsGame.requests.find((r) => r.requestType === 'SetStreamServiceSettings')
    // La PC de juego usa la IP desde la que le habló la Mac (127.0.0.1 en el test), no la que diga el mensaje.
    expect(svc?.requestData.streamServiceSettings.server).toMatch(/^srt:\/\/127\.0\.0\.1:\d+\?mode=caller&latency=150000/)
    expect(obsGame.requests.some((r) => r.requestType === 'StartStream')).toBe(true)
  })

  it('test de red completo con veredicto y recomendaciones en español', async () => {
    const r = await mac.runNetTest()
    expect(r.udp.received).toBeGreaterThan(350)
    expect(r.throughputMbps).toBeGreaterThan(50)
    expect(['ok', 'justo', 'insuficiente']).toContain(r.verdict)
    expect(r.headline.length).toBeGreaterThan(10)
    expect(r.recommendations.length).toBeGreaterThan(0)
    expect(mac.getState().netTest.result?.finishedAt).toBe(r.finishedAt)
  }, 30_000)

  it('al reiniciar las dos apps siguen emparejadas (sin código) y conservan los ajustes', async () => {
    await game.stop()
    await mac.stop()
    game = makeCore('game', ports, true)
    mac = makeCore('broadcast', ports, true)
    await game.start()
    await mac.start()
    // Nada de volver a emparejar: los datos y la clave (cifrada) siguen ahí.
    expect(mac.getState().settings.pairedPeer?.name).toBe('PC-JUEGO')
    expect(game.getState().settings.pairedPeer?.name).toBe('MAC')
    expect(mac.getState().settings).toMatchObject({ transport: 'srt', linkQuality: '720p60', srtBitrateKbps: 20000, srtLatencyMs: 150 })
    await game.obs.connect(`ws://127.0.0.1:${obsGame.port}`, 'pw-game')
    await mac.obs.connect(`ws://127.0.0.1:${obsMac.port}`, 'pw-mac')
    // La Mac vuelve a hablar con la PC de juego sola (sondeo periódico).
    for (let i = 0; i < 40 && !mac.getState().peer.reachable; i++) await new Promise((r) => setTimeout(r, 250))
    expect(mac.getState().peer.reachable).toBe(true)
    expect(mac.getState().peer.status?.name).toBe('PC-JUEGO')
  }, 30_000)

  it('el micro de la PC de juego se elige y configura desde la Mac, en la escena que se envía', async () => {
    const created: unknown[] = []
    let device = 'default'
    const filters: string[] = []
    Object.assign(obsGame.handlers, {
      GetInputList: () => ({ inputs: created.length ? [{ inputName: 'Companion - Micrófono' }] : [] }),
      GetSceneList: () => ({ currentProgramSceneName: 'Escena', scenes: [{ sceneName: 'Escena' }, { sceneName: 'Companion - Envío' }] }),
      CreateInput: (d: unknown) => (created.push(d), { sceneItemId: 3 }),
      GetInputPropertiesListPropertyItems: () => ({ propertyItems: [{ itemName: 'Predeterminado', itemValue: 'default' }, { itemName: 'Blue Yeti (USB)', itemValue: 'yeti-id' }] }),
      GetInputSettings: () => ({ inputSettings: { device_id: device } }),
      SetInputSettings: ({ inputSettings }: { inputSettings: { device_id: string } }) => ((device = inputSettings.device_id), {}),
      GetSceneItemList: () => ({ sceneItems: [{ sourceName: 'Companion - Micrófono' }] }),
      GetSourceFilterKindList: () => ({ sourceFilterKinds: ['noise_suppress_filter_v2', 'noise_gate_filter', 'compressor_filter', 'limiter_filter', 'gain_filter'] }),
      GetSourceFilterList: () => ({ filters: filters.map((filterName) => ({ filterName })) }),
      CreateSourceFilter: ({ filterName }: { filterName: string }) => (filters.push(filterName), {}),
      SetSourceFilterSettings: () => ({}),
      SetSourceFilterIndex: () => ({})
    })
    const info = await mac.remoteMicInfo()
    expect(info.devices.map((d) => d.name)).toContain('Blue Yeti (USB)')
    // Se crea en la escena de envío (no en la escena actual), para que viaje con el juego.
    expect(created[0]).toMatchObject({ sceneName: 'Companion - Envío', inputName: 'Companion - Micrófono' })
    await mac.remoteMicDevice('yeti-id')
    expect(device).toBe('yeti-id')
    await mac.remoteMicApply('normal', 3)
    expect(filters.length).toBeGreaterThan(2)
    expect(filters.every((f) => f.startsWith('Companion - '))).toBe(true)
  }, 30_000)

  it('Configurar todo: devuelve cada paso con lo hecho y lo pendiente, sin pararse en un fallo', async () => {
    mac.updateSettings({ transport: 'ndi' })
    obsGame.handlers.GetSourceFilterKindList = () => ({ sourceFilterKinds: ['ndi_filter', 'noise_suppress_filter_v2', 'expander_filter', 'basic_eq_filter', 'compressor_filter', 'limiter_filter'] })
    const steps = await mac.setupAll({ micPreset: 'asmr', quality: 'alta' })
    expect(steps.map((s) => s.title)).toEqual([
      'PC de juego: capturar y enviar juego y audio',
      'Escenas Iniciando, Ya volvemos y Fin',
      'Micrófono en la PC de juego',
      'Emisión a Kick desde esta Mac',
      'Transición suave'
    ])
    expect(steps[0]!.ok).toBe(true)
    expect(steps[2]).toMatchObject({ ok: true, detail: expect.stringMatching(/^Filtros aplicados/) })
    // Sin clave de Kick guardada, ese paso queda pendiente con una explicación en español.
    expect(steps[3]).toMatchObject({ ok: false, detail: expect.stringMatching(/Kick/) })
  }, 60_000)

  it('si la PC de juego no tiene DistroAV, error claro', async () => {
    obsGame.handlers.GetSourceFilterKindList = () => ({ sourceFilterKinds: [] })
    mac.updateSettings({ transport: 'ndi' })
    await expect(mac.connectLink()).rejects.toMatchObject({ code: 'OBS_PLUGIN_MISSING', message: expect.stringMatching(/^En la otra PC: .*en esa PC/) })
  })
})
