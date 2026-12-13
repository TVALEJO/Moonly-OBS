/**
 * A partir de las caras que detecta OpenCV en varios fotogramas:
 *  - si hay una cara pequeña y estable → es una webcam superpuesta: se propone la zona "Cámara";
 *  - si la cara es grande → la cámara ocupa el vídeo: se propone un encuadre vertical centrado en ella.
 */
import { clamp, type Rect } from './model'

export interface FaceFrame {
  t: number
  /** [x, y, w, h] normalizados. */
  faces: [number, number, number, number][]
}

export interface FaceSuggestion {
  kind: 'overlay' | 'fullcam' | 'none'
  /** Zona de cámara propuesta (sólo 'overlay'). */
  camera: Rect | null
  /** Centro de la cara (normalizado). */
  focus: { x: number; y: number } | null
  /** Fracción de fotogramas en los que aparece esa cara. */
  support: number
  face: Rect | null
}

const median = (a: number[]) => {
  const s = [...a].sort((p, q) => p - q)
  return s[Math.floor(s.length / 2)]!
}

/** Tamaño de cara (fracción del área del vídeo) por debajo del cual se asume webcam superpuesta. */
export const OVERLAY_MAX_AREA = 0.05

export function suggestFromFaces(frames: FaceFrame[], srcW: number, srcH: number): FaceSuggestion {
  const none: FaceSuggestion = { kind: 'none', camera: null, focus: null, support: 0, face: null }
  if (!frames.length) return none
  // Agrupa por posición del centro (las caras de una webcam fija apenas se mueven).
  const clusters: { cx: number; cy: number; items: { frame: number; f: [number, number, number, number] }[] }[] = []
  frames.forEach((fr, i) => {
    for (const f of fr.faces) {
      const cx = f[0] + f[2] / 2
      const cy = f[1] + f[3] / 2
      const c = clusters.find((k) => Math.hypot(k.cx - cx, k.cy - cy) < 0.08)
      if (c) {
        c.items.push({ frame: i, f })
        c.cx += (cx - c.cx) / c.items.length
        c.cy += (cy - c.cy) / c.items.length
      } else clusters.push({ cx, cy, items: [{ frame: i, f }] })
    }
  })
  const support = (c: (typeof clusters)[number]) => new Set(c.items.map((x) => x.frame)).size / frames.length
  const best = clusters.sort((a, b) => support(b) - support(a))[0]
  if (!best || support(best) < 0.3) return { ...none, support: best ? support(best) : 0 }
  const face: Rect = { x: median(best.items.map((i) => i.f[0])), y: median(best.items.map((i) => i.f[1])), w: median(best.items.map((i) => i.f[2])), h: median(best.items.map((i) => i.f[3])) }
  const focus = { x: face.x + face.w / 2, y: face.y + face.h / 2 }
  if (face.w * face.h >= OVERLAY_MAX_AREA) return { kind: 'fullcam', camera: null, focus, support: support(best), face }
  // Webcam típica: la cara ocupa ~1/3 del ancho de la ventana de cámara, 4:3, con la cara arriba del centro.
  const faceWpx = face.w * srcW
  const camWpx = Math.min(srcW, faceWpx * 3)
  const camHpx = Math.min(srcH, (camWpx * 3) / 4)
  const w = camWpx / srcW
  const h = camHpx / srcH
  const x = clamp(focus.x - w / 2, 0, 1 - w)
  const y = clamp(focus.y - h * 0.42, 0, 1 - h)
  return { kind: 'overlay', camera: { x, y, w, h }, focus, support: support(best), face }
}

/** Zona de juego vertical (9:16 en píxeles, alto completo) centrada en `focusX`. */
export function verticalRegion(focusX: number, srcW: number, srcH: number): Rect {
  const w = Math.min(1, (srcH * 9) / 16 / srcW)
  return { x: clamp(focusX - w / 2, 0, 1 - w), y: 0, w, h: 1 }
}
