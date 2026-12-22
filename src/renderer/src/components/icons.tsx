import type { ReactNode } from 'react'
import logoUrl from '../assets/logo.png'

/**
 * Iconos propios de OBS Companion: glifos de línea en cuadrícula de 24 px,
 * trazo 1,8 px, puntas y uniones redondeadas, sin relleno. Sin librerías de terceros.
 */
export type GlyphName =
  | 'game'
  | 'broadcast'
  | 'studio'
  | 'link'
  | 'signal'
  | 'gauge'
  | 'logs'
  | 'settings'
  | 'swap'
  | 'check'
  | 'close'
  | 'alert'
  | 'info'
  | 'sun'
  | 'moon'
  | 'wand'
  | 'clip'
  | 'scenes'
  | 'puzzle'
  | 'download'
  | 'arrow'
  | 'home'
  | 'mic'
  | 'cloud'
  | 'folder'
  | 'play'
  | 'stop'
  | 'record'
  | 'upload'
  | 'refresh'
  | 'key'
  | 'history'
  | 'trash'
  | 'external'
  | 'keyboard'
  | 'shield'
  | 'scissors'
  | 'undo'
  | 'redo'
  | 'text'
  | 'music'
  | 'search'
  | 'star'
  | 'image'
  | 'library'
  | 'magnet'
  | 'film'
  | 'pause'
  | 'plus'

