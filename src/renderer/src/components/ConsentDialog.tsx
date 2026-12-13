/**
 * Aviso de riesgo por material con derechos sin verificar. La app NO bloquea nada:
 * explica el riesgo y guarda la aceptación (fecha y versión del texto).
 */
import { useCallback, useRef, useState } from 'react'
import { CONSENT_TEXT, CONSENT_TITLE, needsConsent, type LibrarySettings } from '@shared/library'
import { Button, Modal } from './ui'

/** `ask()` resuelve true si se puede seguir (ya aceptado o lo acepta ahora) y false si cancela. */
export function useConsent(settings: LibrarySettings) {
  const [open, setOpen] = useState(false)
  const [dontAsk, setDontAsk] = useState(false)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback((): Promise<boolean> => {
    if (!needsConsent(settings)) return Promise.resolve(true)
    setDontAsk(false)
    setOpen(true)
    return new Promise((res) => (resolver.current = res))
  }, [settings])

  const finish = (ok: boolean) => {
    setOpen(false)
    if (ok) void window.companion.libraryAcceptConsent(dontAsk)
    resolver.current?.(ok)
    resolver.current = null
  }

  const dialog = open ? (
    <Modal
      title={CONSENT_TITLE}
      icon="shield"
      onClose={() => finish(false)}
      footer={
        <>
          <label className="row grow small consent-check">
            <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} /> No volver a preguntar (se cambia en Ajustes)
          </label>
          <Button variant="secondary" onClick={() => finish(false)}>
            Cancelar
          </Button>
          <Button onClick={() => finish(true)}>Entiendo y acepto el riesgo</Button>
        </>
      }
    >
      <div className="consent-text">
        {CONSENT_TEXT.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
      </div>
    </Modal>
  ) : null

  return { ask, dialog }
}
