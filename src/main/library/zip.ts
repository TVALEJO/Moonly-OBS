/**
 * ZIP mínimo y seguro (sin dependencias): sólo lo que hace falta para los packs de la biblioteca
 * y las actualizaciones. Formato según la especificación APPNOTE de PKWARE (registro EOCD,
 * directorio central y cabeceras locales; métodos 0 "store" y 8 "deflate").
 *
 * Seguridad al leer: rechaza rutas absolutas, con "..", con unidad de Windows o barras invertidas
 * raras, enlaces simbólicos, cifrado, ZIP64, demasiadas entradas y "bombas" (tamaño o proporción).
 */
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

export interface ZipEntry {
  name: string
  data: Buffer
  /** Permisos Unix (si el ZIP los trae), p. ej. 0o755 para ejecutables. */
  mode?: number
  /** Destino de un enlace simbólico (sólo con `allowSymlinks`; se valida al extraer). */
  link?: string
  /** Directorio (sólo con `includeDirs`; sirve para conservar carpetas vacías). */
  dir?: boolean
}

export class ZipError extends Error {}

export interface ZipLimits {
  maxEntries: number
  maxTotalBytes: number
  maxEntryBytes: number
  /** Proporción máxima descomprimido/comprimido por entrada (sólo para entradas de más de 8 MB). */
  maxRatio: number
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxEntries: 5000, maxTotalBytes: 2 * 1024 ** 3, maxEntryBytes: 600 * 1024 ** 2, maxRatio: 200 }

/** Nombre de entrada seguro (relativo, sin "..") o null. */
export function safeEntryName(raw: string): string | null {
  if (!raw || raw.length > 400 || raw.includes('\0')) return null
  const n = raw.replace(/\\/g, '/')
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.startsWith('//')) return null
  const parts = n.split('/').filter((p) => p !== '' && p !== '.')
  if (!parts.length || parts.some((p) => p === '..')) return null
  return parts.join('/')
}

/** Lee todas las entradas (los directorios se omiten). Lanza ZipError si algo no es seguro. */
export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS, o: { allowSymlinks?: boolean; includeDirs?: boolean } = {}): ZipEntry[] {
  const min = Math.max(0, buf.length - 0xffff - 22)
  let eocd = -1
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new ZipError('no es un ZIP')
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOff = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOff === 0xffffffff) throw new ZipError('ZIP64 no admitido')
  if (count > limits.maxEntries) throw new ZipError('demasiadas entradas')
  if (cdOff + cdSize > buf.length) throw new ZipError('directorio central corrupto')
  const out: ZipEntry[] = []
  let total = 0
  let p = cdOff
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('entrada corrupta')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nLen = buf.readUInt16LE(p + 28)
    const eLen = buf.readUInt16LE(p + 30)
    const cLen = buf.readUInt16LE(p + 32)
    const ext = buf.readUInt32LE(p + 38)
    const local = buf.readUInt32LE(p + 42)
    const rawName = buf.subarray(p + 46, p + 46 + nLen).toString(flags & 0x800 ? 'utf8' : 'latin1')
    p += 46 + nLen + eLen + cLen
    if (rawName.endsWith('/')) {
      if (!o.includeDirs) continue
      const dn = safeEntryName(rawName)
      if (!dn) throw new ZipError(`ruta peligrosa: ${rawName}`)
      out.push({ name: dn, data: Buffer.alloc(0), dir: true })
      continue
    }
    if (flags & 1) throw new ZipError('ZIP cifrado')
    const isLink = ((ext >>> 16) & 0o170000) === 0o120000
    if (isLink && !o.allowSymlinks) throw new ZipError(`enlace simbólico: ${rawName}`)
    const name = safeEntryName(rawName)
    if (!name) throw new ZipError(`ruta peligrosa: ${rawName}`)
    if (method !== 0 && method !== 8) throw new ZipError('método de compresión no admitido')
    if (usize > limits.maxEntryBytes || (usize > 8 * 1024 * 1024 && usize / Math.max(1, csize) > limits.maxRatio)) throw new ZipError(`entrada demasiado grande: ${name}`)
    total += usize
    if (total > limits.maxTotalBytes) throw new ZipError('el ZIP descomprimido es demasiado grande')
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new ZipError('cabecera local corrupta')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const comp = buf.subarray(start, start + csize)
    if (comp.length !== csize) throw new ZipError('entrada truncada')
    const data = method === 0 ? Buffer.from(comp) : inflateRawSync(comp, { maxOutputLength: limits.maxEntryBytes })
    if (data.length !== usize || crc32(data) !== crc) throw new ZipError(`CRC incorrecto: ${name}`)
    const unixMode = (ext >>> 16) & 0o777
    if (isLink) out.push({ name, data: Buffer.alloc(0), link: data.toString('utf8') })
    else out.push(unixMode ? { name, data, mode: unixMode } : { name, data })
  }
  return out
}

/** Escribe un ZIP con deflate (o store si no compensa). */
export function writeZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let off = 0
  for (const e of entries) {
    const name = safeEntryName(e.name)
    if (!name) throw new ZipError(`nombre no válido: ${e.name}`)
    const nb = Buffer.from(name, 'utf8')
    const def = deflateRawSync(e.data)
    const store = def.length >= e.data.length
    const body = store ? e.data : def
    const crc = crc32(e.data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x800, 6)
    lh.writeUInt16LE(store ? 0 : 8, 8)
    lh.writeUInt16LE(0, 10)
    lh.writeUInt16LE(0x21, 12) // 1980-01-01
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(body.length, 18)
    lh.writeUInt32LE(e.data.length, 22)
    lh.writeUInt16LE(nb.length, 26)
    lh.writeUInt16LE(0, 28)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x800, 8)
    ch.writeUInt16LE(store ? 0 : 8, 10)
    ch.writeUInt16LE(0, 12)
    ch.writeUInt16LE(0x21, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(body.length, 20)
    ch.writeUInt32LE(e.data.length, 24)
    ch.writeUInt16LE(nb.length, 28)
    ch.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    ch.writeUInt32LE(off, 42)
    parts.push(lh, nb, body)
    central.push(ch, nb)
    off += 30 + nb.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, end])
}
