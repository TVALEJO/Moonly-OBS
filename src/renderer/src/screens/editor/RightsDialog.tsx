/**
 * Resumen antes de exportar: "Este video usa N elementos con derechos no verificados".
 * Exportar de todos modos / Exportar sin esos elementos (versión aparte; el proyecto no cambia) / Cancelar.
 */
import { useState } from 'react'
import { exportWarnNeeded, rightsSummaryText, type RightsItem } from '@shared/editor/rights'
import type { WarnMode } from '@shared/library'
import { Button, Modal } from '../../components/ui'
import { fmtTime } from './Timeline'

export type ExportChoice = 'all' | 'without' | 'cancel'

/** Proyectos que ya han visto el resumen en esta sesión (modo "Avisar una vez"). */
const warned = new Set<string>()

export function useRightsCheck(mode: WarnMode) {
  const [pending, setPending] = useState<{ items: RightsItem[]; resolve: (c: ExportChoice) => void } | null>(null)

  /** Decide qué exportar; sin elementos dudosos (o con "No avisar") devuelve 'all' sin preguntar. */
  const check = async (projectId: string): Promise<ExportChoice> => {
    const r = await window.companion.editorRightsSummary(projectId)
    const items = r.ok ? r.data : []
    if (!exportWarnNeeded(mode, items.length, warned.has(projectId))) return 'all'
    warned.add(projectId)
    return new Promise((resolve) => setPending({ items, resolve }))
  }

  const finish = (c: ExportChoice) => {
    pending?.resolve(c)
    setPending(null)
  }

  const dialog = pending ? (
    <Modal
      title={rightsSummaryText(pending.items.length)}
      icon="shield"
      onClose={() => finish('cancel')}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish('cancel')}>
            Cancelar
          </Button>
          <Button variant="secondary" onClick={() => finish('without')}>
            Exportar sin esos elementos
          </Button>
          <Button variant="primary" onClick={() => finish('all')}>
            Exportar de todos modos
          </Button>
        </>
      }
    >
      <p className="muted">Si lo publicas, la plataforma puede silenciarlo, bloquearlo o retirarlo, y el titular de los derechos podría reclamar. "Sin esos elementos" crea una versión aparte; tu proyecto no cambia.</p>
      <ul className="list rights-list">
        {pending.items.map((i) => (
          <li key={i.track + i.id}>
            <span className="lic lic-unk">Sin verificar</span>
            <span className="grow ellipsis">{i.name}</span>
            <span className="muted small">
              {i.track === 'stickers' ? 'Meme/sticker' : i.track === 'music' ? 'Música' : 'Sonido'} · {fmtTime(i.startMs)}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  ) : null

  return { check, dialog }
}
