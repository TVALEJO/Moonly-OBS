import type { ReactNode } from 'react'
import type { SerializedError } from '@shared/errors'
import { Glyph, Tile, type GlyphName } from './icons'

export function Button(props: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  icon?: GlyphName
  pending?: boolean
  disabled?: boolean
  block?: boolean
  type?: 'button' | 'submit'
}) {
  const { variant = 'primary', size = 'md', pending, disabled, type = 'button' } = props
  return (
    <button
      type={type}
      className={`btn btn-${variant} btn-${size} ${props.block ? 'btn-block' : ''}`}
      onClick={props.onClick}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {pending ? <span className="spinner" aria-hidden /> : props.icon ? <Glyph name={props.icon} size={16} /> : null}
      <span>{props.children}</span>
    </button>
  )
}

export function Card(props: {
  title: string
  icon: GlyphName
  step?: number
  inactive?: boolean
  children: ReactNode
  aside?: ReactNode
  wide?: boolean
}) {
  return (
    <section className={`card ${props.wide ? 'card-wide' : ''}`} aria-label={props.title}>
      <header className="card-head">
        <Tile name={props.icon} size={40} inactive={props.inactive} />
        <div className="card-title">
          {props.step !== undefined && <span className="card-step">Paso {props.step}</span>}
          <h2>{props.title}</h2>
        </div>
        <div className="card-aside">{props.aside}</div>
      </header>
      <div className="card-body">{props.children}</div>
    </section>
  )
}

export type Tone = 'ok' | 'warn' | 'bad' | 'idle' | 'info'

export function Pill(props: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`pill pill-${props.tone}`}>
      <span className="dot" aria-hidden />
      {props.children}
    </span>
  )
}

export function ErrorNote(props: { error: SerializedError | null; onClose?: () => void }) {
  if (!props.error) return null
  return (
    <div className="note note-error" role="alert">
      <Glyph name="alert" size={18} />
      <span>{props.error.message}</span>
      {props.onClose && (
        <button className="icon-btn" onClick={props.onClose} aria-label="Cerrar aviso">
          <Glyph name="close" size={16} />
        </button>
      )}
    </div>
  )
}

export function Stat(props: { label: string; value: ReactNode; tone?: Tone; text?: boolean }) {
  return (
    <div className={`stat ${props.tone ? `stat-${props.tone}` : ''} ${props.text ? 'stat-text' : ''}`}>
      <div className="stat-value">{props.value}</div>
      <div className="stat-label">{props.label}</div>
    </div>
  )
}

export function Segmented<T extends string>(props: {
  value: T
  options: { value: T; label: string; hint?: string }[]
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={props.value === o.value}
          className={props.value === o.value ? 'seg seg-on' : 'seg'}
          onClick={() => props.onChange(o.value)}
          title={o.hint}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={props.checked} aria-label={props.label} className="switch" onClick={() => props.onChange(!props.checked)}>
      <span className="switch-thumb" />
    </button>
  )
}
