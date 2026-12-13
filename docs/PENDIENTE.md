# Pendiente y limitaciones

## Fases

- [x] **Fase 1:** streaming PC a PC (NDI/SRT, descubrimiento, emparejamiento, test de red).
- [ ] **Fase 2:** asistente Transmitir/Grabar + presets de calidad + plataforma/stream key.
- [ ] **Fase 3:** clips (replay buffer, carpeta “Clips OBS”) + subida a Google Drive/YouTube.
- [ ] **Fase 4:** plantillas de escenas, micrófono guiado, transiciones, backups.
- [ ] **Fase 5:** gestor de plugins con catálogo verificado.
- [ ] **Fase 6:** pantalla principal final, empaquetado .dmg universal y .exe, CI.

## Fase 1: verificado y no verificado

**Verificado con tests automáticos (51):**
- protocolo obs-websocket v5 real, autenticación incluida, contra un servidor falso que cumple `protocol.md`;
- emparejamiento, firma, anti-repetición y límite de intentos;
- flujo completo NDI y SRT entre dos instancias de la app;
- test de red sobre sockets reales.

**Sin verificar en hardware real** (no hay una PC Windows ni OBS/NDI instalados en este entorno):
- Que el filtro `ndi_filter` aplicado a una **escena** envíe también el **audio** de la escena. Según el código de DistroAV debería; si no, la alternativa es el filtro `ndi_audiofilter` o la salida principal NDI.
- La latencia real de SRT (en OBS el parámetro `latency` va en microsegundos, como en libsrt/FFmpeg) y que la Fuente multimedia acepte `mode=listener` en la URL.
- La captura de juego con anti-cheat: algunos juegos bloquean `game_capture`. En ese caso hay que usar “Captura de pantalla” a mano (pendiente añadir botón).

## Limitaciones conocidas

- El emparejamiento usa HMAC sobre un código de 8 caracteres, no un PAKE (SPAKE2/OPAQUE). Un atacante que capture el tráfico justo al emparejar podría hacer fuerza bruta offline. Mejora posible: SPAKE2 con `@noble/curves`.
- La contraseña de obs-websocket queda en texto plano en `config.json` de OBS, porque es el formato del propio OBS.
- El test de red mide el throughput TCP. NDI usa sobre todo TCP (o multicast/RUDP según configuración), así que la cifra es orientativa.
- La “Salida principal NDI” y las fuentes NDI|HX no se gestionan.
- RTMP local no está implementado (ver DECISIONES #4).
