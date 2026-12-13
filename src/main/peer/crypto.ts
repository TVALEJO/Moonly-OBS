import { createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/**
 * Emparejamiento entre PCs con un código corto que se muestra en la PC de juego.
 * El código nunca viaja por la red: ambas partes prueban conocerlo con HMAC
 * sobre nonces aleatorios y derivan una clave de sesión (HKDF) que firma
 * todas las peticiones posteriores. Para uso doméstico en LAN; ver docs/seguridad.
 */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ' // sin 0/O/1/I/L

export function generatePairingCode(length = 8): string {
  let s = ''
  for (let i = 0; i < length; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return s
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, '')
}

export function newNonce(): string {
  return randomBytes(16).toString('hex')
}

function hmacHex(key: Buffer | string, data: string): string {
  return createHmac('sha256', key).update(data).digest('hex')
}

export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]*$/i.test(a + b)) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

/** Prueba del servidor (PC de juego): HMAC(code, "srv"|nC|nS) */
export function serverProof(code: string, nonceC: string, nonceS: string): string {
  return hmacHex(normalizeCode(code), `srv|${nonceC}|${nonceS}`)
}

/** Prueba del cliente (Mac): HMAC(code, "cli"|nS|nC) */
export function clientProof(code: string, nonceC: string, nonceS: string): string {
  return hmacHex(normalizeCode(code), `cli|${nonceS}|${nonceC}`)
}

export function deriveSessionKey(code: string, nonceC: string, nonceS: string): string {
  const key = hkdfSync('sha256', normalizeCode(code), Buffer.from(nonceC + nonceS, 'hex'), 'obs-companion/pair/v1', 32)
  return Buffer.from(key).toString('hex')
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export const AUTH_HEADER = 'x-oc-auth'
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000

/** Cabecera de autenticación: "<ts>.<nonce>.<hmac>" con hmac sobre método, ruta, ts, nonce y hash del cuerpo. */
export function signRequest(keyHex: string, method: string, path: string, body: string, now = Date.now()): string {
  const nonce = randomBytes(12).toString('hex')
  const mac = hmacHex(Buffer.from(keyHex, 'hex'), `${method.toUpperCase()}\n${path}\n${now}\n${nonce}\n${sha256Hex(body)}`)
  return `${now}.${nonce}.${mac}`
}

export class ReplayGuard {
  private seen = new Map<string, number>()
  check(nonce: string, now: number): boolean {
    for (const [n, t] of this.seen) if (now - t > MAX_CLOCK_SKEW_MS * 2) this.seen.delete(n)
    if (this.seen.has(nonce)) return false
    this.seen.set(nonce, now)
    return true
  }
}

export function verifyRequest(
  keyHex: string,
  header: string | undefined,
  method: string,
  path: string,
  body: string,
  guard: ReplayGuard,
  now = Date.now()
): boolean {
  if (!header) return false
  const parts = header.split('.')
  if (parts.length !== 3) return false
  const [tsStr, nonce, mac] = parts as [string, string, string]
  const ts = Number(tsStr)
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_CLOCK_SKEW_MS) return false
  if (!/^[0-9a-f]{24}$/.test(nonce)) return false
  const expected = hmacHex(Buffer.from(keyHex, 'hex'), `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${sha256Hex(body)}`)
  if (!safeEqualHex(expected, mac)) return false
  return guard.check(nonce, now)
}

/** Etiqueta para paquetes UDP del test (16 bytes) derivada de la clave de sesión y un id de test. */
export function udpTag(keyHex: string, testId: string): Buffer {
  return createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`udp|${testId}`).digest().subarray(0, 16)
}
