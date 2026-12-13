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

## Seguridad

- **obs-websocket** escucha en localhost con contraseña aleatoria de 32 caracteres. Se guarda en el llavero de la app y en `config.json` de OBS (OBS la exige en texto plano en su archivo; eso no se puede evitar). No se pasa por línea de comandos.
- **Emparejamiento:** la PC de juego muestra un código de 8 caracteres (≈40 bits) válido 5 minutos. Funciona en dos pasos:
  1. El cliente demuestra conocer el código con HMAC sobre nonces. Hay un máximo de 5 intentos y después se cierra.
  2. El servidor devuelve su propia prueba y ambos derivan una clave con HKDF.

  El código nunca viaja por la red.
- **API entre PCs:** cada petición lleva `HMAC(clave, método|ruta|ts|nonce|sha256(cuerpo))`, con ventana de ±5 min y protección anti-repetición. Cuerpos limitados a 64 KB. Entradas validadas.
- **Destino SRT:** la PC de juego siempre envía la señal a la IP desde la que le habla la Mac emparejada, no a la que diga el mensaje. Así se evita redirigir el vídeo a terceros.
- **Eco UDP:** solo responde a paquetes con una etiqueta derivada de la clave de sesión y vigente 60 s, así que no se puede usar como amplificador.
- **Electron:** `contextIsolation`, `sandbox`, CSP estricta, navegación y ventanas nuevas bloqueadas, instancia única, y el IPC solo se acepta desde la ventana propia.

Limitación conocida: el emparejamiento no es un PAKE. Alguien que **capture el tráfico de tu LAN** en el momento exacto de emparejar podría intentar adivinar el código por fuerza bruta offline. Para uso doméstico es aceptable; ver [PENDIENTE.md](PENDIENTE.md).
