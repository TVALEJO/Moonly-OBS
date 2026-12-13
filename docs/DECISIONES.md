# Decisiones técnicas

| # | Decisión | Por qué | Alternativas descartadas |
| --- | --- | --- | --- |
| 1 | Controlar el OBS oficial vía **obs-websocket v5** (`obs-websocket-js` 5.0.8, codificación JSON) | Viene integrado desde OBS 28, está documentado (`protocol.md`) y no hace falta fork. | Fork o compilar OBS (pedido explícitamente evitarlo). Scripts Lua/Python de OBS (sin UI propia y con distribución frágil). |
| 2 | **safeStorage** de Electron para los secretos | Usa la clave del Llavero (macOS) o DPAPI (Windows). No es un módulo nativo, así que el build universal es trivial. | **keytar**: repositorio archivado y módulo nativo (complica arm64+x64). |
| 3 | **NDI vía DistroAV** como transporte principal | Latencia mínima y la PC de juego no codifica vídeo (menor impacto en FPS). | NDI|HX (DistroAV no lo emite). OBS Teleport (menos mantenido). |
| 4 | **SRT** como alternativa, en vez de RTMP | Funciona con lo nativo de OBS en los dos extremos: salida *rtmp_custom* con `srt://` y Fuente multimedia FFmpeg en modo listener. No necesita servidor intermedio y tolera pérdidas. | RTMP local: OBS no puede actuar de servidor RTMP; habría que integrar un servidor RTMP (p. ej. node-media-server). Queda como opción futura. |
| 5 | Filtro **`ndi_filter`** sobre la escena de envío, en lugar de la “Salida principal NDI” | Se crea en caliente por websocket (`CreateSourceFilter`). La salida principal se guarda en la config de usuario de OBS y exige editar archivos con OBS cerrado. | Editar `user.ini` (sección `NDIPlugin`, `MainOutputEnabled`). |
| 6 | Encoder SRT por **salida Simple** (`SimpleOutput/StreamEncoder` = `nvenc`/`amd`/`qsv`/`apple_h264`/`x264`) | Valores verificados en `OBSBasic.hpp` (OBS 33). Se ajusta con `SetProfileParameter`. | Salida avanzada: los ajustes del encoder viven en `streamEncoder.json` (no expuesto por websocket). |
| 7 | Detección de GPU por nombre (`Win32_VideoController`) y **fallback automático a x264** si `StartStream` falla | obs-websocket no expone la lista de encoders disponibles. | Probar todos los encoders a ciegas. |
| 8 | Descubrimiento propio por **broadcast UDP** | Cero dependencias y suficiente en una LAN doméstica. La confianza viene del emparejamiento, no del descubrimiento. | mDNS/Bonjour (`bonjour-service`): más piezas y en Windows a veces lo bloquean. |
| 9 | Test de red con **TCP (throughput) + UDP (RTT, jitter, pérdida)** propios, en la dirección real del vídeo (juego → Mac) | Sin herramientas externas (iperf) y funciona igual en los dos SO. | iperf3 (binario extra por plataforma). |
| 10 | `core.ts` sin dependencias de Electron | Permite tests E2E reales (dos núcleos, servidores obs-websocket falsos, red por loopback). | Probar solo a mano con dos PCs. |
| 11 | Electron 45 + electron-vite 6 + Vite 8 + React 19 + Vitest 5 | Stack pedido, en versiones actuales (verificadas en npm, dic-2026). | — |
