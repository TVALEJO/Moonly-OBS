# OBS Companion — reglas de trabajo

App privada Electron + TypeScript + React + Vite que controla OBS por obs-websocket v5.
Textos de la interfaz y errores en español. Estilo visual: violeta nocturno, sin emojis, iconos SVG propios.

## Reglas generales
- La app ya funciona: cambios pequeños y aditivos. No reemplaces archivos completos ni cambies
  métodos IPC existentes; añade los nuevos al lado.
- Antes de tocar nada, corre los tests (`npm test`, son las pruebas de humo) y confirma que pasan.
  Vuelve a correrlos tras cada fase, junto con `npm run typecheck` y `npm run build`.
- Una fase a la vez: plan, implementación, pruebas, commit (en español) y resumen.
  No avances con la fase anterior rota.
- Dependencias mínimas. Verifica en la documentación vigente (o en la herramienta instalada,
  p. ej. `ffmpeg -h filter=X`) cualquier librería, filtro de ffmpeg o API antes de usarla. No inventes nada;
  si algo no está documentado, dilo.

## Seguridad
- Nada escucha fuera de 127.0.0.1. El editor no abre puertos: habla por IPC con el proceso principal.
- Toda entrada IPC se valida en `src/main/index.ts` (y el proyecto del editor con `validateProject`).
  Sólo se aceptan llamadas de nuestra propia ventana.
- Rutas confinadas: clips en "Clips OBS", proyectos/proxies/recursos en `userData/editor`.
  Comprueba siempre con `isInside` antes de leer, servir o borrar un archivo.
- Procesos externos (ffmpeg, ffprobe, rclone…) con `spawn`/`execFile` y lista de argumentos, nunca shell.
- Errores internos sólo en los registros rotados; la interfaz recibe un `AppError` con mensaje en español.
- Secretos en el llavero del sistema (safeStorage), nunca en texto plano, registros ni repositorio.

## Editor de clips (src/shared/editor, src/main/editor, EditorScreen)
- El proyecto es un JSON versionado: tiempos en ms, coordenadas normalizadas 0..1, lienzo 1080×1920.
- La vista previa y el render salen del MISMO JSON usando las mismas funciones puras de geometría
  (`src/shared/editor/geometry.ts`); las fixtures de `tests/fixtures/editor` comprueban que coinciden.
- `buildRenderPlan(project)` es pura y genera el grafo para `-/filter_complex <archivo>`
  (ffmpeg ≥ 7; en versiones antiguas `-filter_complex_script`).
- La vista previa usa un proxy de ~540p; el render final usa siempre el original.
- Subtítulos: `src/shared/editor/captions.ts` (bloques, disposición como libass, ASS, escape de rutas)
  y `src/main/editor/whisper.ts` + `resources/editor/transcribe.py` (faster-whisper en venv propio).
  Tests reales opcionales: `OC_TEST_WHISPER_PY` y `OC_TEST_WHISPER_MODELS`.
- Efectos (`src/shared/editor/effects.ts`): misma envolvente en JS (vista previa) y en expresiones de ffmpeg (`zoompan`, flash con `fade` de alfa).
  Cámara: `resources/editor/detect.py` (OpenCV 4.x, Haar) + `src/shared/editor/reframe.ts`. Lotes: `src/shared/editor/presets.ts`.
- Biblioteca (`src/main/library`, `src/shared/library.ts`, LibraryScreen): índice `node:sqlite`, ZIP propio seguro (`zip.ts`),
  descargas con anti-SSRF (`fetch.ts`). Archivos servidos por `oc-media://lib/<id>/<file|thumb>`. Claves de Freesound/GIPHY sólo por entorno.
  Editor + biblioteca: `src/shared/editor/stickers.ts` (pista de stickers, animaciones JS = expresiones ffmpeg), `LibraryPanel.tsx`; velocidad/congelado por segmento en `model.ts`/`renderPlan.ts`.
  Auto-editar: `src/shared/editor/autoedit.ts` (puro) + reglas en `userData/editor/autoedit-rules.json` (`EditorService.autoEditRules`).
- Auto-actualización (`src/main/update/updater.ts`, `src/shared/update.ts`, `resources/updater/apply.{sh,ps1}`): versión sólo en package.json;
  nunca aplicar con `EditorService.busyReason()` ≠ null; extracción con `readZip(..., { allowSymlinks, includeDirs })` + `extractSafe`.
