import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { AppError } from '@shared/errors'

/**
 * OAuth 2.0 para apps de escritorio con PKCE y redirección loopback
 * (developers.google.com/identity/protocols/oauth2/native-app):
 *  - redirect_uri http://127.0.0.1:<puerto>, code_challenge_method S256.
 *  - "Desktop apps are public clients": client_secret es opcional en el intercambio.
 */

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

export const SCOPES = {
  /** Sólo archivos creados por la app (no ve el resto de tu Drive). */
  gdrive: 'https://www.googleapis.com/auth/drive.file',
  youtube: 'https://www.googleapis.com/auth/youtube.upload'
} as const

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export interface TokenSet {
  accessToken: string
  expiresAt: number
  refreshToken: string | null
}

export type FetchFn = typeof fetch

export interface AuthorizeOptions {
  clientId: string
  clientSecret?: string | null
  scope: string
  openExternal: (url: string) => Promise<void>
  fetch?: FetchFn
  timeoutMs?: number
  /** Para tests: endpoints alternativos. */
  authUrl?: string
  tokenUrl?: string
}

function page(title: string, text: string): string {
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>${title}</title><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#08070d;color:#f1eefb;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="font-weight:600">${title}</h1><p style="color:#8e88a6">${text}</p></div></body></html>`
}

/** Abre el navegador, espera el código en el loopback y lo canjea por tokens. */
export async function authorizeLoopback(opts: AuthorizeOptions): Promise<TokenSet> {
  const f = opts.fetch ?? fetch
  const { verifier, challenge } = pkcePair()
  const state = base64url(randomBytes(24))
  const server: Server = createServer()
  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', () => res())
  })
  const port = (server.address() as { port: number }).port
  const redirectUri = `http://127.0.0.1:${port}`

  const codePromise = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AppError('OAUTH_FAILED', 'timeout')), opts.timeoutMs ?? 5 * 60 * 1000)
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', redirectUri)
      if (url.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const err = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      if (url.searchParams.get('state') !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Solicitud no válida', 'Vuelve a la app e inténtalo de nuevo.'))
        return
      }
      clearTimeout(timer)
      if (err || !code) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('No se conectó la cuenta', 'Puedes cerrar esta pestaña y volver a OBS Companion.'))
        reject(new AppError('OAUTH_FAILED', err ?? 'sin código'))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Cuenta conectada', 'Ya puedes cerrar esta pestaña y volver a OBS Companion.'))
      resolve(code)
    })
  })

  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: opts.scope,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent'
  })
  try {
    await opts.openExternal(`${opts.authUrl ?? GOOGLE_AUTH_URL}?${params}`)
    const code = await codePromise
    const body = new URLSearchParams({
      code,
      client_id: opts.clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier
    })
    if (opts.clientSecret) body.set('client_secret', opts.clientSecret)
    return await tokenRequest(f, opts.tokenUrl ?? GOOGLE_TOKEN_URL, body)
  } finally {
    server.close()
  }
}

export async function refreshAccessToken(
  f: FetchFn,
  clientId: string,
  clientSecret: string | null,
  refreshToken: string,
  tokenUrl = GOOGLE_TOKEN_URL
): Promise<TokenSet> {
  const body = new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken })
  if (clientSecret) body.set('client_secret', clientSecret)
  const t = await tokenRequest(f, tokenUrl, body)
  return { ...t, refreshToken: t.refreshToken ?? refreshToken }
}

async function tokenRequest(f: FetchFn, url: string, body: URLSearchParams): Promise<TokenSet> {
  let res: Response
  try {
    res = await f(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  } catch (e) {
    throw new AppError('OAUTH_FAILED', `red: ${String(e)}`)
  }
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; error?: string; error_description?: string }
  if (!res.ok || !json.access_token) {
    const detail = `${res.status} ${json.error ?? ''} ${json.error_description ?? ''}`.trim()
    if (json.error === 'invalid_grant') throw new AppError('CLOUD_NOT_CONNECTED', detail)
    if (/client_secret/i.test(json.error_description ?? ''))
      throw new AppError('OAUTH_FAILED', detail, 'Google pide el "secreto de cliente" de tu ID de escritorio. Pégalo en Clips → Nube y vuelve a conectar.')
    throw new AppError('OAUTH_FAILED', detail)
  }
  return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 - 60_000, refreshToken: json.refresh_token ?? null }
}
