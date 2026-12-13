/** Deshacer/rehacer inmutable y funciones de imán (snapping). Puras: se prueban con Vitest. */
import type { Rect } from './model'

export interface History<T> {
  past: T[]
  present: T
  future: T[]
  /** Para agrupar los pasos de un mismo arrastre en un solo "deshacer". */
  lastKey: string | null
  lastAt: number
}

export const HISTORY_LIMIT = 200
export const COALESCE_MS = 800

export function initHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], lastKey: null, lastAt: 0 }
}

/**
 * Registra un cambio. Si `key` coincide con el anterior y han pasado menos de COALESCE_MS,
 * sustituye el presente sin crear otro paso (p. ej. mientras arrastras una capa).
 */
export function pushHistory<T>(h: History<T>, next: T, key: string | null = null, now = Date.now()): History<T> {
  if (next === h.present) return h
  if (key && key === h.lastKey && now - h.lastAt < COALESCE_MS) return { ...h, present: next, future: [], lastAt: now }
  const past = [...h.past, h.present]
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
  return { past, present: next, future: [], lastKey: key, lastAt: now }
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h
  const prev = h.past[h.past.length - 1]!
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], lastKey: null, lastAt: 0 }
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h
  const [next, ...rest] = h.future
  return { past: [...h.past, h.present], present: next!, future: rest, lastKey: null, lastAt: 0 }
}

// ------------------------------------------------------------------ imán

export interface SnapResult {
  value: number
  /** El objetivo al que se ha pegado, o null. */
  target: number | null
}

/** Pega `value` al objetivo más cercano si está a menos de `threshold`. */
export function snap(value: number, targets: number[], threshold: number): SnapResult {
  let best: number | null = null
  let dist = threshold
  for (const t of targets) {
    const d = Math.abs(t - value)
    if (d <= dist) {
      dist = d
      best = t
    }
  }
  return { value: best ?? value, target: best }
}

/**
 * Pega un intervalo [start, start+len) por cualquiera de sus dos bordes.
 * Devuelve el nuevo inicio y el borde que se ha pegado.
 */
export function snapSpan(start: number, len: number, targets: number[], threshold: number): SnapResult {
  const a = snap(start, targets, threshold)
  const b = snap(start + len, targets, threshold)
  const da = a.target === null ? Infinity : Math.abs(a.target - start)
  const db = b.target === null ? Infinity : Math.abs(b.target - (start + len))
  if (da === Infinity && db === Infinity) return { value: start, target: null }
  return da <= db ? { value: a.value, target: a.target } : { value: b.value - len, target: b.target }
}

/** Guías del lienzo: bordes y centro, más los bordes/centros de otras capas. */
export function rectGuides(others: Rect[]): { x: number[]; y: number[] } {
  const x = [0, 0.5, 1]
  const y = [0, 0.5, 1]
  for (const r of others) {
    x.push(r.x, r.x + r.w / 2, r.x + r.w)
    y.push(r.y, r.y + r.h / 2, r.y + r.h)
  }
  return { x, y }
}

/** Mueve un rectángulo pegando su borde izquierdo, centro o derecho (y lo mismo en vertical). */
export function snapRectMove(r: Rect, guides: { x: number[]; y: number[] }, threshold: number): { rect: Rect; gx: number | null; gy: number | null } {
  const axis = (pos: number, size: number, gs: number[]) => {
    let best: { pos: number; g: number } | null = null
    let dist = threshold
    for (const off of [0, size / 2, size]) {
      for (const g of gs) {
        const d = Math.abs(pos + off - g)
        if (d <= dist) {
          dist = d
          best = { pos: g - off, g }
        }
      }
    }
    return best
  }
  const bx = axis(r.x, r.w, guides.x)
  const by = axis(r.y, r.h, guides.y)
  return { rect: { ...r, x: bx ? bx.pos : r.x, y: by ? by.pos : r.y }, gx: bx?.g ?? null, gy: by?.g ?? null }
}

/**
 * Redimensiona desde la esquina inferior derecha. Con `aspect` mantiene la relación (ancho/alto en
 * unidades normalizadas). Pega el borde derecho/inferior a las guías.
 */
export function resizeRect(r: Rect, dw: number, dh: number, opts: { aspect?: number | null; guides?: { x: number[]; y: number[] }; threshold?: number; min?: number; maxW?: number; maxH?: number } = {}): Rect {
  const min = opts.min ?? 0.03
  let w = Math.max(min, r.w + dw)
  let h = Math.max(min, r.h + dh)
  if (opts.guides && opts.threshold) {
    w = snap(r.x + w, opts.guides.x, opts.threshold).value - r.x
    h = snap(r.y + h, opts.guides.y, opts.threshold).value - r.y
  }
  if (opts.aspect) {
    if (Math.abs(dw) >= Math.abs(dh)) h = w / opts.aspect
    else w = h * opts.aspect
  }
  if (opts.maxW !== undefined && w > opts.maxW) {
    w = opts.maxW
    if (opts.aspect) h = w / opts.aspect
  }
  if (opts.maxH !== undefined && h > opts.maxH) {
    h = opts.maxH
    if (opts.aspect) w = h * opts.aspect
  }
  return { ...r, w: Math.max(min, w), h: Math.max(min, h) }
}
