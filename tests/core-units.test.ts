import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError, serializeError, toAppError } from '../src/shared/errors'
import { redact, RotatingLogger } from '../src/main/logger'
import { SecretStore, type CryptoBackend } from '../src/main/secrets'
import { defaultSettings, isValidHost, sanitizeSettings, SettingsStore } from '../src/main/settings'
import { classifyMacPort, classifyWindowsMedia, parseMacDefaultInterface, parseMacHardwarePorts } from '../src/main/system'
import {
  chooseNdiSource,
  ndiReceiverSettings,
  pickEncoder,
  planGameNdi,
  planGameSrt,
  srtCallerUrl,
  srtReceiverSettings
} from '../src/main/roles/transport'

const tmp = () => mkdtempSync(join(tmpdir(), 'oc-'))

/** Backend falso: "cifra" con XOR para comprobar que nunca se guarda en claro. */
const fakeCrypto = (available = true): CryptoBackend => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString()
})

describe('errores', () => {
  it('mensajes en español y serialización sin detalle técnico', () => {
    const e = new AppError('OBS_NOT_INSTALLED', 'stack técnico')
    expect(e.message).toMatch(/obsproject\.com/)
    expect(serializeError(e)).toEqual({ code: 'OBS_NOT_INSTALLED', message: e.message })
    expect(toAppError(new Error('x')).code).toBe('UNKNOWN')
  })
})

describe('logger', () => {
  it('enmascara secretos', () => {
    expect(redact({ password: 'p', nested: { streamKey: 'k', ok: 1 }, url: 'srt://h?passphrase=abc&x=1' })).toEqual({
      password: '***',
      nested: { streamKey: '***', ok: 1 },
      url: 'srt://h?passphrase=***&x=1'
    })
  })
  it('rota por tamaño y conserva N archivos', () => {
    const dir = tmp()
    const l = new RotatingLogger({ dir, maxBytes: 200, maxFiles: 3 })
    for (let i = 0; i < 40; i++) l.log('info', 't', `línea ${i} ${'x'.repeat(30)}`)
    expect(existsSync(join(dir, 'app.log'))).toBe(true)
    expect(existsSync(join(dir, 'app.1.log'))).toBe(true)
    expect(existsSync(join(dir, 'app.2.log'))).toBe(true)
    expect(existsSync(join(dir, 'app.3.log'))).toBe(false)
    expect(statSync(join(dir, 'app.log')).size).toBeLessThan(400)
  })
})

describe('secretos', () => {
  it('se guardan cifrados y se recuperan', () => {
    const f = join(tmp(), 'secrets.json')
    const s = new SecretStore(f, fakeCrypto())
    s.set('obs.websocketPassword', 'supersecreta')
    expect(readFileSync(f, 'utf8')).not.toContain('supersecreta')
    expect(new SecretStore(f, fakeCrypto()).get('obs.websocketPassword')).toBe('supersecreta')
    s.delete('obs.websocketPassword')
    expect(s.has('obs.websocketPassword')).toBe(false)
  })
  it('sin llavero disponible falla con error claro', () => {
    const s = new SecretStore(join(tmp(), 's.json'), fakeCrypto(false))
    expect(() => s.set('peer.pairingKey', 'x')).toThrowError(/llavero/)
  })
})

describe('ajustes', () => {
  it('valores por defecto y saneado', () => {
    const d = defaultSettings()
    expect(d.role).toBeNull()
    const s = sanitizeSettings({ role: 'hacker', peerPort: 80, transport: 'srt', srtLatencyMs: 5, pairedPeer: { id: 'x', name: 'n', host: 'bad host', port: 1 } })
    expect(s.role).toBeNull()
    expect(s.peerPort).toBe(d.peerPort)
    expect(s.transport).toBe('srt')
    expect(s.srtLatencyMs).toBe(d.srtLatencyMs)
    expect(s.pairedPeer).toBeNull()
  })
  it('persiste y tolera archivo corrupto', () => {
    const f = join(tmp(), 'settings.json')
    const st = new SettingsStore(f)
    st.update({ role: 'broadcast', linkQuality: '720p60' })
    expect(new SettingsStore(f).get().role).toBe('broadcast')
    writeFileSync(f, '{{{')
    expect(new SettingsStore(f).get().role).toBeNull()
  })
  it('hosts válidos', () => {
    expect(isValidHost('192.168.1.5')).toBe(true)
    expect(isValidHost('pc-juego.local')).toBe(true)
    expect(isValidHost('300.1.1.1')).toBe(false)
    expect(isValidHost('http://x')).toBe(false)
  })
})

