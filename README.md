<p align="center"><img src="build/icon.png" width="120" alt="Logo de OBS Companion"></p>

# OBS Companion

App privada (uso personal) que simplifica y potencia **OBS Studio** sin modificarlo: controla el OBS oficial instalado mediante **obs-websocket v5** (integrado en OBS desde la versión 28) y sus archivos de configuración.

Caso de uso principal: una **PC de juego (Windows)** juega y envía imagen y audio por la red a una **PC de emisión (Mac)**, que mezcla, codifica y transmite o graba.

> Estado: **versión 0.9.0, fases 1–6 completas.** Probado con tests automáticos; falta probarlo en las dos PCs reales (ver [docs/PENDIENTE.md](docs/PENDIENTE.md)).

## Instalar (ejecutables sin firma de pago)

Descarga desde la *Release* del repositorio:

- **Mac (Intel y Apple Silicon):** `OBS-Companion-0.9.0-mac-universal.dmg`
- **Windows 10/11 (64 bits):** `OBS-Companion-0.9.0-windows-x64-setup.exe`

Como no hay certificado de pago, el sistema avisa la primera vez. Es normal:

- **macOS (Gatekeeper):** abre el .dmg y arrastra *OBS Companion* a *Aplicaciones*. La primera vez, en *Aplicaciones*, haz **clic derecho → Abrir → Abrir**. En macOS 15 o posterior, si no aparece el botón, ve a *Ajustes del Sistema → Privacidad y seguridad* y pulsa **Abrir igualmente**. Alternativa en Terminal: `xattr -dr com.apple.quarantine "/Applications/OBS Companion.app"`. La app va firmada *ad hoc* (sin identidad de desarrollador), que es lo mínimo que exige Apple Silicon.
- **Windows (SmartScreen):** al abrir el instalador sale *“Windows protegió su PC”*. Pulsa **Más información → Ejecutar de todas formas**. El instalador deja elegir carpeta y crea acceso directo en el escritorio.

## Qué hace

| Fase | Pantalla | Qué hace |
| --- | --- | --- |
| 1 | *Conectar PCs* y *Test de red* | Señal del juego por NDI o SRT, emparejamiento con código y test de red con consejos. |
| 2 | *Asistente* | Transmitir o Grabar, calidad Alta/Media/Baja, encoder por hardware y plataforma (Twitch, YouTube o servidor propio). La stream key se pide en una ventana aparte y se guarda cifrada. |
| 3 | *Clips* | Atajo de clip (por defecto `Cmd/Ctrl+Alt+C`, también desde la PC de juego) que guarda el replay buffer en `Escritorio/Clips OBS`, y cola de subida a Google Drive, YouTube (siempre como privado) o cualquier nube vía rclone. |
| 4 | *Escenas* | Plantillas de escenas (Juego, Empezamos, Vuelvo enseguida, Final; atajos `Cmd/Ctrl+Alt+1..4`), micrófono guiado con filtros y ganancia sugerida, transiciones (corte, fundido, stinger) y copias de seguridad de la configuración de OBS. |
| 5 | *Plugins* | Catálogo versionado y verificado (sha256) de plugins populares: instala, actualiza, deshace y desinstala, comprobando compatibilidad con tu OBS. |
| Editor 1 | *Editor* (y botón *Editar* en cada clip) | Convierte un clip en vídeo vertical 1080×1920: zonas de juego y cámara, 5 plantillas (Desenfoque, Cámara circular, Cámara pequeña, Top Split, Bottom Split) y las tuyas propias, línea de tiempo con 6 pistas, textos, efectos de sonido y música, deshacer/rehacer y autoguardado. Exporta un MP4 a `Clips OBS/Editados` con ffmpeg. Todo en local, sin marca de agua. |
| 6 | *Inicio* | Panel principal con estado de OBS, directo/grabación, bitrate y accesos rápidos; ejecutables para Mac y Windows. |

### Subida a la nube (opcional)

Google exige que cada usuario use **su propio ID de cliente OAuth** (no se incluye ninguno en la app):

