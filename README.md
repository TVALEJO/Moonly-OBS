# OBS Companion

App privada (uso personal) que simplifica y potencia **OBS Studio** sin modificarlo: controla el OBS oficial instalado mediante **obs-websocket v5** (integrado en OBS desde la versión 28) y sus archivos de configuración.

Caso de uso principal: una **PC de juego (Windows)** juega y envía imagen y audio por la red a una **PC de emisión (Mac)**, que mezcla, codifica y transmite o graba.

> Estado: **Fase 1 (streaming PC a PC) lista.** Las fases 2–6 están en desarrollo (ver [docs/PENDIENTE.md](docs/PENDIENTE.md)).

## Requisitos

| En las dos PCs | Versión verificada (dic-2026) |
| --- | --- |
| OBS Studio (oficial, [obsproject.com](https://obsproject.com/download)) | 33.0.3 (mínimo 31.1.1 por DistroAV) |
| Para NDI: plugin **DistroAV** | 6.2.2 |
| Para NDI: **NDI Runtime** (se instala aparte) | 6.3 o superior |
| Red | Cable Ethernet gigabit recomendado para NDI |

La app **no incluye ni redistribuye OBS**; si no lo encuentra, te lleva a la descarga oficial.

### Instalar DistroAV + NDI Runtime

- **Mac:** `brew tap distroav/tap && brew trust distroav/tap && brew install --cask distroav/tap/distroav`. El NDI Runtime se instala aparte desde la [wiki de DistroAV](https://github.com/DistroAV/DistroAV/wiki/1.-Installation#required---ndi-runtime).
- **Windows:** `winget install DistroAV.DistroAV`. Instala también el NDI Runtime 6.3+ (enlace en la misma wiki).
- Reinicia OBS después de instalar.

## Desarrollo

```bash
npm install
npm run dev        # abre la app con recarga en caliente
npm test           # tests (Vitest)
npm run typecheck
```

## Puesta en marcha de las dos PCs (Fase 1)

1. **Abre la app en cada PC** y elige el rol: *PC de juego* en Windows y *PC de emisión* en la Mac.
2. **En cada PC, pulsa “Preparar y abrir OBS”.** La app:
   - busca OBS (en Mac `/Applications/OBS.app`; en Windows usa el registro `HKLM\SOFTWARE\OBS Studio` o `C:\Program Files\obs-studio`);
   - activa el servidor WebSocket en `<config OBS>/plugin_config/obs-websocket/config.json` con una **contraseña aleatoria** (guardada cifrada en el llavero). Necesita que OBS esté **cerrado** esa primera vez;
   - abre OBS y se conecta.
3. **Empareja.** En la PC de juego pulsa *Mostrar código*. En la Mac, elige la PC encontrada (o escribe su IP) e introduce el código de 8 caracteres.
4. **Elige el transporte y la calidad** en la Mac y pulsa *Conectar señal del juego*:
   - **NDI** (recomendado con cable): la PC de juego publica la escena *Companion - Envío* con el filtro de salida NDI de DistroAV, **sin codificar vídeo** (mínimo uso de GPU). La Mac crea la fuente NDI *Companion - PC de juego* en baja latencia, sincronizada por timestamp NDI.
   - **SRT** (Wi-Fi o red justa): la PC de juego codifica con **NVENC / AMF / QuickSync** (o x264 si no hay GPU compatible) y envía `srt://IP-de-la-Mac:9710` en modo caller. La Mac escucha con una *Fuente multimedia* en modo listener.
5. **Pulsa “Probar mi red”** para medir ancho de banda, latencia, jitter, pérdida de paquetes y frames saltados, con recomendaciones en lenguaje simple.

### Puertos y firewall

| Puerto | Protocolo | Para qué | Dónde |
| --- | --- | --- | --- |
| 47811 | UDP broadcast | Descubrimiento de la otra PC | Ambas |
| 47812 | TCP | API de emparejamiento y control (firmada) | PC de juego |
| 47813 | UDP | Test de latencia y pérdida | PC de juego |
| 9710 | UDP | Señal SRT | Mac |
| 5353, 5960+ | UDP/TCP | Descubrimiento y señal NDI (los gestiona NDI) | Ambas |

Windows y macOS preguntarán si permites conexiones entrantes. Acepta para **redes privadas**.

## Solución de problemas

| Síntoma | Qué hacer |
| --- | --- |
| “No encontré OBS Studio” | Instálalo desde obsproject.com y pulsa *Ya lo instalé*. |
| “Cierra OBS y pulsa de nuevo” | Solo pasa la primera vez: OBS reescribe su configuración al cerrarse. |
| “OBS rechazó la contraseña” | Cierra OBS y vuelve a pulsar *Preparar y abrir OBS*. |
| “Falta un plugin” (NDI) | Instala DistroAV y el NDI Runtime 6.3+ **en esa PC** y reinicia OBS. |
| La Mac no ve la PC de juego | Misma red/subred. Permite la app en el firewall o escribe la IP a mano. |
| “No veo la señal NDI” | El firewall de Windows debe permitir OBS. Comprueba que OBS esté abierto en la PC de juego. |
| Imagen entrecortada | Ejecuta el test de red: con Wi-Fi usa SRT o baja a 720p60. |

Los registros (logs rotados, sin secretos) están en *Registros* (arriba a la derecha):

- Mac: `~/Library/Application Support/OBS Companion/logs/`
- Windows: `%APPDATA%\OBS Companion\logs\`

## Documentación

- [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md): componentes, flujos y seguridad.
- [docs/DECISIONES.md](docs/DECISIONES.md): decisiones técnicas y alternativas descartadas.
- [docs/DISENO.md](docs/DISENO.md): sistema visual (colores, tipografía, iconos propios).
- [docs/PENDIENTE.md](docs/PENDIENTE.md): qué falta y qué está limitado.

## Licencias

OBS Studio es GPLv2 y se usa sin modificar, como programa externo. DistroAV es GPLv2. NDI® es marca de Vizrt NDI AB, y su Runtime tiene licencia propia y se instala aparte. Esta app no incluye código de OBS.
