# Arquitectura

```
┌──────────────── PC de juego (Windows) ────────────────┐        ┌──────────────── PC de emisión (Mac) ─────────────────┐
│ OBS Companion (Electron)                                │        │ OBS Companion (Electron)                               │
│  ├─ PeerServer  :47812 TCP  (API firmada HMAC)  ◄───────┼────────┼── PeerClient (emparejar, estado, transporte, test)    │
│  ├─ UdpEcho     :47813 UDP  (test RTT/pérdida)  ◄───────┼────────┼── runUdpProbe                                         │
│  ├─ Discovery   :47811 UDP broadcast  ◄────────────────►┼────────┼─► Discovery                                           │
│  └─ ObsController ── ws://127.0.0.1:4455 ──► OBS        │        │  └─ ObsController ── ws://127.0.0.1:4455 ──► OBS        │
│        escena "Companion - Envío" + filtro ndi_filter   │  NDI   │        fuente ndi_source "Companion - PC de juego"     │
│        ó salida SRT (NVENC/AMF/QSV) ────────────────────┼─ / ────┼──────► ó ffmpeg_source srt://0.0.0.0:9710 listener   │
└─────────────────────────────────────────────────────────┘  SRT   └────────────────────────────────────────────────────────┘
```

## Procesos

- **main** (Node/Electron): toda la lógica. `src/main/core.ts` orquesta y no depende de Electron, así que se prueba en E2E con Vitest.
- **preload**: expone una API mínima (`window.companion`) con `contextBridge`. Sandbox activado y sin `nodeIntegration`.
- **renderer** (React): solo UI. Recibe el `AppState` completo por IPC cada vez que algo cambia.

## Módulos (`src/main`)

| Módulo | Responsabilidad |
| --- | --- |
| `obs/paths.ts` | Rutas verificadas de config, websocket, plugins y ejecutables por SO. |
| `obs/install.ts` | Detecta y lanza OBS, y escribe `config.json` de obs-websocket con OBS cerrado. |
| `obs/wsconfig.ts` | Formato real de `config.json` (`server_enabled`, `server_port`, `auth_required`, `server_password`). |
| `obs/controller.ts` | Conexión resiliente a obs-websocket (backoff, cierre 4009 = contraseña errónea), sondeo de `GetStats` y traducción de errores. |
| `roles/transport.ts` | **Planificadores puros** que devuelven la lista de peticiones websocket para cada rol y transporte. |
| `peer/*` | Descubrimiento, emparejamiento con código y API firmada entre PCs. |
| `nettest/*` | Sonda UDP, throughput TCP y análisis con recomendaciones. |
| `secrets.ts` | Secretos cifrados con `safeStorage` (Llavero en macOS, DPAPI en Windows). |
| `logger.ts` | Log a archivo con rotación (2 MB × 5) y enmascarado de secretos. |
| `hub.ts` | **FeatureHub**: orquesta las fases 2–5 (asistente, clips, nube, escenas, micro, backups, plugins) y publica `FeaturesState`. Hace una copia de seguridad automática por sesión antes del primer cambio. |
| `features/presets.ts` | Preset puro según objetivo, calidad, plataforma y encoder: bitrates por plataforma (límites de `services.json` de OBS 33), peticiones `SetProfileParameter` y `SetStreamServiceSettings`. |
| `features/clips.ts` | Carpeta `Escritorio/Clips OBS`, nombres únicos y movimiento del archivo del replay buffer (copia si cambia de disco). |
| `features/scenes.ts` | Plantillas de escenas, filtros de micrófono (supresión de ruido, puerta, compresor, limitador, ganancia), ganancia sugerida a partir del medidor y transiciones. |
| `features/backup.ts` | Copias de la configuración de OBS (máx. 20) y restauración con copia previa. |
| `cloud/oauth.ts` | OAuth 2.0 PKCE (S256) con redirección loopback `127.0.0.1` y refresco de token. |
| `cloud/providers.ts` | `CloudProvider`: Drive y YouTube (subida reanudable en trozos de 8 MiB) y rclone (proceso hijo sin shell). |
| `cloud/queue.ts` | Cola persistente con reintentos y backoff; sobrevive a reinicios. |
| `cloud/account.ts` | Cuentas de Google: refresh token cifrado en `safeStorage`, revocación al desconectar. |
| `plugins/catalog.ts` | Validación del catálogo JSON versionado, comparación de versiones y compatibilidad con la versión de OBS. |
| `plugins/installer.ts` | Descarga con sha256, extracción (`pkgutil`/`tar`), instalación con copia previa, deshacer, desinstalar y quitar cuarentena en Mac. |

