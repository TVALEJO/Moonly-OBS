# Sistema visual

Estilo "plató de noche": violeta nocturno con un fondo propio (`src/renderer/src/backdrop`), adaptado del panel de administración de otro proyecto. Solo se tomó lo general (paleta, tipografía, formas, movimiento y sistema de iconos), sin su marca.

## Reglas
- **Cero emojis** en toda la interfaz. El test `tests/ui-rules.test.ts` lo comprueba.
- **Solo iconos propios** en SVG (`src/renderer/src/components/icons.tsx`), sin librerías de terceros. Cuadrícula de 24 px, trazo de 1,8 px, puntas y uniones redondeadas, sin relleno.
- Español neutro, frases cortas, tono cercano.
- Un color, un significado: **lavanda = elegido**, **violeta = acción principal** (una por vista), **rojo = en el aire** o peligro.
- Superficies lisas, casi opacas. Sin brillos, sin vidrio, sin rayas laterales, sin rótulos en mayúsculas. Sombra sólo en ventanas y avisos.

## Tokens
| | Oscuro (por defecto) | Claro |
| --- | --- | --- |
| Fondo / fondo profundo | `#08070d` / `#040308` | `#f8f7fd` / `#efedf8` |
| Superficie | `rgba(16,14,25,.9)` (lisa: `#100e19`) | `#ffffff` |
| Elegido / su texto | `#dcd6f8` / `#15111f` | `#5620e5` / `#ffffff` |
| Bordes | blanco al 7,5 % / 14 % | `#e0dbf1` / `#c9c1e6` |
| Texto / secundario | `#f1eefb` / `#aca6c2` | `#140f24` / `#635d7b` |
| Acento / texto de acento | `#6236ff` / `#b9a5ff` | `#5620e5` |
| Estados | éxito `#3dd68c`, aviso `#f5b83d`, peligro `#f2555a`, info `#8fb3c9` | |

- **Tipografía:** Plus Jakarta Sans; atajos y datos técnicos en JetBrains Mono. Van dentro de la app (`assets/fonts`, licencia OFL).
- **Radios:** 9–12 px en controles, 18 en tarjetas, 20 en ventanas. Sólo los chips van en píldora.
- **Movimiento:** 140 ms (hover) y 240 ms (paneles), con `cubic-bezier(0.22, 1, 0.36, 1)`. Se respeta "reducir movimiento".

## Azulejos
El glifo color lavanda `#ece8ff` va sobre un azulejo violeta:
- violeta casi liso `#7a52ff → #4a22d6` con un filo superior;
- **firma propia: dos arcos de señal translúcidos** en la esquina superior derecha.

Tamaños: 52 px (radio 15), 40 px (radio 12) y 26 px (radio 8). En estado inactivo es un azulejo gris de superficie con el glifo en texto secundario.

## Estructura
- **Menú lateral** de una sola superficie:
  - logo, nombre, versión y papel del equipo, centrados arriba (en ventanas bajas, en una fila);
  - ítems con azulejo de 26 px;
  - todos los azulejos en violeta; el ítem activo, en lavanda con tinta oscura;
  - las funciones de fases futuras aparecen inactivas con el chip "Pronto".
- **Inicio** abre con el camino de la señal (PC de juego → este equipo → plataforma); la línea de salida se enciende en rojo en directo.
- **Fondo:** plató con cuatro focos; al salir en directo se encienden. A 24 fps, parado sin foco, un solo fotograma en la PC de juego y apagado en el editor y en el tema claro.
- **Tarjetas** de radio 18 px, con título y azulejo de 32 px. El botón principal es violeta sólido.
