import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import type { AppSettings, LinkQuality } from '@shared/types'

export const DEFAULT_PORTS = {
  discovery: 47811,
  peer: 47812,
  udpTest: 47813,
  obsWs: 4455,
  srt: 9710
} as const

const QUALITIES: LinkQuality[] = ['1080p60', '1080p30', '720p60', '720p30']

export function defaultSettings(): AppSettings {
  return {
    role: null,
    deviceName: hostname().replace(/\.local$/, ''),
    deviceId: randomUUID(),
    peerPort: DEFAULT_PORTS.peer,
    udpTestPort: DEFAULT_PORTS.udpTest,
    obsWsPort: DEFAULT_PORTS.obsWs,
    transport: 'ndi',
    linkQuality: '1080p60',
    srtPort: DEFAULT_PORTS.srt,
    srtLatencyMs: 120,
    srtBitrateKbps: 25000,
    pairedPeer: null,
    manualPeerHost: null,
    theme: 'dark',
    rememberChoice: false,
    lastGoal: null,
    lastQuality: null,
    streamTarget: null,
    clipSeconds: 30,
    clipHotkey: 'CommandOrControl+Alt+C',
    cloud: { provider: 'none', autoUpload: false, gdriveFolderName: 'Clips OBS', rcloneRemote: '', googleClientId: '' },
    sceneHotkeys: true,
    micPreset: null,
    micSource: 'game',
    stingerPath: null,
    sceneImages: {}
  }
}

const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 1023 && (v as number) < 65536

