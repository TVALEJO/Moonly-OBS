import { useEffect, useRef } from 'react'
import { PLATO } from './plato'
import { startWall, type Wall } from './wall'

/**
 * Fondo de la app. No debe quitar GPU a OBS ni al juego:
 * va a 24 fps, se congela sin foco y con `still` (PC de juego) es un solo fotograma.
 */
export function Backdrop({ live, still }: { live: boolean; still: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const wall = useRef<Wall | null>(null)
  const mood = useRef(live ? 1 : 0)

  useEffect(() => {
    mood.current = live ? 1 : 0
    wall.current?.kick()
  }, [live])

  useEffect(() => {
    const w = startWall(canvas.current!, PLATO, {
      fps: 24,
      scale: 0.7,
      colors: { tint: '#4a2fb8' },
      time: still ? 50 : null,
      mood: () => mood.current,
      scroller: () => document.querySelector('.content')
    })
    wall.current = w
    const sync = () => w.pause(!document.hasFocus())
    // Un respiro antes de la primera pausa: que siempre llegue a pintarse algo.
    const first = setTimeout(sync, 1500)
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    return () => {
      clearTimeout(first)
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
      w.stop()
      wall.current = null
    }
  }, [still])

  return <canvas ref={canvas} className="backdrop" aria-hidden />
}