const PATHS: Record<GlyphName, ReactNode> = {
  game: (
    <>
      <path d="M7 8.5h10a4.5 4.5 0 0 1 4.4 5.5l-.7 3a2.6 2.6 0 0 1-4.5 1.1L14.6 16H9.4l-1.6 2.1a2.6 2.6 0 0 1-4.5-1.1l-.7-3A4.5 4.5 0 0 1 7 8.5Z" />
      <path d="M7.5 11.2v3.2M5.9 12.8h3.2M16 12h.01M18 14h.01" />
    </>
  ),
  broadcast: (
    <>
      <circle cx="12" cy="10" r="1.6" />
      <path d="M8.6 6.6a4.8 4.8 0 0 0 0 6.8M15.4 6.6a4.8 4.8 0 0 1 0 6.8M5.8 3.8a8.8 8.8 0 0 0 0 12.4M18.2 3.8a8.8 8.8 0 0 1 0 12.4M12 11.6V21M9 21h6" />
    </>
  ),
  studio: (
    <>
      <rect x="2.8" y="6" width="13" height="12" rx="2.6" />
      <path d="m15.8 10.4 4.1-2.5a.8.8 0 0 1 1.2.7v6.8a.8.8 0 0 1-1.2.7l-4.1-2.5" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  signal: <path d="M2.5 12h3.2l2.7-6.5 4.2 13 2.8-6.5h6.1" />,
  gauge: (
    <>
      <path d="M3.5 17.5a8.5 8.5 0 1 1 17 0" />
      <path d="m12 17.5 4.2-5.2M12 17.5h.01M6.6 12.2l1 .6M12 9v1.2M17.4 12.2l-1 .6" />
    </>
  ),
  logs: (
    <>
      <path d="M7 3h7.2L19 7.8V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  swap: <path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  alert: (
    <>
      <path d="M10.3 4.3 2.9 17.2A2 2 0 0 0 4.6 20h14.8a2 2 0 0 0 1.7-2.8L13.7 4.3a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4M12 16.8h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.8h.01" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M12 2.8v1.8M12 19.4v1.8M2.8 12h1.8M19.4 12h1.8M5.5 5.5l1.3 1.3M17.2 17.2l1.3 1.3M5.5 18.5l1.3-1.3M17.2 6.8l1.3-1.3" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />,
  wand: <path d="M4 20 15.5 8.5M13.5 6.5l2-2 4 4-2 2M8 3v3M6.5 4.5h3M19 14v3M17.5 15.5h3" />,
  clip: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.6" />
      <path d="m10 9.5 4.5 2.5-4.5 2.5v-5Z" />
    </>
  ),
  scenes: (
    <>
      <rect x="3" y="3.5" width="12" height="9" rx="2" />
      <path d="M9 16.5v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1" />
    </>
  ),
  puzzle: (
    <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5a1.5 1.5 0 0 1 1.5 1.5V11h1.5a2 2 0 0 1 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" />
  ),
  download: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  arrow: <path d="M5 12h14M13.5 6.5 19 12l-5.5 5.5" />,
  home: (
    <>
      <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19v-8.5Z" />
      <path d="M9.5 20.5v-5.5h5v5.5" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
    </>
  ),
  cloud: <path d="M7 18.5h10.5a4 4 0 0 0 .6-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18.5Z" />,
  folder: <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" />,
  play: <path d="M7.5 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L8.7 4.5a.8.8 0 0 0-1.2.7Z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2.4" />,
  record: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.6" />
    </>
  ),
  upload: <path d="M12 15.5v-11M7.5 9 12 4.5 16.5 9M5 19.5h14" />,
  refresh: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" />,
  key: (
    <>
      <circle cx="8" cy="14.5" r="4" />
      <path d="m10.9 11.6 8.6-8.6M16.5 6l2.5 2.5M14 8.5l2 2" />
    </>
  ),
  history: <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4M12 8v4.5l3 2" />,
  trash: <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.9-12M10 11v6M14 11v6" />,
  external: <path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />,
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2.4" />
      <path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.2 5 5.8v5.4c0 4.4 3 8 7 9.6 4-1.6 7-5.2 7-9.6V5.8l-7-2.6Z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  scissors: (
    <>
      <circle cx="6.5" cy="6.5" r="2.7" />
      <circle cx="6.5" cy="17.5" r="2.7" />
      <path d="M8.6 8.3 19.5 18.5M8.6 15.7 19.5 5.5" />
    </>
  ),
  undo: <path d="M9 14.5 4.5 10 9 5.5M4.5 10h10a5 5 0 0 1 0 10H11" />,
  redo: <path d="m15 14.5 4.5-4.5L15 5.5M19.5 10h-10a5 5 0 0 0 0 10H13" />,
  text: <path d="M5 6.5V4.5h14v2M12 4.5v15M9 19.5h6" />,
  music: (
    <>
      <path d="M9 18V5.5l11-2V16" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="16" r="2.5" />
    </>
  ),
  magnet: <path d="M5 4.5h4v7a3 3 0 0 0 6 0v-7h4v7a7 7 0 0 1-14 0v-7ZM5 8.5h4M15 8.5h4" />,
  film: (
    <>
      <rect x="6" y="2.8" width="12" height="18.4" rx="2.4" />
      <path d="M6 7h2.5M6 12h2.5M6 17h2.5M15.5 7H18M15.5 12H18M15.5 17H18M10.5 9.5v5l4-2.5-4-2.5Z" />
    </>
  ),
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  plus: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8L12 3.5Z" />,
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4" />
    </>
  ),
  library: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <path d="M17 13.5v7M13.5 17h7" />
    </>
  )
}

export function Glyph({ name, size = 24, className }: { name: GlyphName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}

export type TileSize = 52 | 40 | 26

/**
 * Azulejo de función: degradado violeta, bisel superior, sombra interior y
 * la firma de OBS Companion (dos arcos de señal translúcidos en la esquina).
 */
export function Tile({ name, size = 40, inactive }: { name: GlyphName; size?: TileSize; inactive?: boolean }) {
  const glyph = size === 52 ? 26 : size === 40 ? 20 : 14
  return (
    <span className={`tile tile-${size} ${inactive ? 'tile-off' : ''}`} aria-hidden>
      {!inactive && (
        <svg className="tile-mark" viewBox="0 0 24 24" fill="none" strokeLinecap="round">
          <path d="M14 2a8 8 0 0 1 8 8" stroke="rgba(255,255,255,.28)" strokeWidth="2.2" />
          <path d="M14 -3a13 13 0 0 1 13 13" stroke="rgba(255,255,255,.14)" strokeWidth="2.2" />
        </svg>
      )}
      <Glyph name={name} size={glyph} className="tile-glyph" />
    </span>
  )
}

/** Marca de OBS Companion: el logo de la app. */
export function BrandMark() {
  return <img src={logoUrl} width={40} height={40} alt="" draggable={false} />
}
