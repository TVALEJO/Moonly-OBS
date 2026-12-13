import { AppError } from '@shared/errors'
import type { SecretStore } from '../secrets'
import { GOOGLE_REVOKE_URL, SCOPES, authorizeLoopback, refreshAccessToken, type FetchFn, type TokenSet } from './oauth'
import type { GoogleAccount } from './providers'

/**
 * Cuenta de Google para un uso concreto (Drive o YouTube), con su propio
 * consentimiento mínimo. El refresh token va al llavero; el access token sólo en memoria.
 */
export class GoogleAccountStore implements GoogleAccount {
  private access: TokenSet | null = null

  constructor(
    readonly kind: keyof typeof SCOPES,
    private readonly secrets: SecretStore,
    private readonly clientId: () => string,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly f: FetchFn = fetch
  ) {}

  private get secretName() {
    return `oauth.${this.kind}.refresh` as const
  }

  private clientSecret(): string | null {
    return this.secrets.has('oauth.google.clientSecret') ? this.secrets.get('oauth.google.clientSecret') : null
  }

  isConnected(): boolean {
    return this.secrets.has(this.secretName)
  }

  async connect(): Promise<void> {
    const clientId = this.clientId()
    if (!clientId) throw new AppError('CLOUD_CONFIG_MISSING')
    const t = await authorizeLoopback({ clientId, clientSecret: this.clientSecret(), scope: SCOPES[this.kind], openExternal: this.openExternal, fetch: this.f })
    if (!t.refreshToken) throw new AppError('OAUTH_FAILED', 'Google no devolvió refresh_token')
    this.secrets.set(this.secretName, t.refreshToken)
    this.access = t
  }

  async disconnect(): Promise<void> {
    const rt = this.isConnected() ? this.secrets.get(this.secretName) : null
    this.secrets.delete(this.secretName)
    this.access = null
    if (rt) {
      // Revocación best-effort: si falla, el token ya no está guardado en este equipo.
      await this.f(GOOGLE_REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt }) }).catch(() => undefined)
    }
  }

  invalidate(): void {
    this.access = null
  }

  async token(): Promise<string> {
    if (this.access && this.access.expiresAt > Date.now()) return this.access.accessToken
    const rt = this.isConnected() ? this.secrets.get(this.secretName) : null
    if (!rt) throw new AppError('CLOUD_NOT_CONNECTED')
    const clientId = this.clientId()
    if (!clientId) throw new AppError('CLOUD_CONFIG_MISSING')
    try {
      this.access = await refreshAccessToken(this.f, clientId, this.clientSecret(), rt)
    } catch (e) {
      if (e instanceof AppError && e.code === 'CLOUD_NOT_CONNECTED') this.secrets.delete(this.secretName)
      throw e
    }
    if (this.access.refreshToken && this.access.refreshToken !== rt) this.secrets.set(this.secretName, this.access.refreshToken)
    return this.access.accessToken
  }
}
