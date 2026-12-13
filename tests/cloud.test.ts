import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppError } from '../src/shared/errors'
import { authorizeLoopback, base64url, pkcePair } from '../src/main/cloud/oauth'
import { RetryableError, googleResumableUpload, isValidRcloneRemote, nextOffsetFromRange, type CloudProvider } from '../src/main/cloud/providers'
import { UploadQueue, backoffMs } from '../src/main/cloud/queue'
import { nullLogger } from '../src/main/logger'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `oc-${p}-`))
const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.close()
})

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((r) => {
    const parts: Buffer[] = []
    req.on('data', (d) => parts.push(d))
    req.on('end', () => r(Buffer.concat(parts)))
  })
}

async function listen(handler: (req: IncomingMessage, res: any) => void): Promise<string> {
  const s = createServer(handler)
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`
}

describe('OAuth PKCE con loopback', () => {
  it('PKCE S256: challenge = base64url(sha256(verifier))', () => {
    const { verifier, challenge } = pkcePair()
    expect(verifier.length).toBeGreaterThanOrEqual(43)
    expect(challenge).toBe(base64url(createHash('sha256').update(verifier).digest()))
  })

  it('flujo completo: abre navegador, recibe código, canjea con code_verifier', async () => {
    let seenChallenge = ''
    let tokenBody: URLSearchParams | null = null
    const tokenUrl = await listen(async (req, res) => {
      tokenBody = new URLSearchParams((await body(req)).toString())
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: 'AT', expires_in: 3600, refresh_token: 'RT' }))
    })
    const t = await authorizeLoopback({
      clientId: 'cid',
      scope: 'scope-x',
      authUrl: 'https://auth.example/auth',
      tokenUrl,
      openExternal: async (url) => {
        const u = new URL(url)
        expect(u.searchParams.get('code_challenge_method')).toBe('S256')
        expect(u.searchParams.get('access_type')).toBe('offline')
        seenChallenge = u.searchParams.get('code_challenge')!
        const redirect = u.searchParams.get('redirect_uri')!
        expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
        // Una petición con state falso se rechaza y no rompe el flujo.
        expect((await fetch(`${redirect}/?code=x&state=malo`)).status).toBe(400)
        void fetch(`${redirect}/?code=CODE&state=${u.searchParams.get('state')}`)
      }
    })
    expect(t).toMatchObject({ accessToken: 'AT', refreshToken: 'RT' })
    expect(tokenBody!.get('code')).toBe('CODE')
    expect(tokenBody!.get('grant_type')).toBe('authorization_code')
    expect(tokenBody!.has('client_secret')).toBe(false)
    expect(base64url(createHash('sha256').update(tokenBody!.get('code_verifier')!).digest())).toBe(seenChallenge)
  })

  it('si el usuario cancela, falla con OAUTH_FAILED', async () => {
    await expect(
      authorizeLoopback({
        clientId: 'cid',
        scope: 's',
        authUrl: 'https://a/auth',
        tokenUrl: 'http://127.0.0.1:1',
        openExternal: async (url) => {
          const u = new URL(url)
          void fetch(`${u.searchParams.get('redirect_uri')}/?error=access_denied&state=${u.searchParams.get('state')}`)
        }
      })
    ).rejects.toMatchObject({ code: 'OAUTH_FAILED' })
  })
})

/** Servidor que imita la subida reanudable de Google. */
async function fakeGoogle(opts: { failFirstPutWith?: number; expire401?: boolean } = {}) {
  const state = { received: Buffer.alloc(0), puts: 0, inits: 0, auths: [] as string[], total: 0 }
  let first401 = !!opts.expire401
  const base = await listen(async (req, res) => {
    state.auths.push(String(req.headers.authorization))
    if (first401 && req.headers.authorization === 'Bearer t1') {
      first401 = false
      await body(req)
      return res.writeHead(401).end()
    }
    if (req.method === 'POST') {
      state.inits++
      state.total = Number(req.headers['x-upload-content-length'])
      await body(req)
      return res.writeHead(200, { Location: `${base}/session/1` }).end()
    }
    const range = String(req.headers['content-range'])
    const data = await body(req)
    state.puts++
    if (opts.failFirstPutWith && state.puts === 1) return res.writeHead(opts.failFirstPutWith).end()
    if (range.startsWith('bytes */')) {
      if (state.received.length >= state.total) return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"id":"ID"}')
      return res.writeHead(308, state.received.length ? { Range: `bytes=0-${state.received.length - 1}` } : {}).end()
    }
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)!
    if (Number(m[1]) !== state.received.length) return res.writeHead(400).end('offset')
    state.received = Buffer.concat([state.received, data])
    if (state.received.length >= Number(m[3])) return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"id":"ID","webViewLink":"https://drive/x"}')
    res.writeHead(308, { Range: `bytes=0-${state.received.length - 1}` }).end()
  })
  return { base, state }
}

describe('Subida reanudable de Google', () => {
  const file = join(tmp('up'), 'clip.mp4')
  const content = Buffer.alloc(1000, 7)
  writeFileSync(file, content)
  const ctx = (session: string | null = null) => {
    const saved: (string | null)[] = []
    const progress: number[] = []
    return { saved, progress, c: { sessionUrl: session, saveSession: (u: string | null) => saved.push(u), onProgress: (p: number) => progress.push(p), signal: new AbortController().signal } }
  }

  it('sube por trozos, guarda la sesión e informa progreso', async () => {
    const g = await fakeGoogle()
    const x = ctx()
    const r = await googleResumableUpload({ initUrl: `${g.base}/init`, metadata: {}, mime: 'video/mp4', token: async () => 't', invalidateToken: () => {}, fetch, chunkSize: 256 }, file, content.length, x.c)
    expect(r).toMatchObject({ id: 'ID' })
    expect(g.state.received.equals(content)).toBe(true)
    expect(g.state.puts).toBe(4)
    expect(x.saved[0]).toBe(`${g.base}/session/1`)
    expect(x.progress.at(-1)).toBe(1)
  })

  it('reanuda desde el byte que ya tenía el servidor', async () => {
    const g = await fakeGoogle()
    g.state.total = content.length
    g.state.received = content.subarray(0, 512)
    const x = ctx(`${g.base}/session/1`)
    await googleResumableUpload({ initUrl: `${g.base}/init`, metadata: {}, mime: 'video/mp4', token: async () => 't', invalidateToken: () => {}, fetch, chunkSize: 256 }, file, content.length, x.c)
    expect(g.state.inits).toBe(0)
    expect(g.state.received.equals(content)).toBe(true)
  })

  it('401 → refresca el token y reintenta una vez', async () => {
    const g = await fakeGoogle({ expire401: true })
    let n = 0
    const x = ctx()
    await googleResumableUpload({ initUrl: `${g.base}/init`, metadata: {}, mime: 'video/mp4', token: async () => `t${++n}`, invalidateToken: () => {}, fetch, chunkSize: 1000 }, file, content.length, x.c)
    expect(g.state.auths.slice(0, 2)).toEqual(['Bearer t1', 'Bearer t2'])
  })

  it('5xx → error reintentable', async () => {
    const g = await fakeGoogle({ failFirstPutWith: 503 })
    const x = ctx()
    await expect(googleResumableUpload({ initUrl: `${g.base}/init`, metadata: {}, mime: 'video/mp4', token: async () => 't', invalidateToken: () => {}, fetch, chunkSize: 256 }, file, content.length, x.c)).rejects.toBeInstanceOf(RetryableError)
  })

  it('utilidades', () => {
    expect(nextOffsetFromRange('bytes=0-41')).toBe(42)
    expect(nextOffsetFromRange(null)).toBe(0)
    expect(isValidRcloneRemote('onedrive:Clips OBS')).toBe(true)
    expect(isValidRcloneRemote('--config=/etc/x:y')).toBe(false)
    expect(isValidRcloneRemote('remote:../../x')).toBe(false)
    expect(backoffMs(1, 1000)).toBe(1000)
    expect(backoffMs(4, 1000)).toBe(8000)
    expect(backoffMs(30, 1000)).toBe(30 * 60 * 1000)
  })
})

describe('Cola de subidas', () => {
  function provider(behaviour: (n: number) => Promise<{ remoteUrl: string | null }>): CloudProvider & { calls: number } {
    const p = {
      id: 'gdrive' as const,
      label: 'x',
      calls: 0,
      isConnected: () => true,
      upload: async () => behaviour(++p.calls)
    }
    return p
  }
  const waitFor = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10))
  }

  it('sube, reintenta errores de red y persiste el estado', async () => {
    const dir = tmp('q')
    const clip = join(dir, 'a.mp4')
    writeFileSync(clip, 'xx')
    const p = provider(async (n) => {
      if (n === 1) throw new RetryableError('CLOUD_UPLOAD_FAILED', 'red')
      return { remoteUrl: 'https://drive/a' }
    })
    const q = new UploadQueue({ file: join(dir, 'uploads.json'), providers: () => ({ gdrive: p }), log: nullLogger, baseDelayMs: 20 })
    q.enqueue(clip, 'gdrive')
    await waitFor(() => q.list()[0]!.status === 'done')
    expect(p.calls).toBe(2)
    expect(q.list()[0]).toMatchObject({ status: 'done', remoteUrl: 'https://drive/a', attempts: 2 })
    const again = new UploadQueue({ file: join(dir, 'uploads.json'), providers: () => ({}), log: nullLogger })
    expect(again.list()[0]!.status).toBe('done')
  })

  it('errores no reintentables quedan en error; "uploading" vuelve a la cola tras reiniciar', async () => {
    const dir = tmp('q2')
    const clip = join(dir, 'b.mp4')
    writeFileSync(clip, 'xx')
    const p = provider(async () => {
      throw new AppError('CLOUD_NOT_CONNECTED')
    })
    const q = new UploadQueue({ file: join(dir, 'uploads.json'), providers: () => ({ gdrive: p }), log: nullLogger })
    q.enqueue(clip, 'gdrive')
    await waitFor(() => q.list()[0]!.status === 'error')
    expect(q.list()[0]!.error).toMatch(/nube/)
    writeFileSync(join(dir, 'uploads.json'), JSON.stringify([{ ...q.list()[0], status: 'uploading' }]))
    const reloaded = new UploadQueue({ file: join(dir, 'uploads.json'), providers: () => ({}), log: nullLogger })
    expect(reloaded.list()[0]!.status).toBe('queued')
  })
})
