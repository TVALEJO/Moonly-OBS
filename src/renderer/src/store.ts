import { useEffect, useState, useCallback } from 'react'
import type { AppState, IpcRes } from '@shared/state'
import type { SerializedError } from '@shared/errors'

export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null)
  useEffect(() => {
    let alive = true
    void window.companion.getState().then((s) => alive && setState(s))
    const off = window.companion.onState((s) => setState(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  return state
}

/** Ejecuta una acción IPC y expone carga/error locales para la UI. */
export function useAction<A extends unknown[], T>(fn: (...a: A) => Promise<IpcRes<T>>) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<SerializedError | null>(null)
  const [data, setData] = useState<T | undefined>(undefined)
  const [ran, setRan] = useState(false)
  const run = useCallback(
    async (...a: A): Promise<T | undefined> => {
      setPending(true)
      setError(null)
      try {
        const r = await fn(...a)
        setRan(true)
        if (!r.ok) {
          setError(r.error)
          return undefined
        }
        setData(r.data)
        return r.data
      } finally {
        setPending(false)
      }
    },
    [fn]
  )
  return { run, pending, error, data, ran, clearError: () => setError(null) }
}
