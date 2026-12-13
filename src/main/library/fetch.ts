/**
 * Descarga segura de un enlace que pega el usuario (anti-SSRF):
 *  - sólo http/https, sin usuario:contraseña en la URL;
 *  - se resuelve el DNS y TODAS las direcciones deben ser públicas (nada de localhost, redes
 *    privadas, enlace local, CGNAT, multidifusión, documentación…);
 *  - la conexión se fija a la dirección ya comprobada (evita el "DNS rebinding");
 *  - redirecciones manuales (máx. 3), comprobando cada destino;
 *  - tamaño máximo y tiempo máximo.
 * Sólo usa módulos de Node (http, https, dns, net.BlockList).
 */
import { createWriteStream } from 'node:fs'
import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const blocked = new BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const) blocked.addSubnet(a, p, 'ipv4')
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]
] as const) blocked.addSubnet(a, p, 'ipv6')

/** true si la dirección IP es pública (se puede conectar). */
export function isPublicAddress(ip: string): boolean {
  const fam = isIP(ip)
  if (!fam) return false
  // IPv4 mapeada en IPv6 (::ffff:127.0.0.1): se comprueba la IPv4.
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (m) return isPublicAddress(m[1]!)
  return !blocked.check(ip, fam === 4 ? 'ipv4' : 'ipv6')
}

export class FetchBlocked extends Error {}

export interface SafeFetchOptions {
  maxBytes: number
  timeoutMs?: number
  /** Sólo para tests: permite direcciones privadas (p. ej. un servidor en 127.0.0.1). */
  allowPrivate?: boolean
  resolve?: (host: string) => Promise<{ address: string; family: number }[]>
  headers?: Record<string, string>
}

export function checkUrl(raw: string): URL {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new FetchBlocked('el enlace no es válido')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchBlocked('sólo se admiten enlaces http o https')
  if (u.username || u.password) throw new FetchBlocked('el enlace no puede llevar usuario ni contraseña')
  if (!u.hostname) throw new FetchBlocked('falta el servidor')
  return u
}

async function pickAddress(u: URL, o: SafeFetchOptions): Promise<{ address: string; family: number }> {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const list = isIP(host) ? [{ address: host, family: isIP(host) }] : await (o.resolve ?? ((h) => dnsLookup(h, { all: true, verbatim: true })))(host)
  if (!list.length) throw new FetchBlocked('no se encontró el servidor')
  if (!o.allowPrivate && !list.every((a) => isPublicAddress(a.address))) throw new FetchBlocked('el enlace apunta a una red privada o a este equipo')
  return list[0]!
}

/** Descarga a `dest`. Devuelve el tipo declarado y la URL final. */
export async function safeDownload(raw: string, dest: string, o: SafeFetchOptions): Promise<{ contentType: string; finalUrl: string; bytes: number }> {
  let url = checkUrl(raw)
  for (let hop = 0; hop < 4; hop++) {
    const addr = await pickAddress(url, o)
    const lib = url.protocol === 'https:' ? https : http
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = lib.request(
        url,
        {
          method: 'GET',
          headers: { 'User-Agent': 'OBSCompanion/1.0', Accept: '*/*', ...o.headers },
          timeout: o.timeoutMs ?? 30_000,
          // Conexión fija a la dirección comprobada (sin segunda resolución DNS).
          lookup: (_h: string, opts: any, cb: any) => (opts?.all ? cb(null, [addr]) : cb(null, addr.address, addr.family))
        },
        resolve
      )
      req.on('timeout', () => req.destroy(new Error('tiempo de espera agotado')))
      req.on('error', reject)
      req.end()
    })
    const st = res.statusCode ?? 0
    if (st >= 300 && st < 400 && res.headers.location) {
      res.resume()
      if (hop === 3) throw new FetchBlocked('demasiadas redirecciones')
      url = checkUrl(new URL(res.headers.location, url).toString())
      continue
    }
    if (st !== 200) {
      res.resume()
      throw new Error(`HTTP ${st}`)
    }
    const len = Number(res.headers['content-length'] ?? 0)
    if (len > o.maxBytes) {
      res.destroy()
      throw new FetchBlocked('el archivo es demasiado grande')
    }
    const bytes = await new Promise<number>((resolve, reject) => {
      let n = 0
      const out = createWriteStream(dest)
      res.on('data', (c: Buffer) => {
        n += c.length
        if (n > o.maxBytes) {
          res.destroy()
          out.destroy()
          reject(new FetchBlocked('el archivo es demasiado grande'))
        }
      })
      res.on('error', reject)
      out.on('error', reject)
      out.on('finish', () => resolve(n))
      res.pipe(out)
    })
    return { contentType: String(res.headers['content-type'] ?? ''), finalUrl: url.toString(), bytes }
  }
  throw new FetchBlocked('demasiadas redirecciones')
}

/** GET de JSON (APIs de Freesound/GIPHY) con las mismas protecciones. */
export async function safeJson(raw: string, o: Omit<SafeFetchOptions, 'maxBytes'> & { maxBytes?: number }, tmp: string): Promise<unknown> {
  await safeDownload(raw, tmp, { maxBytes: o.maxBytes ?? 4 * 1024 * 1024, ...o })
  const { readFileSync, rmSync } = await import('node:fs')
  try {
    return JSON.parse(readFileSync(tmp, 'utf8'))
  } finally {
    rmSync(tmp, { force: true })
  }
}
