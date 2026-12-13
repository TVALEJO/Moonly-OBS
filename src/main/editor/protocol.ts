/**
 * oc-media:// — protocolo de sólo lectura para el editor. Sirve únicamente lo que
 * EditorService.mediaFile autoriza (proxy de un proyecto, sus audios y la fuente de textos),
 * con soporte de Range para que el vídeo se pueda buscar (scrubbing).
 */
import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import type { EditorService } from './service'

export const MEDIA_SCHEME = 'oc-media'

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
}

/** "bytes=100-" / "bytes=100-200" → [inicio, fin] inclusivo, o null si no es válido. */
export function parseRange(header: string | null, size: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return null
  let start: number
  let end: number
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  }
  return start <= end && start < size ? [start, end] : null
}

export function registerMediaProtocol(editor: EditorService): void {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url)
    const [id = '', name] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const file = editor.mediaFile(url.hostname, id, name)
    if (!file || req.method !== 'GET') return new Response(null, { status: 404 })
    const size = statSync(file).size
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
    const range = parseRange(req.headers.get('range'), size)
    // Las fuentes (FontFace) se piden en modo CORS. Sólo nuestra ventana carga páginas en esta sesión
    // y el protocolo sólo sirve archivos que autoriza mediaFile(), así que basta con permitir la lectura.
    const headers: Record<string, string> = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }
    if (req.headers.get('range') && !range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    const [start, end] = range ?? [0, size - 1]
    headers['Content-Length'] = String(end - start + 1)
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
    return new Response(body, { status: range ? 206 : 200, headers })
  })
}