1. En [Google Cloud Console](https://console.cloud.google.com/) crea un proyecto y activa **Google Drive API** y/o **YouTube Data API v3**.
2. En *Pantalla de consentimiento OAuth* elige *Externo*, añade tu correo como **usuario de prueba**.
3. En *Credenciales → Crear credenciales → ID de cliente de OAuth* elige **App de escritorio**.
4. Copia el *ID de cliente* en *Clips → Nube*. Si Google te dio también un *secreto de cliente*, pégalo allí: se guarda cifrado.
5. Pulsa *Conectar*. Se abre el navegador, autorizas y vuelves a la app (PKCE + `http://127.0.0.1:puerto`).

Para Drive se usa el permiso mínimo `drive.file` (solo ve los archivos que sube la app). **Cuota de YouTube:** por defecto la API permite unas 100 subidas al día por proyecto; si Google rechaza una subida por cuota, la app lo avisa y la reintenta más tarde (cada 6 h).

**Otras nubes (OneDrive, Dropbox, S3…):** instala [rclone](https://rclone.org/downloads/), configura un remoto con `rclone config` y escribe en la app `remoto:carpeta` (por ejemplo `onedrive:Clips`).

### Editor de clips

Necesita **ffmpeg 7 o posterior** instalado (no se incluye en la app):

- Mac: `brew install ffmpeg`
- Windows: `winget install ffmpeg` (o descarga desde [ffmpeg.org](https://ffmpeg.org/download.html))

La app lo busca en el `PATH` y en las rutas habituales (Homebrew, WinGet, `C:\ffmpeg\bin`). Si no lo encuentra, el editor muestra un aviso con el botón *Buscar de nuevo*.

Cómo se usa: en *Clips* pulsa **Editar** en un clip, marca en *Vídeo original* dónde está el juego y dónde tu cámara, elige una plantilla, recorta en la línea de tiempo y pulsa **Exportar MP4**.

Atajos de teclado:

| Tecla | Acción |
| --- | --- |
| Espacio | Reproducir |
| S | Dividir |
| Supr | Eliminar |
| T | Texto |
| ← / → | Moverse 0,1 s (con Mayús, 1 s) |
| Cmd/Ctrl+Z | Deshacer |
| Mayús+Cmd/Ctrl+Z | Rehacer |

#### Subtítulos automáticos (faster-whisper)

En el panel *Subtítulos* del editor pulsa **Instalar subtítulos**: la app crea su propio entorno de Python (en su carpeta de datos, `editor/whisper`) e instala `faster-whisper 1.2.1`. El modelo de Whisper se descarga la primera vez que pulsas **Generar subtítulos** ("small" ≈ 486 MB, recomendado). Todo se transcribe en local.

Después puedes elegir un estilo (Clásico, Impacto, Karaoke, Neón, Cómic, Simple), cambiar fuente, tamaño, colores, mayúsculas y palabras por bloque, arrastrar los subtítulos en la vista previa y editar el texto de cada bloque. Se queman en el MP4 con libass usando fuentes OFL incluidas (Anton, Bebas Neue, Archivo Black, Bangers).

**Instalación en Windows 10/11:**

1. **ffmpeg 7 o posterior en el PATH**: `winget install ffmpeg` y abre de nuevo la app. Comprueba que tiene libass con `ffmpeg -hide_banner -filters | findstr subtitles` (las compilaciones "full" de gyan.dev o BtbN lo incluyen).
2. **Python 3.9 o posterior** desde [python.org](https://www.python.org/downloads/). En el instalador marca **"Add python.exe to PATH"**. La app usa el lanzador `py -3` si existe.
3. En el editor: *Subtítulos → Instalar subtítulos*.
4. **GPU NVIDIA (opcional, mucho más rápido):** faster-whisper necesita **cuBLAS para CUDA 12** y **cuDNN 9 para CUDA 12** ([documentación de faster-whisper](https://github.com/SYSTRAN/faster-whisper#gpu)). En Windows no se instalan con pip: o bien instala el CUDA Toolkit 12 y cuDNN 9 desde la web de NVIDIA, o descarga el paquete de librerías que recomienda la propia documentación (repositorio *whisper-standalone-win* de Purfview, release `libs`) y copia las DLL a una carpeta que esté en el `PATH`. Reinicia la app. Si las librerías faltan o fallan, la app transcribe con la CPU (int8) y te avisa.

Sin GPU NVIDIA se usa la CPU con int8 y el modelo "small" (puede tardar más que la duración del clip). Como esta PC también se usa para jugar, activa **Transcribir con baja prioridad**; además, si hay un juego a pantalla completa, la app baja la prioridad sola.

#### Efectos, cámara automática y exportación por lotes

- **Efectos** (botón *Efecto* de la barra, pista *Efectos*): zoom de impacto, flash y vibración, con intensidad. Se ven en la vista previa igual que en el MP4 (`zoompan` y una capa blanca que se desvanece en ffmpeg).
- **Cámara automática** (panel *Cámara automática*): busca tu cara con OpenCV en el clip original. Si es una webcam pequeña marca la zona de cámara y pone la plantilla *Cámara circular*; si la cámara ocupa todo el vídeo, reencuadra en vertical centrado en la cara. La primera vez pulsa *Instalar detección de cámara*: instala `opencv-python-headless` 4.14 (unos 50 MB) en el entorno de Python de la app. Se usa la 4.x porque la 5.x ya no incluye el detector de caras.
- **Ducking**: con música en el proyecto aparece *Ducking de la música*; al exportar la música baja sola cuando suena el audio del clip (`sidechaincompress`). La vista previa no lo reproduce.
- **Exportar varios** (lista de proyectos): elige proyectos y plataformas (TikTok, YouTube Shorts, Instagram Reels). Las tres aceptan el mismo MP4 1080×1920, así que se exporta una vez y se copia a `Clips OBS/Editados/<plataforma>`. Si un clip pasa del límite de una plataforma (Shorts 3 min; Reels sólo se recomiendan hasta 3 min; TikTok 30 min) se salta esa plataforma y se avisa.

#### Momentos en una grabación larga

En la pantalla *Editor*, tarjeta **Momentos en una grabación larga**: pulsa *Elegir grabación…* (un directo grabado o un VOD que ya tengas en disco). La app lo analiza en local y propone los mejores momentos con miniatura, hora y motivo:

- **Picos de audio:** volumen cada 0,5 s comparado con el nivel habitual del minuto alrededor (gritos, risas, explosiones).
- **Cambios de escena:** filtro `scdet` de ffmpeg; 3 o más cortes en 10 s cuentan como momento.
- **Palabras clave (opcional, más lento):** transcribe ±8 s alrededor de cada candidato con faster-whisper y suma puntos por frases como "no puede ser", "qué locura", "increíble"… Requiere tener instalados los subtítulos.
- **Velocidad del chat:** no disponible. La API pública de Kick sólo permite enviar mensajes y recibir eventos en vivo por webhooks (servidor público); no hay historial del chat de un VOD.

*Crear clip* recorta el momento (20 s antes y 10 s después del pico) a `Clips OBS/Momentos` y lo abre en el editor. Con *Baja prioridad* (activada por defecto) el análisis no molesta mientras juegas. La app no descarga VODs de Kick: usa grabaciones que ya tengas.

Los proyectos se guardan solos en la carpeta de datos de la app (`editor/projects`). La vista previa usa una copia ligera de 540p y la exportación usa siempre el vídeo original.

### Memes y sonidos (biblioteca)

Sección *Memes y sonidos*: suelta archivos, carpetas o packs ZIP (o usa *Archivos* / *Carpeta*) y quedan catalogados en un índice SQLite local (`userData/editor/library`).

- **Tipos:** sonidos y música (MP3, WAV, OGG, FLAC, M4A, Opus), imágenes (PNG, JPG, WebP), GIFs y vídeos cortos. El tipo se decide por el contenido real (primeros bytes + ffprobe), no por la extensión; lo sospechoso se rechaza y se explica por qué. Máx. 200 MB por archivo, 15 min de audio, 60 s de animación.
- **Al importar:** el audio se normaliza con `loudnorm` de ffmpeg en dos pasadas (−16 LUFS, pico −1,5 dBTP) y se dibuja su forma de onda; los GIF y vídeos se convierten a WebM VP9 con transparencia; se crean miniaturas. Los repetidos (mismo hash SHA-256) no se duplican.
- **Organizar:** categorías (Risas, Sorpresa, Fallo/Error, Épico, Susto, Aplausos, Transiciones, Reacciones, Stickers…), etiquetas editables, favoritos, recientes, búsqueda por texto (Ctrl/Cmd+F) y filtro *Solo libres*. Al pasar el ratón, los sonidos suenan y los GIF se animan.
- **Packs:** *Exportar lo mostrado como pack* guarda un ZIP con `manifest.json` (nombre, categoría, etiquetas, licencia, atribución). Al importarlo en otra app se recuperan esos datos. El lector de ZIP rechaza rutas con `..`, absolutas, enlaces simbólicos, cifrado y bombas de compresión.
- **Contenido de arranque:** 6 sonidos (whoosh, pop, ding, bass drop, error, golpe de susto) y 2 stickers (flecha, círculo de resalte) generados por la propia app con ffmpeg: licencia libre. No se incluye ni se descarga material con derechos.
- **Enlace directo:** pega la URL de un audio, imagen, GIF o vídeo. Sólo http/https, máx. 100 MB, y se bloquean `localhost`, redes privadas, enlace local y metadatos de la nube (anti-SSRF: se comprueban todas las IP del DNS y cada redirección). No hay scrapers de sitios concretos.
- **Fuentes en línea (opcionales):** sólo aparecen si arrancas la app con la clave en una variable de entorno:
  - `FREESOUND_API_KEY` → Freesound, filtrado a CC0 (`filter=license:"Creative Commons 0"`); se guarda autor y licencia. La API de Freesound es gratuita sólo para uso no comercial.
  - `GIPHY_API_KEY` → GIPHY (se muestra "Powered By GIPHY"); sus GIFs se importan como *derechos sin verificar*.
  - Tenor no está: Google cerró su API a terceros el 30/06/2026.
- **Licencias:** cada recurso tiene un estado (verde *Libre*, amarillo *Atribución* con su texto, naranja *Derechos sin verificar*), editable con notas. La app no bloquea nada por copyright: la primera vez que importas material sin licencia declarada aparece un aviso que hay que aceptar (se guarda la fecha y la versión del texto).

#### Memes y sonidos en el editor

Panel *Memes y sonidos* a la izquierda del editor: clic para insertar en el cabezal, arrastrar al vídeo (se coloca donde lo sueltas) o a la línea de tiempo, y teclas **1–9** para los 9 favoritos, también mientras se reproduce. Todo queda como capas normales:

- **Memes y stickers** (pista propia): posición, escala, rotación, opacidad, duración, fundidos y velocidad (GIF/vídeo). Animaciones de entrada y salida: *Pop*, *Deslizar*, *Vibrar* y *Rebote*. La vista previa y el render usan las mismas fórmulas (`stickers.ts`).
- **Sonidos:** volumen, fundido de entrada y salida y velocidad (0,5–2×, sin cambiar el tono). *Bajar el juego con los efectos de sonido* aplica ducking con `sidechaincompress`. La mezcla termina en un limitador (`alimiter`) para que nunca sature.
- **Efectos rápidos:** zoom de impacto, flash, vibración, glitch, viñeta, desenfoque, congelar fotograma, cámara lenta y speed ramp.
- **Combos de un clic:** *Fail* (congela 1,2 s + sonido de error + texto "FAIL") y *Épico* (zoom + flash + bass drop). Luego se edita o borra cada pieza.
- Los recursos con *derechos sin verificar* piden el aviso de riesgo antes de insertarse (si no se ha aceptado ya).

Limitaciones: los emojis no se dibujan en los textos (usa stickers de imagen); los textos tienen un único estilo (color, tamaño y contorno); el ducking por efectos de sonido no se oye en la vista previa, sólo en el MP4.

#### Auto-editar

Botón **Auto-editar** encima del editor, con intensidad *Poco*, *Normal* o *Mucho*. En un clic:

1. aplica una plantilla (*Cámara circular* si marcaste la cámara; si no, *Desenfoque*);
2. genera los subtítulos con la palabra activa resaltada (faster-whisper en local, si está instalado; si el proyecto ya tiene subtítulos, los reutiliza);
3. busca momentos clave: picos de volumen del audio montado (dB por encima de la mediana de unos 10 s) y palabras o frases de la transcripción ("no puede ser", "jajaja", "gg"…);
4. en cada uno pone efectos y un sonido de la categoría indicada de la biblioteca (por defecto sólo sonidos con licencia *Libre*).

Todo queda como capas normales y se deshace con un solo Cmd/Ctrl+Z. Las reglas son locales, sin IA externa, y están en `autoedit-rules.json` (botón *Reglas (JSON)*; carpeta de datos de la app → `editor`). Si el JSON tiene un error, la app lo explica y usa las reglas de serie. Campos: `plantilla` (`auto`, id/nombre de plantilla o `ninguna`), `subtitulos` (`activar`, `estilo`, `modelo`, `idioma`), `soloLibres`, `volumenSonidos`, `intensidades.{poco,normal,mucho}` (`momentosPorMinuto`, `separacionMinMs`, `umbralDb`, `fuerza`), `picos[]` (`minDb`, `efectos[]` con `tipo` e `intensidad`, `sonido` = categoría) y `palabras[]` (`palabras`, `efectos`, `sonido`).

#### Derechos de autor: avisos, no bloqueos

- Cada recurso lleva su estado: verde *Libre*, amarillo *Atribución*, naranja *Derechos sin verificar*. Filtro *Solo libres* en la biblioteca y en el panel del editor.
- La primera vez que importas o insertas material *sin verificar* aparece un aviso de riesgo; si cancelas, no se importa ni se inserta nada. Se guarda la fecha y la versión del texto.
- Al exportar, si el vídeo usa material sin verificar: "Este video usa N elementos con derechos no verificados", con la lista y tres opciones: *Exportar de todos modos*, *Exportar sin esos elementos* (un MP4 aparte, "… sin elementos sin verificar"; el proyecto no cambia) y *Cancelar*. Se mira el estado actual en la biblioteca, así que si marcas un recurso como *Libre* deja de avisar.
- En *Ajustes → Derechos de autor*: *Avisar siempre*, *Avisar una vez* (la primera exportación de cada proyecto en la sesión) o *No avisar*.
- Los archivos propios añadidos con *Efecto de sonido* / *Música* (fuera de la biblioteca) no entran en el aviso.

### Plugins

El catálogo (`resources/plugins-catalog.json`) se genera con `node scripts/update-catalog.mjs`, que consulta las releases de GitHub y guarda versión, URL y sha256. Solo se descargan archivos de GitHub y se comprueba el sha256 antes de instalar. En Mac se quita la cuarentena de Gatekeeper al plugin instalado. Antes de instalar o actualizar se guarda la versión anterior para poder deshacer. Si OBS está abierto, el botón pasa a *Cerrar OBS e instalar*: la app cierra OBS de forma normal (en Mac con AppleScript, que la primera vez pide permiso; en Windows con `taskkill` sin forzar), instala y vuelve a abrirlo. Nunca lo hace en directo ni grabando. Cada plugin indica si se recomienda para esta PC: en la PC de juego sólo DistroAV; en la Mac, los que ayudan a montar y emitir.

### Configurar mis dos OBS (Inicio)

Un clic en la Mac emparejada:

1. **PC de juego:** captura el juego, el audio del escritorio y tu micro, y lo envía por NDI o SRT. No codifica la emisión, así gana FPS.
2. **Mac:** crea las escenas *Iniciando*, *Ya volvemos* y *Fin* (la escena *Juego* sale del paso 1), aplica la voz elegida al micro de la PC de juego, deja el perfil de Kick (hasta 1080p60 a 8000 kbps) y un fundido de 300 ms.

Cada paso dice si quedó listo o qué falta (por ejemplo, la URL y la clave de Kick). Antes del primer cambio se guarda una copia de seguridad de OBS.

- **Micrófono:** en *Escenas y audio* eliges de qué PC sale (por defecto, la de juego). El micro va en la escena que se envía, así llega a la Mac junto con el juego. El preset **Voz suave (ASMR)** usa rnnoise, un expansor 2:1 (no corta susurros), un ecualizador cálido (+2 graves, −1 medios, +3 agudos), un compresor suave 3:1 con +6 dB y un limitador a −3 dB.
- **Imágenes de las escenas:** en *Escenas y audio → Imágenes de las escenas* eliges un PNG, JPG, WebP o GIF para cada escena. En *Iniciando*, *Ya volvemos* y *Fin* cubre todo el lienzo; en *Juego* se pone encima como marco (usa un PNG con el centro transparente). La imagen se copia a la app y el título de texto se oculta.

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
npm run dist:mac   # .dmg universal en release/
npm run dist:win   # instalador .exe x64 en release/ (también se puede generar desde Mac)
```

El workflow `.github/workflows/build.yml` genera los ejecutables en GitHub Actions al publicar una etiqueta `v*` (o a mano con *Run workflow*) y los adjunta a la Release: `.dmg` y `.zip` de Mac, instalador `-setup.exe` y `.zip` de Windows, cada uno con su `.sha256`.

### Publicar una versión

1. Sube la versión en `package.json` (única fuente de la versión; se ve en la barra lateral y en *Ajustes → Actualizaciones*): `npm version 0.11.0 --no-git-tag-version`.
2. Commit y etiqueta: `git commit -am "Versión 0.11.0"`, `git tag v0.11.0`, `git push origin main v0.11.0`.
3. GitHub Actions construye, pasa los tests y publica la Release con los archivos. Escribe las notas de la Release: son el "Ver cambios" de la app.
4. Para una beta, usa una etiqueta como `v0.11.0-beta.1` y marca la Release como *pre-release*: sólo la reciben quienes activen *Canal beta*.

### Auto-actualización

- La app consulta `GET /repos/{owner}/{repo}/releases/latest` de la API REST de GitHub (con el canal beta, `GET /repos/{owner}/{repo}/releases`) al arrancar y cada 6 horas, con `If-None-Match` (ETag). Sin conexión, no dice nada y lo vuelve a intentar más tarde. Las versiones se comparan con semver real.
- Modos en *Ajustes → Actualizaciones*: **Automático** (descarga y se instala cuando no hay exportaciones, transcripciones, análisis ni importaciones en curso), **Preguntar** (por defecto: aviso "Hay una versión nueva" con *Actualizar ahora*, *Más tarde* y *Ver cambios*) y **Desactivado**. Botón *Buscar actualizaciones*.
- Descarga el `.zip` de tu sistema sólo por HTTPS, comprueba su SHA-256 con el `.sha256` de la Release (si no coincide, lo borra y avisa) y lo extrae con el lector de ZIP propio (rechaza `..`, rutas absolutas y enlaces que salgan de la carpeta; conserva permisos, enlaces internos del `.app` y carpetas vacías).
- Para instalar, un script aparte (`resources/updater/apply.sh` en Mac, `apply.ps1` en Windows) espera a que la app se cierre, guarda una copia de la versión actual, pone la nueva y la abre. Si la nueva no arranca en 90 s, vuelve a la copia y la app lo avisa. Se guardan las 2 últimas copias en la carpeta de datos (`updates/backups`). Los datos de usuario no se tocan: viven fuera de la app (`~/Library/Application Support/OBS Companion`, `%APPDATA%\OBS Companion`).
- Repositorio: `TVALEJO/Moonly-OBS` por defecto; se cambia en *Ajustes* o en `updates/update.json` (`repo`, `mode`, `beta`, `intervalHours`). Si el repositorio es privado, el token va en la variable de entorno `OC_GITHUB_TOKEN` o en *Ajustes* (se guarda cifrado en el llavero del sistema), nunca en el código. Sin token hay 60 consultas por hora e IP; con token, 5.000.
- Desde un clon de git (`npm run dev`), *Actualizar el código* hace `git pull --ff-only`; si hay cambios locales no hace nada y lo explica. Si cambian las dependencias, pide `npm install`.
- Limitaciones: la app tiene que estar en una carpeta en la que puedas escribir (en Mac, normalmente `/Applications`; si no, descarga el `.dmg`). En Windows el instalador queda registrado con la versión original en *Aplicaciones instaladas*. La versión 0.9.0 no tiene el actualizador: hay que instalar a mano la primera versión que lo trae.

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
| El atajo de clip no hace nada | Si el replay buffer estaba apagado, el primer atajo lo enciende (ese clip puede salir corto o vacío); el asistente lo deja encendido. Si otro programa usa el atajo, elige otro en *Clips*. |
| “Límite de cuota” de Google | La subida se reintenta sola más tarde; si tienes prisa, sube a Drive. |
| Un plugin no carga | En *Plugins*, pulsa *Deshacer*. Si OBS no arranca, restaura una copia en *Ajustes → Copias de seguridad*. |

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