| `editor/service.ts` | Editor de clips: proyectos (JSON validado), proxy de 540p, importación de audio, render en segundo plano con progreso y plantillas del usuario. Localiza ffmpeg/ffprobe (≥ 7). |
| `editor/renderPlan.ts` | `buildRenderPlan(project)`, pura: argumentos de ffmpeg y grafo para `-/filter_complex` (trim/concat, crop/scale, boxblur, máscara circular con geq, drawtext, amix). |
| `editor/protocol.ts` | Protocolo `oc-media://` de sólo lectura con Range, para proxies, audios y la fuente de texto. |

Compartido (`src/shared/editor`): `model.ts` (proyecto versionado y su validación), `geometry.ts` (colocaciones en píxeles que usan a la vez la vista previa y el render), `templates.ts` (plantillas y operaciones de línea de tiempo) e `history.ts` (deshacer/rehacer e imán).

## Flujos de las fases 2–5

- **Asistente:** `buildPreset` → perfil *OBS Companion* → parámetros → recarga del perfil → servicio de streaming con la key desde `safeStorage` → replay buffer.
- **Clip:** atajo global (o petición desde la PC de juego, que sube `clipRequests` en su `/status`) → `SaveReplayBuffer` → evento `ReplayBufferSaved` → se mueve a *Clips OBS* → si la subida automática está activa, entra en la cola.
- **Plugins:** catálogo empaquetado (`resources/plugins-catalog.json`, generado por `scripts/update-catalog.mjs`) → estado por plugin según lo instalado en disco → instalar/actualizar con OBS cerrado.

- **Editor:** *Editar* en un clip → `EditorService.open` (ffprobe, proyecto nuevo con la plantilla Desenfoque y proxy de 540p en segundo plano) → la vista previa dibuja en canvas con `composition()` → autoguardado validado → *Exportar*: `buildRenderPlan` → ffmpeg en una carpeta de trabajo con nombres simples → `Clips OBS/Editados/<nombre> (vertical).mp4`.

## Empaquetado

`electron-builder.yml`: `.dmg` universal (x86_64 + arm64) firmado ad hoc, con `NSLocalNetworkUsageDescription` para la red local de macOS; instalador NSIS x64 no silencioso. `.github/workflows/build.yml` repite el build en `macos-latest` y `windows-latest`.

## Seguridad

- **obs-websocket** escucha en localhost con contraseña aleatoria de 32 caracteres. Se guarda en el llavero de la app y en `config.json` de OBS (OBS la exige en texto plano en su archivo; eso no se puede evitar). No se pasa por línea de comandos.
- **Emparejamiento:** la PC de juego muestra un código de 8 caracteres (≈40 bits) válido 5 minutos. Funciona en dos pasos:
  1. El cliente demuestra conocer el código con HMAC sobre nonces. Hay un máximo de 5 intentos y después se cierra.
  2. El servidor devuelve su propia prueba y ambos derivan una clave con HKDF.

  El código nunca viaja por la red.
- **API entre PCs:** cada petición lleva `HMAC(clave, método|ruta|ts|nonce|sha256(cuerpo))`, con ventana de ±5 min y protección anti-repetición. Cuerpos limitados a 64 KB. Entradas validadas.
- **Destino SRT:** la PC de juego siempre envía la señal a la IP desde la que le habla la Mac emparejada, no a la que diga el mensaje. Así se evita redirigir el vídeo a terceros.
- **Eco UDP:** solo responde a paquetes con una etiqueta derivada de la clave de sesión y vigente 60 s, así que no se puede usar como amplificador.
- **Nube:** tokens de Google y `client_secret` cifrados con `safeStorage`; sin secretos en el repositorio ni en el binario. YouTube sube siempre como privado.
- **Plugins:** solo hosts de GitHub y sha256 obligatorio; `tar` sin `-P` rechaza rutas con `..`.
- **Electron:** `contextIsolation`, `sandbox`, CSP estricta, navegación y ventanas nuevas bloqueadas, instancia única, y el IPC solo se acepta desde la ventana propia.

Limitación conocida: el emparejamiento no es un PAKE. Alguien que **capture el tráfico de tu LAN** en el momento exacto de emparejar podría intentar adivinar el código por fuerza bruta offline. Para uso doméstico es aceptable; ver [PENDIENTE.md](PENDIENTE.md).
