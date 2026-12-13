import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const SECRET_KEYS = /(pass(word)?|secret|token|key|code|authorization|auth)/i

/** Enmascara valores sensibles en objetos antes de escribirlos al log. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[…]'
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) && v != null && v !== '' ? '***' : redact(v, depth + 1)
    }
    return out
  }
  if (typeof value === 'string') {
    // URLs con secretos en query (p.ej. passphrase SRT) o streamkeys largos.
    return value.replace(/(passphrase|key|password|token)=([^&\s]+)/gi, '$1=***')
  }
  return value
}

export interface LoggerOptions {
  dir: string
  fileName?: string
  maxBytes?: number
  maxFiles?: number
  echo?: boolean
}

/** Logger con rotación por tamaño: app.log, app.1.log … app.(maxFiles-1).log */
export class RotatingLogger {
  private readonly file: string
  private readonly maxBytes: number
  private readonly maxFiles: number
  private readonly echo: boolean

  constructor(private readonly opts: LoggerOptions) {
    mkdirSync(opts.dir, { recursive: true })
    this.file = join(opts.dir, opts.fileName ?? 'app.log')
    this.maxBytes = opts.maxBytes ?? 2 * 1024 * 1024
    this.maxFiles = Math.max(1, opts.maxFiles ?? 5)
    this.echo = opts.echo ?? false
  }

  get path(): string {
    return this.file
  }

  private rotatedName(i: number): string {
    return this.file.replace(/\.log$/, `.${i}.log`)
  }

  private rotateIfNeeded(): void {
    if (!existsSync(this.file) || statSync(this.file).size < this.maxBytes) return
    const oldest = this.rotatedName(this.maxFiles - 1)
    if (this.maxFiles > 1 && existsSync(oldest)) unlinkSync(oldest)
    for (let i = this.maxFiles - 2; i >= 1; i--) {
      const src = this.rotatedName(i)
      if (existsSync(src)) renameSync(src, this.rotatedName(i + 1))
    }
    if (this.maxFiles > 1) renameSync(this.file, this.rotatedName(1))
    else unlinkSync(this.file)
  }

  log(level: LogLevel, scope: string, msg: string, data?: unknown): void {
    const line =
      `${new Date().toISOString()} [${level.toUpperCase()}] [${scope}] ${msg}` +
      (data === undefined ? '' : ` ${safeJson(redact(data))}`) +
      '\n'
    try {
      this.rotateIfNeeded()
      appendFileSync(this.file, line, { encoding: 'utf8', mode: 0o600 })
    } catch {
      // Nunca dejar que el logging tumbe la app.
    }
    if (this.echo) process.stdout.write(line)
  }

  scope(name: string): ScopedLogger {
    return {
      debug: (m, d) => this.log('debug', name, m, d),
      info: (m, d) => this.log('info', name, m, d),
      warn: (m, d) => this.log('warn', name, m, d),
      error: (m, d) => this.log('error', name, m, d)
    }
  }
}

export interface ScopedLogger {
  debug(msg: string, data?: unknown): void
  info(msg: string, data?: unknown): void
  warn(msg: string, data?: unknown): void
  error(msg: string, data?: unknown): void
}

export const nullLogger: ScopedLogger = { debug() {}, info() {}, warn() {}, error() {} }

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, val) => (val instanceof Error ? { name: val.name, message: val.message } : val))
  } catch {
    return String(v)
  }
}
