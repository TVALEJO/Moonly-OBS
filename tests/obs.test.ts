import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OBSWebSocket } from 'obs-websocket-js/json'
import { afterEach, describe, expect, it } from 'vitest'
import { ObsController, type ObsClient } from '../src/main/obs/controller'
import { parseRegDefault } from '../src/main/obs/install'
import { obsConfigDir, pluginDirs, wsConfigPath, obsExecutableCandidates, macAppBundle } from '../src/main/obs/paths'
import { generateWsPassword, mergeWsConfig, readWsConfig, wsConfigMatches, writeWsConfig } from '../src/main/obs/wsconfig'
import { nullLogger } from '../src/main/logger'
import { startFakeObs, type FakeObs } from './helpers/fakeObsServer'

describe('rutas de OBS', () => {
  it('macOS', () => {
    const env = { platform: 'darwin' as const, home: '/Users/a' }
    expect(obsConfigDir(env)).toBe('/Users/a/Library/Application Support/obs-studio')
    expect(wsConfigPath(env)).toBe('/Users/a/Library/Application Support/obs-studio/plugin_config/obs-websocket/config.json')
    expect(pluginDirs(env).primary).toBe('/Users/a/Library/Application Support/obs-studio/plugins')
    expect(obsExecutableCandidates(env)[0]).toBe('/Applications/OBS.app/Contents/MacOS/OBS')
    expect(macAppBundle('/Applications/OBS.app/Contents/MacOS/OBS')).toBe('/Applications/OBS.app')
  })
  it('Windows (OBS 33+: ProgramData\\obs-studio\\plugins)', () => {
    const env = { platform: 'win32' as const, home: 'C:\\Users\\a', appData: 'C:\\Users\\a\\AppData\\Roaming', programData: 'C:\\ProgramData' }
    expect(obsConfigDir(env)).toBe('C:\\Users\\a\\AppData\\Roaming\\obs-studio')
    expect(wsConfigPath(env)).toBe('C:\\Users\\a\\AppData\\Roaming\\obs-studio\\plugin_config\\obs-websocket\\config.json')
    expect(pluginDirs(env).primary).toBe('C:\\ProgramData\\obs-studio\\plugins')
    expect(obsExecutableCandidates(env)[0]).toBe('C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe')
  })
  it('parsea la clave de registro de OBS', () => {
    const out = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OBS Studio\r\n    (Default)    REG_SZ    C:\\Program Files\\obs-studio\r\n'
    expect(parseRegDefault(out)).toBe('C:\\Program Files\\obs-studio')
    expect(parseRegDefault('nada')).toBeNull()
  })
})

describe('config de obs-websocket', () => {
  it('genera contraseñas fuertes y distintas', () => {
    const a = generateWsPassword()
    expect(a).toMatch(/^[A-Za-z0-9]{32}$/)
    expect(generateWsPassword()).not.toBe(a)
  })
  it('fusiona conservando claves desconocidas y activa auth', () => {
    const cfg = mergeWsConfig({ server_enabled: false, extra: 1, server_port: 4455 }, 4460, 'pw')
    expect(cfg).toMatchObject({ server_enabled: true, auth_required: true, server_port: 4460, server_password: 'pw', extra: 1, first_load: false })
    expect(wsConfigMatches(cfg, 4460, 'pw')).toBe(true)
    expect(wsConfigMatches(cfg, 4460, 'otra')).toBe(false)
    expect(wsConfigMatches(null, 4460, 'pw')).toBe(false)
  })
  it('escribe de forma atómica con copia de seguridad', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-ws-'))
    const file = join(dir, 'plugin_config', 'obs-websocket', 'config.json')
    writeWsConfig(file, { server_enabled: false })
    writeWsConfig(file, mergeWsConfig(readWsConfig(file), 4455, 'x'))
    expect(readWsConfig(file)?.server_enabled).toBe(true)
    expect(JSON.parse(readFileSync(`${file}.companion-backup`, 'utf8')).server_enabled).toBe(false)
    writeFileSync(file, '{roto')
    expect(readWsConfig(file)).toBeNull()
    expect(existsSync(`${file}.tmp`)).toBe(false)
  })
})

describe('ObsController contra un servidor obs-websocket v5 falso', () => {
  let fake: FakeObs | null = null
  let ctl: ObsController | null = null
  afterEach(async () => {
    await ctl?.disconnect()
    await fake?.close()
    fake = null
    ctl = null
  })

  const make = (pollMs = 50) =>
    new ObsController({ createClient: () => new OBSWebSocket() as unknown as ObsClient, log: nullLogger, pollMs, maxBackoffMs: 100 })

  it('se autentica, obtiene versión y estadísticas', async () => {
    fake = await startFakeObs('secreto')
    ctl = make()
    await ctl.connect(`ws://127.0.0.1:${fake.port}`, 'secreto')
    const s = ctl.getStatus()
    expect(s.connected).toBe(true)
    expect(s.version).toBe('33.0.3')
    expect(s.fps).toBe(60)
    expect(fake.requests.map((r) => r.requestType)).toContain('GetStats')
  })

  it('traduce un fallo de contraseña (cierre 4009) a OBS_AUTH_FAILED', async () => {
    fake = await startFakeObs('secreto')
    ctl = make()
    await expect(ctl.connect(`ws://127.0.0.1:${fake.port}`, 'mala')).rejects.toMatchObject({ code: 'OBS_AUTH_FAILED' })
    expect(ctl.getStatus().lastError?.code).toBe('OBS_AUTH_FAILED')
  })

  it('reconecta solo cuando OBS aparece más tarde', async () => {
    ctl = make()
    // Puerto sin servidor: no lanza, programa reintentos.
    const probe = await startFakeObs('pw')
    const port = probe.port
    await probe.close()
    await ctl.connect(`ws://127.0.0.1:${port}`, 'pw')
    expect(ctl.connected).toBe(false)
    expect(ctl.getStatus().lastError?.code).toBe('OBS_NOT_RUNNING')
    await ctl.disconnect()
  })

  it('run() ignora fallos opcionales y aborta en obligatorios con mensaje claro', async () => {
    fake = await startFakeObs('pw', {
      CreateScene: () => {
        throw new Error('ya existe')
      },
      SetCurrentProgramScene: () => ({})
    })
    ctl = make()
    await ctl.connect(`ws://127.0.0.1:${fake.port}`, 'pw')
    const r = await ctl.run([
      { requestType: 'CreateScene', requestData: { sceneName: 'x' }, optional: true },
      { requestType: 'SetCurrentProgramScene', requestData: { sceneName: 'x' } }
    ])
    expect(r.failedOptional).toEqual(['CreateScene'])
    await expect(ctl.run([{ requestType: 'CreateScene', requestData: { sceneName: 'x' } }])).rejects.toMatchObject({
      code: 'OBS_REQUEST_FAILED'
    })
  })

  it('refleja eventos de stream en el estado', async () => {
    fake = await startFakeObs('pw')
    ctl = make(60_000)
    await ctl.connect(`ws://127.0.0.1:${fake.port}`, 'pw')
    const got = new Promise<boolean>((r) => ctl!.once('status', (s) => r(s.streaming)))
    fake.sendEvent('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' })
    expect(await got).toBe(true)
  })
})