describe('detección de red y hardware', () => {
  it('macOS: interfaz por defecto y tipo', () => {
    expect(parseMacDefaultInterface('   route to: default\ninterface: en0\n')).toBe('en0')
    const ports = parseMacHardwarePorts('Hardware Port: Ethernet\nDevice: en5\nEthernet Address: x\n\nHardware Port: Wi-Fi\nDevice: en0\n')
    expect(classifyMacPort(ports.en0)).toBe('wifi')
    expect(classifyMacPort(ports.en5)).toBe('ethernet')
  })
  it('Windows: tipo de medio', () => {
    expect(classifyWindowsMedia('Native 802.11\r\n')).toBe('wifi')
    expect(classifyWindowsMedia('802.3\r\n')).toBe('ethernet')
    expect(classifyWindowsMedia('')).toBe('unknown')
  })
  it('elige encoder por hardware', () => {
    expect(pickEncoder('win32', ['NVIDIA GeForce RTX 3060'])).toBe('nvenc')
    expect(pickEncoder('win32', ['AMD Radeon RX 6600'])).toBe('amd')
    expect(pickEncoder('win32', ['Intel(R) UHD Graphics 630'])).toBe('qsv')
    expect(pickEncoder('win32', ['Intel(R) UHD Graphics', 'NVIDIA GeForce GTX 1650'])).toBe('nvenc')
    expect(pickEncoder('win32', [])).toBe('x264')
    expect(pickEncoder('darwin', [])).toBe('apple_h264')
  })
})

describe('planes de transporte (obs-websocket v5)', () => {
  it('NDI en la PC de juego: escena + filtro ndi_filter, sin StartStream', () => {
    const plan = planGameNdi({ transport: 'ndi', linkQuality: '1080p60' })
    const types = plan.map((r) => r.requestType)
    expect(types).toContain('CreateSourceFilter')
    expect(types).not.toContain('StartStream')
    const f = plan.find((r) => r.requestType === 'CreateSourceFilter')!
    expect(f.requestData).toMatchObject({ filterKind: 'ndi_filter', filterSettings: { ndi_filter_ndiname: 'OBS Companion Juego' } })
    const v = plan.find((r) => r.requestType === 'SetVideoSettings')!
    expect(v.requestData).toMatchObject({ outputWidth: 1920, outputHeight: 1080, fpsNumerator: 60 })
    const cap = plan.find((r) => r.requestData?.inputKind === 'game_capture')!
    expect(cap.requestData).toMatchObject({ inputSettings: { capture_mode: 'any_fullscreen' } })
  })
  it('SRT en la PC de juego: encoder hardware en salida simple y servidor srt:// caller', () => {
    const plan = planGameSrt(
      { transport: 'srt', linkQuality: '720p60', srt: { host: '192.168.1.20', port: 9710, latencyMs: 120, bitrateKbps: 20000 } },
      'nvenc'
    )
    const enc = plan.find((r) => r.requestData?.parameterName === 'StreamEncoder')!
    expect(enc.requestData?.parameterValue).toBe('nvenc')
    const svc = plan.find((r) => r.requestType === 'SetStreamServiceSettings')!
    expect(svc.requestData).toMatchObject({
      streamServiceType: 'rtmp_custom',
      streamServiceSettings: { server: 'srt://192.168.1.20:9710?mode=caller&latency=120000&pkt_size=1316' }
    })
    expect(plan.at(-1)?.requestType).toBe('StartStream')
  })
  it('receptores en la Mac', () => {
    expect(ndiReceiverSettings('PC (OBS Companion Juego)')).toMatchObject({ ndi_source_name: 'PC (OBS Companion Juego)', latency: 1, ndi_sync: 1 })
    expect(srtReceiverSettings(9710, 120)).toMatchObject({ is_local_file: false, input: 'srt://0.0.0.0:9710?mode=listener&latency=120000&pkt_size=1316' })
    expect(srtCallerUrl('h', 1, 50)).toContain('latency=50000')
  })
  it('elige la fuente NDI correcta', () => {
    const items = [
      { itemName: 'MAC (Cámara)', itemValue: 'MAC (Cámara)' },
      { itemName: 'OTRA (OBS Companion Juego)', itemValue: 'OTRA (OBS Companion Juego)' },
      { itemName: 'PC-JUEGO (OBS Companion Juego)', itemValue: 'PC-JUEGO (OBS Companion Juego)' }
    ]
    expect(chooseNdiSource(items, 'pc-juego')).toBe('PC-JUEGO (OBS Companion Juego)')
    expect(chooseNdiSource(items)).toBe('OTRA (OBS Companion Juego)')
    expect(chooseNdiSource([{ itemValue: 'X (Cam)' }])).toBeNull()
  })
})