/** Valida y completa un objeto de ajustes leído de disco (tolerante a versiones viejas). */
export function sanitizeSettings(raw: unknown, base = defaultSettings()): AppSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppSettings>
  const s: AppSettings = { ...base }
  if (r.role === 'game' || r.role === 'broadcast' || r.role === null) s.role = r.role
  if (typeof r.deviceName === 'string' && r.deviceName.trim()) s.deviceName = r.deviceName.trim().slice(0, 64)
  if (typeof r.deviceId === 'string' && /^[0-9a-f-]{36}$/i.test(r.deviceId)) s.deviceId = r.deviceId
  if (isPort(r.peerPort)) s.peerPort = r.peerPort
  if (isPort(r.udpTestPort)) s.udpTestPort = r.udpTestPort
  if (isPort(r.obsWsPort)) s.obsWsPort = r.obsWsPort
  if (isPort(r.srtPort)) s.srtPort = r.srtPort
  if (r.transport === 'ndi' || r.transport === 'srt') s.transport = r.transport
  if (r.linkQuality && QUALITIES.includes(r.linkQuality)) s.linkQuality = r.linkQuality
  if (Number.isInteger(r.srtLatencyMs) && r.srtLatencyMs! >= 20 && r.srtLatencyMs! <= 2000) s.srtLatencyMs = r.srtLatencyMs!
  if (Number.isInteger(r.srtBitrateKbps) && r.srtBitrateKbps! >= 2000 && r.srtBitrateKbps! <= 100000)
    s.srtBitrateKbps = r.srtBitrateKbps!
  if (r.pairedPeer && typeof r.pairedPeer === 'object') {
    const p = r.pairedPeer
    if (typeof p.id === 'string' && typeof p.name === 'string' && isValidHost(p.host) && isPort(p.port))
      s.pairedPeer = { id: p.id, name: p.name.slice(0, 64), host: p.host, port: p.port }
  } else if (r.pairedPeer === null) s.pairedPeer = null
  if (r.manualPeerHost === null || isValidHost(r.manualPeerHost)) s.manualPeerHost = r.manualPeerHost ?? null
  if (r.theme === 'dark' || r.theme === 'light') s.theme = r.theme
  if (typeof r.rememberChoice === 'boolean') s.rememberChoice = r.rememberChoice
  if (r.lastGoal === 'stream' || r.lastGoal === 'record' || r.lastGoal === null) s.lastGoal = r.lastGoal
  if (r.lastQuality === 'alta' || r.lastQuality === 'media' || r.lastQuality === 'baja' || r.lastQuality === null) s.lastQuality = r.lastQuality
  if (r.streamTarget === null) s.streamTarget = null
  else if (r.streamTarget && ['twitch', 'youtube', 'kick', 'custom_rtmp', 'custom_srt'].includes(r.streamTarget.platform)) {
    const server = typeof r.streamTarget.server === 'string' && isValidStreamUrl(r.streamTarget.server) ? r.streamTarget.server : null
    s.streamTarget = { platform: r.streamTarget.platform, server }
  }
  if (Number.isInteger(r.clipSeconds) && r.clipSeconds! >= 5 && r.clipSeconds! <= 600) s.clipSeconds = r.clipSeconds!
  if (typeof r.clipHotkey === 'string' && /^[A-Za-z0-9+]{3,40}$/.test(r.clipHotkey)) s.clipHotkey = r.clipHotkey
  if (r.cloud && typeof r.cloud === 'object') {
    const c = r.cloud
    s.cloud = {
      provider: ['none', 'gdrive', 'youtube', 'rclone'].includes(c.provider) ? c.provider : s.cloud.provider,
      autoUpload: typeof c.autoUpload === 'boolean' ? c.autoUpload : s.cloud.autoUpload,
      gdriveFolderName: typeof c.gdriveFolderName === 'string' && c.gdriveFolderName.trim() ? c.gdriveFolderName.trim().slice(0, 100) : s.cloud.gdriveFolderName,
      rcloneRemote: typeof c.rcloneRemote === 'string' && /^[\w .:/-]{0,200}$/.test(c.rcloneRemote) ? c.rcloneRemote : s.cloud.rcloneRemote,
      googleClientId: typeof c.googleClientId === 'string' && /^[\w.-]{0,200}$/.test(c.googleClientId) ? c.googleClientId : s.cloud.googleClientId
    }
  }
  if (typeof r.sceneHotkeys === 'boolean') s.sceneHotkeys = r.sceneHotkeys
  if (r.micSource === 'game' || r.micSource === 'local') s.micSource = r.micSource
  if (r.micPreset === null || r.micPreset === 'suave' || r.micPreset === 'normal' || r.micPreset === 'fuerte' || r.micPreset === 'asmr') s.micPreset = r.micPreset ?? s.micPreset
  if (r.sceneImages && typeof r.sceneImages === 'object') {
    const out: AppSettings['sceneImages'] = {}
    for (const k of ['game', 'starting', 'brb', 'ending'] as const) {
      const v = (r.sceneImages as Record<string, unknown>)[k]
      if (v === null || (typeof v === 'string' && v.length < 1024)) out[k] = v as string | null
    }
    s.sceneImages = out
  }
  if (r.stingerPath === null || (typeof r.stingerPath === 'string' && r.stingerPath.length < 1024)) s.stingerPath = r.stingerPath ?? s.stingerPath
  return s
}

/** URL de servidor de streaming personalizada: rtmp, rtmps o srt, sin espacios. */
export function isValidStreamUrl(v: string): boolean {
  return /^(rtmps?|srt):\/\/[^\s]{3,500}$/i.test(v)
}

/** Acepta IPv4 o nombre de host sencillo (sin esquema, ruta ni espacios). */
export function isValidHost(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 253) return false
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(v)) return v.split('.').every((n) => Number(n) <= 255)
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,62})(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,62}))*$/.test(v)
}

export class SettingsStore {
  private current: AppSettings

  constructor(private readonly file: string) {
    let raw: unknown = null
    if (existsSync(file)) {
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        raw = null
      }
    }
    this.current = sanitizeSettings(raw)
    if (!raw) this.save()
  }

  get(): AppSettings {
    return { ...this.current }
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.current = sanitizeSettings({ ...this.current, ...patch }, this.current)
    this.save()
    return this.get()
  }

  private save(): void {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.current, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
