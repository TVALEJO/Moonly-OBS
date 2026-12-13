import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sanitizeSettings } from '../src/main/settings'

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css|html)$/.test(p) ? [p] : []
  })
}

// Pictogramas emoji y símbolos que se renderizan como emoji (✓ ✗ ★ etc.).
const EMOJI = /[\p{Extended_Pictographic}✓✔✖✗★☆]/u

describe('reglas de interfaz', () => {
  it('cero emojis en la interfaz y textos de usuario', () => {
    const offenders = [...files('src/renderer'), ...files('src/shared'), ...files('src/main')].filter((f) => EMOJI.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
  it('el tema se guarda y se valida', () => {
    expect(sanitizeSettings({}).theme).toBe('dark')
    expect(sanitizeSettings({ theme: 'light' }).theme).toBe('light')
    expect(sanitizeSettings({ theme: 'neon' }).theme).toBe('dark')
  })
})
