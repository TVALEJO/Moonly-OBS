import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { AppError } from '@shared/errors'

/**
 * Interfaz mínima de cifrado. En producción es `electron.safeStorage`
 * (macOS: clave guardada en el Llavero; Windows: DPAPI del usuario).
 */
export interface CryptoBackend {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(enc: Buffer): string
}

export type SecretName =
  | 'obs.websocketPassword'
  | 'peer.pairingKey'
  | `stream.key.${string}`
  | `oauth.${string}`
  | 'update.githubToken'

/**
 * Almacén de secretos: cada valor se cifra con el llavero del SO y sólo
 * el texto cifrado (base64) se guarda en disco, con permisos 0600.
 */
export class SecretStore {
  private cache: Record<string, string> | null = null

  constructor(
    private readonly file: string,
    private readonly backend: CryptoBackend
  ) {}

  private load(): Record<string, string> {
    if (this.cache) return this.cache
    if (!existsSync(this.file)) return (this.cache = {})
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      this.cache = parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
    } catch {
      this.cache = {}
    }
    return this.cache
  }

  private persist(): void {
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.cache ?? {}, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  private ensureAvailable(): void {
    if (!this.backend.isEncryptionAvailable()) throw new AppError('SECRETS_UNAVAILABLE')
  }

  get(name: SecretName): string | null {
    const enc = this.load()[name]
    if (!enc) return null
    this.ensureAvailable()
    try {
      return this.backend.decryptString(Buffer.from(enc, 'base64'))
    } catch (e) {
      throw new AppError('SECRETS_UNAVAILABLE', `No se pudo descifrar ${name}: ${String(e)}`)
    }
  }

  set(name: SecretName, value: string): void {
    this.ensureAvailable()
    const data = this.load()
    data[name] = this.backend.encryptString(value).toString('base64')
    this.persist()
  }

  delete(name: SecretName): void {
    const data = this.load()
    if (name in data) {
      delete data[name]
      this.persist()
    }
  }

  has(name: SecretName): boolean {
    return Boolean(this.load()[name])
  }
}
