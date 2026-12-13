# Sistema visual

Estilo "violeta nocturno", adaptado del panel de administración de otro proyecto. Solo se tomó lo general (paleta, tipografía, formas, movimiento y sistema de iconos), sin su marca.

## Reglas
- **Cero emojis** en toda la interfaz. El test `tests/ui-rules.test.ts` lo comprueba.
- **Solo iconos propios** en SVG (`src/renderer/src/components/icons.tsx`), sin librerías de terceros. Cuadrícula de 24 px, trazo de 1,8 px, puntas y uniones redondeadas, sin relleno.
- Español neutro, frases cortas, tono cercano.
- Nada de sombras negras duras: las sombras van teñidas de violeta.

## Tokens
| | Oscuro (por defecto) | Claro |
| --- | --- | --- |
| Fondo / fondo profundo | `#08070d` / `#040308` | `#f8f7fd` / `#efedf8` |
| Superficie | `#110f1a` | `#ffffff` |
| Bordes | `#1f1b2e` / `#2e2942` | `#e0dbf1` / `#c9c1e6` |
| Texto / secundario | `#f1eefb` / `#8e88a6` | `#140f24` / `#7a7493` |
| Acento / texto de acento | `#6236ff` / `#a68cff` | `#5620e5` |
| Estados | éxito `#3dd68c`, aviso `#f5b83d`, peligro `#f2555a`, info `#8fb3c9` | |

- **Tipografía:** SF Pro Display para títulos (peso 600, interletraje -0,025em) y SF Pro Text para el cuerpo, con Inter de respaldo. Datos en Geist Mono / SF Mono.
- **Radios:** 8, 12, 16, 22 y 28 px. Chips y botones en píldora.
- **Movimiento:** 140 ms (hover) y 240 ms (paneles), con `cubic-bezier(0.22, 1, 0.36, 1)`. Se respeta "reducir movimiento".

## Azulejos
El glifo color lavanda `#ece8ff` va sobre un azulejo violeta:
- degradado radial `#8a63ff → #5a2df0 → #2a1680`;
- bisel superior y sombra interior;
- sombra violeta debajo;
- **firma propia: dos arcos de señal translúcidos** en la esquina superior derecha.

Tamaños: 52 px (radio 15), 40 px (radio 12) y 26 px (radio 8). En estado inactivo es un azulejo gris de superficie con el glifo en texto secundario.

## Estructura
- **Menú lateral** de una sola superficie:
  - marca con chip de versión;
  - ítems con azulejo de 26 px;
  - el ítem activo lleva barra de acento a la izquierda, fondo violeta suave y texto blanco;
  - las funciones de fases futuras aparecen inactivas con el chip "Pronto".
- **Tarjetas** de radio 22 px, con título y azulejo de 40 px. El botón principal es violeta sólido.
