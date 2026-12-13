import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Formato real de config.json de obs-websocket 5.x (ver src/Config.cpp del repo
 * obsproject/obs-websocket): first_load, server_enabled, server_port,
 * alerts_enabled, auth_required, server_password.
 * OBS reescribe este archivo al cerrarse, así que sólo se modifica con OBS cerrado.
 */
export interface ObsWsConfig {
  first_load?: boolean
  server_enabled?: boolean
  server_port?: number
  alerts_enabled?: boolean
  auth_required?: boolean
  server_password?: string
  [k: string]: unknown
}

export function generateWsPassword(): string {
  // 32 caracteres alfanuméricos (~190 bits). Sin símbolos para evitar problemas de escape.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = randomBytes(64)
  let out = ''
  for (const b of bytes) {
    if (b < alphabet.length * 4) out += alphabet[b % alphabet.length]
    if (out.length === 32) break
  }
  return out.length === 32 ? out : generateWsPassword()
}

export function mergeWsConfig(existing: ObsWsConfig | null, port: number, password: string): ObsWsConfig {
  return {
    ...(existing ?? {}),
    first_load: false,
    server_enabled: true,
    server_port: port,
    alerts_enabled: false,
    auth_required: true,
    server_password: password
  }
}

export function wsConfigMatches(cfg: ObsWsConfig | null, port: number, password: string): boolean {
  return (
    !!cfg &&
    cfg.server_enabled === true &&
    cfg.auth_required === true &&
    cfg.server_port === port &&
    cfg.server_password === password
  )
}

export function readWsConfig(path: string): ObsWsConfig | null {
  if (!existsSync(path)) return null
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return v && typeof v === 'object' ? (v as ObsWsConfig) : null
  } catch {
    return null
  }
}

/** Escribe la config de forma atómica y guarda copia de seguridad de la anterior. */
export function writeWsConfig(path: string, cfg: ObsWsConfig): void {
  mkdirSync(dirname(path), { recursive: true })
  if (existsSync(path)) copyFileSync(path, `${path}.companion-backup`)
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(cfg, null, 4), { mode: 0o600 })
  renameSync(tmp, path)
}
