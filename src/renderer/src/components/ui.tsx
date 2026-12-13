import type { ReactNode } from 'react'
import type { SerializedError } from '@shared/errors'

export function Button(props: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'md' | 'lg' | 'xl'
  pending?: boolean
  disabled?: boolean
  type?: 'button' | 'submit'
}) {
  const { variant = 'primary', size = 'md', pending, disabled, type = 'button' } = props
  return (
    <button
      type={type}
      className={`btn btn-${variant} btn-${size}`}
      onClick={props.onClick}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {pending && <span className="spinner" aria-hidden />}
      <span>{props.children}</span>
    </button>
  )
}

export function Card(props: { title: string; step?: number; done?: boolean; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`card ${props.done ? 'card-done' : ''}`} aria-label={props.title}>
      <header className="card-head">
        {props.step !== undefined && <span className={`step ${props.done ? 'step-done' : ''}`}>{props.done ? '✓' : props.step}</span>}
        <h2>{props.title}</h2>
        <div className="card-aside">{props.aside}</div>
      </header>
      <div className="card-body">{props.children}</div>
    </section>
  )
}

export type Tone = 'ok' | 'warn' | 'bad' | 'idle'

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
      <span>{props.error.message}</span>
      {props.onClose && (
        <button className="note-x" onClick={props.onClose} aria-label="Cerrar">
          ×
        </button>
      )}
    </div>
  )
}

export function Stat(props: { label: string; value: ReactNode; tone?: Tone }) {
  return (
    <div className={`stat ${props.tone ? `stat-${props.tone}` : ''}`}>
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
