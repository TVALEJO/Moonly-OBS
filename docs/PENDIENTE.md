# Pendiente y limitaciones

## Fases

- [x] **Fase 1:** streaming PC a PC (NDI/SRT, descubrimiento, emparejamiento, test de red).
- [x] **Fase 2:** asistente Transmitir/Grabar + presets de calidad + plataforma/stream key.
- [x] **Fase 3:** clips (replay buffer, carpeta “Clips OBS”) + subida a Google Drive/YouTube.
- [x] **Fase 4:** plantillas de escenas, micrófono guiado, transiciones, backups.
- [x] **Fase 5:** gestor de plugins con catálogo verificado.
- [x] **Fase 6:** pantalla principal final, empaquetado .dmg universal y .exe, CI.

## Verificado en este entorno

- 96 tests automáticos (Vitest): protocolo obs-websocket contra un servidor falso, emparejamiento, presets, cola de subida con reintentos, OAuth PKCE y subida reanudable contra servidores falsos, catálogo e instalador de plugins (en Mac con un `.pkg` real hecho con `pkgbuild`), E2E del hub y que ninguna clave quede en claro en disco.
- `tsc` sin errores, `electron-vite build` correcto.
- `.dmg` universal (x86_64 + arm64) firmado *ad hoc* (`codesign --verify --deep --strict` OK) y arrancado en Mac. El `.exe` se genera desde Mac con NSIS pero **no se ha ejecutado en Windows**.

## Fases 2–6: sin verificar en hardware real

- Nada se ha probado con OBS real en las dos PCs; las peticiones websocket se basan en la documentación y el código fuente de OBS 33.0.3.
- Que recargar el perfil (cambiar a otro y volver) aplique el encoder nuevo en todas las versiones de OBS ≥ 31.
- Subidas reales a Google Drive y YouTube (probadas solo contra un servidor falso que imita la API documentada).
- **YouTube y proyectos sin verificar:** se suele decir que los vídeos subidos por proyectos de API no auditados quedan bloqueados como privados. **No lo encontré en la documentación vigente**, así que la app no lo afirma; de todos modos siempre sube como *privado*.
- Plugins: el mínimo de OBS solo es oficial en DistroAV; en el resto es una **estimación** (se marca en la UI). Los formatos de `.zip` de Windows (estructura nueva `ProgramData` y antigua `bin/64bit`) no se han comprobado contra descargas reales de cada plugin.
- El **NDI Runtime** se instala aparte (licencia propia); la app no puede instalarlo.
- Las transiciones *stinger* no se pueden crear por websocket: la app configura la existente o explica cómo crearla.
- Firma: sin certificados de pago (ver README para abrir los ejecutables). Sin actualizaciones automáticas.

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
