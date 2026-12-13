import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ClipInfo } from '@shared/features'

export const CLIPS_FOLDER = 'Clips OBS'
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.flv', '.ts', '.m3u8'])

export function clipsDir(desktop: string): string {
  return join(desktop, CLIPS_FOLDER)
}

/** Nombre libre dentro de la carpeta: "Clip 2026-12-12 21-03-05.mp4", "… (2).mp4"… */
export function uniqueTarget(dir: string, name: string): string {
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  let candidate = join(dir, name)
  for (let n = 2; existsSync(candidate); n++) candidate = join(dir, `${stem} (${n})${ext}`)
  return candidate
}

/** Mueve el clip a la carpeta de clips; si están en discos distintos, copia y borra. */
export function moveIntoClips(src: string, dir: string): string {
  mkdirSync(dir, { recursive: true })
  const target = uniqueTarget(dir, basename(src))
  try {
    renameSync(src, target)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    copyFileSync(src, target)
    unlinkSync(src)
  }
  return target
}

export function listClips(dir: string, limit = 60): ClipInfo[] {
  if (!existsSync(dir)) return []
  const out: ClipInfo[] = []
  for (const name of readdirSync(dir)) {
    if (!VIDEO_EXT.has(extname(name).toLowerCase())) continue
    try {
      const st = statSync(join(dir, name))
      if (st.isFile()) out.push({ file: join(dir, name), name, size: st.size, createdAt: st.mtimeMs })
    } catch {
      /* archivo borrado mientras listábamos */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
}

/** Comprueba que una ruta pedida por la UI está dentro de la carpeta de clips (evita rutas arbitrarias). */
export function isInside(dir: string, file: string): boolean {
  const rel = file.startsWith(dir) ? file.slice(dir.length) : null
  return !!rel && /^[\\/]/.test(rel) && !rel.includes('..')
}
