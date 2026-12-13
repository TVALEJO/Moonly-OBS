# Pendiente y limitaciones

## Fases

- [x] **Fase 1:** streaming PC a PC (NDI/SRT, descubrimiento, emparejamiento, test de red).
- [x] **Fase 2:** asistente Transmitir/Grabar + presets de calidad + plataforma/stream key.
- [x] **Fase 3:** clips (replay buffer, carpeta “Clips OBS”) + subida a Google Drive/YouTube.
- [x] **Fase 4:** plantillas de escenas, micrófono guiado, transiciones, backups.
- [x] **Fase 5:** gestor de plugins con catálogo verificado.
- [x] **Fase 6:** pantalla principal final, empaquetado .dmg universal y .exe, CI.
- [x] **Editor, Fase 1:** editor base (proyecto JSON, proxy, plantillas, línea de tiempo, deshacer/rehacer, export MP4).
- [x] **Editor, Fase 2:** subtítulos con faster-whisper (palabra a palabra), estilos, edición y ASS/libass con fuentes OFL.
- [x] **Editor, Fase 3:** momentos automáticos en grabaciones largas (picos de audio, cambios de escena, palabras clave; chat no disponible en Kick).
- [x] **Editor, Fase 4:** detección de cámara con OpenCV, efectos (zoom, flash, vibración), ducking de la música, exportación por lotes con presets.
- [x] **Mejora 2, Fase 5:** biblioteca unificada de memes y sonidos (SQLite, importación con validación, loudnorm, WebM con alfa, packs, enlace con anti-SSRF, Freesound/GIPHY opcionales).
- [x] **Mejora 2, Fase 6:** memes y sonidos en el editor (panel, teclas 1–9, stickers animados, fundidos, velocidad, congelar, cámara lenta, speed ramp, glitch/viñeta/desenfoque, combos Fail/Épico, limitador y ducking por efectos).
- [x] **Mejora 2, Fase 7:** Auto-editar (plantilla + subtítulos con palabra activa + efectos/sonidos en momentos clave), intensidad Poco/Normal/Mucho, reglas en `autoedit-rules.json`.
- [x] **Derechos de autor:** aviso al importar/insertar, resumen al exportar con "Exportar sin esos elementos", ajuste Avisar siempre / una vez / No avisar.
- [x] **Auto-actualización** desde GitHub Releases (ETag, semver, canal beta, SHA-256, auxiliar con copia de seguridad y vuelta atrás, git pull --ff-only).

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

## Editor de clips (Fase 1)

**Verificado:**
- 17 tests: geometría con fixtures calculadas a mano, plan de render, validación y seguridad, línea de tiempo, deshacer/rehacer, imán y Range.
- 4 tests de render real con ffmpeg 9.0.2 sobre un vídeo sintético (lavfi). Comprueban con ffprobe que sale 1080×1920 y con la duración de la línea de tiempo. Comparan más de 500 píxeles del MP4 con lo que dice la geometría de la vista previa. Incluyen el flujo abrir → plantilla → editar → deshacer → cerrar y reabrir → exportar.
- En la app real, manejada por CDP: plantilla *Cámara circular*, un texto y exportación desde la interfaz. La captura de la vista previa y el fotograma del MP4 en el mismo instante coinciden en posición, círculo, texto y desenfoque. Los colores de la captura difieren solo porque se toma en el espacio de color de la pantalla (Display P3).

**Limitaciones:**
- Los textos son de una sola línea y usan Arial Black del sistema. En Linux, o si falta la fuente, no se exportan (la app lo avisa).
- El desenfoque de la vista previa (gaussiano del canvas) aproxima el `boxblur` de dos pasadas de ffmpeg; no es idéntico píxel a píxel.
- Las zonas seguras son una guía aproximada, no las medidas oficiales de cada red.
- Las pistas *Efectos* y *Subtítulos* existen en el proyecto pero quedan para las fases 2 y 4 del editor.
- El render usa `libx264` si está disponible; si no, VideoToolbox en Mac o Media Foundation en Windows (`h264_mf` no se ha probado en una PC Windows real).
- No se ha probado con clips de OBS en formato `hybrid_mp4` reales ni con VFR. ffprobe y `fps=` deberían cubrirlos.

## Editor de clips (Fase 2: subtítulos)

**Verificado:**
- faster-whisper 1.2.1 + modelo "small" en CPU (Mac, sin GPU): 6 s de voz en español en ≈4,5 s, con palabras y tiempos.
- libass real: en las 4 fuentes la línea base y la altura de mayúsculas coinciden con la vista previa (±2 px), con una carpeta de fuentes llena de caracteres que hay que escapar.
- Flujo completo en tests: voz → palabras → bloques → MP4 con el texto en la franja calculada.
- En la app real (CDP): *Instalar subtítulos* (venv + pip), *Generar*, estilo *Impacto*, exportar. La captura de la vista previa y el fotograma del MP4 coinciden en fuente, cortes, palabra activa, posición y contorno.

**Sin verificar en hardware real:** CUDA en Windows (cuBLAS/cuDNN) y la caída a CPU con una GPU real; la detección de juego a pantalla completa (sólo con tests de la lógica); la instalación con el lanzador `py` de Windows.

**Limitaciones:**
- Si recortas el vídeo después de generar los subtítulos, no se reajustan solos: muévelos o vuelve a generarlos.
- Un bloque tiene como mucho 2 líneas; las palabras muy largas pueden salirse de los lados (igual en la vista previa y en el MP4).
- La primera transcripción descarga el modelo (huggingface.co) y necesita internet.
- El desplazamiento horizontal de las fuentes inclinadas (Bangers) puede variar 2-4 px entre canvas y libass.

## Editor de clips (Fase 3: momentos)

**Verificado:** tests puros de volumen, picos, escenas y palabras clave; ffmpeg real con una grabación sintética de 3 min (dos gritos y una ráfaga de cortes → los 3 momentos, recorte de 30 s en `Clips OBS/Momentos` que se abre en el editor); Whisper real encuentra "no puede ser" e "increíble" en el momento; en la app (CDP) análisis, miniaturas y *Crear clip*.

**Sin verificar:** grabaciones reales de varias horas (tiempo de análisis: dominado por decodificar el vídeo; 4 fps a 160 px); detección de pantalla completa en Windows.

**Limitaciones:**
- Los resultados del análisis viven en memoria: al cerrar la app hay que volver a analizar.
- Las risas o gritos sólo se detectan por volumen: una partida siempre ruidosa da pocos picos.
- Las palabras clave son fijas (lista en `src/shared/editor/moments.ts`).
- No hay señal de chat (ver DECISIONES #41).

## Editor de clips (Fase 4: efectos, cámara, ducking, lotes)

**Verificado:** las expresiones de ffmpeg de los efectos dan lo mismo que la vista previa; render real con zoom (borde del cuadrado donde lo predice la vista previa), flash y vibración; ducking real (la música baja más de 8 dB con el clip sonando y vuelve); OpenCV 4.14 real sobre un vídeo sin caras (→ sin propuesta); lote real de 2 proyectos × 2 plataformas; en la app (CDP): botón Efecto, zoom y flash en la vista previa, instalación de OpenCV desde la interfaz, *Detectar cámara* y lote de 2 proyectos × 3 plataformas.

**Sin verificar:** detección de una cara real (no hay vídeos con caras en el equipo de pruebas; hay un test opcional con `OC_TEST_FACE_VIDEO=<vídeo con tu cámara>`); instalación de OpenCV en Windows.

**Limitaciones:**
- El detector Haar sólo ve caras de frente; con la cara de perfil o con poca luz puede no encontrarla (entonces se marca a mano).
- La vista previa no reproduce el ducking (sólo el MP4).
- El zoom siempre es al centro del lienzo.

**Corregido de paso:** al cerrar la app mientras se preparaba la vista previa, el proyecto se quedaba en "Preparando vista previa…" para siempre (ahora se rehace al abrirlo); la conexión entre PCs ya no cambia una IP que funciona por la de un puente de máquina virtual.

## Mejora 2, Fase 5: biblioteca de memes y sonidos

**Verificado:** criterio de aceptación con ffmpeg real (carpeta con 50 sonidos de volúmenes muy distintos y 20 GIFs animados con transparencia → 70 catalogados, 2 archivos falsos rechazados, categorías y búsqueda, sonoridad medida −16 ±1,6 LUFS, transparencia conservada en el WebM); no duplica; pack exportado e importado en otra biblioteca con sus datos; enlace directo y anti-SSRF (localhost, redes privadas, IP de metadatos, DNS mixto, redirecciones, tamaño); Freesound y GIPHY contra un servidor falso con el formato documentado; ZIP con `..`, rutas absolutas, enlaces simbólicos, CRC malo y bombas. En la app (CDP): contenido de arranque, aviso de derechos, importación y búsqueda.

**Sin verificar:** Freesound y GIPHY reales (no hay claves en este equipo); arrastrar y soltar desde el Finder/Explorador (se usa `webUtils.getPathForFile`, documentado en Electron); Windows.

**Limitaciones:**
- La normalización cambia el archivo guardado en la biblioteca (el original no se toca, pero tampoco se guarda).
- Las fuentes en línea sólo aparecen si la app se arranca con la variable de entorno.


## Mejora 2, Fase 6: memes y sonidos en el editor

**Verificado:** criterio de aceptación con ffmpeg real (un meme y un sonido sobre un clip: la posición del sticker en el MP4 coincide con la de la vista previa al píxel ±2 en varios instantes de la animación, el audio pasa por el limitador y el pico queda bajo −0,3 dBFS); WebM con transparencia girado y semitransparente; congelar + cámara lenta (duración y fotogramas idénticos); viñeta frente a la fórmula de la vista previa; expresiones de animación evaluadas en JS contra la vista previa. En la app (CDP): panel, insertar sticker y sonido, efectos rápidos, combos, inspector del sticker.

**Sin verificar:** arrastrar desde el panel con el ratón real (probado por código, el soltar usa `dataTransfer`); Windows.

**Limitaciones:** emojis en textos no (usa stickers); un estilo de texto; el ducking por efectos sólo se oye al exportar; el glitch de la vista previa no imita el ruido.

## Mejora 2, Fase 7: Auto-editar

**Verificado:** reglas (de serie válidas, errores explicados, valores limitados), momentos por picos y por palabras/frases, Poco < Normal < Mucho con separación mínima, aplicación como capas válidas (plantilla, subtítulos en modo palabra activa, efectos, sonidos alternados), y con ffmpeg real el golpe de un clip se encuentra a ±0,4 s. En la app (CDP): botón, intensidad y resumen.

**Nota:** el texto de la especificación de esta fase llegó cortado tras "Reglas locales, sin IA externa, y editables en un JSON"; el resto se ha decidido aquí (ver DECISIONES #61).

**Sin verificar:** con voz real y faster-whisper dentro de la app (la transcripción en sí ya se probó en la fase 2 del editor).

## Derechos de autor (avisos)

**Verificado:** el aviso se muestra y se recuerda (y vuelve si cambia la versión del texto); cancelar no inserta; el resumen lista justo los elementos sin verificar y sigue el estado actual de la biblioteca; con ffmpeg real, "sin esos elementos" sale sin el sticker (píxel medido) y el proyecto guardado no cambia; anti-SSRF. En la app (CDP): el diálogo al exportar, cancelar no lanza la exportación y el ajuste aparece en Ajustes.

## Auto-actualización

**Verificado (Mac):** semver; sin internet (silencio al comprobar solo, aviso si lo pide la persona); ETag con 304; checksum inválido descartado; ZIP con `..`, rutas absolutas o enlaces hacia fuera rechazado; con un trabajo en curso espera y aplica al terminar; flujo completo con una release falsa servida en local y el auxiliar `apply.sh` real (copia, cambio, relanzar, salud); vuelta atrás si la nueva no arranca; datos de usuario intactos; 2 copias; `git pull --ff-only` con y sin cambios locales. El `.zip` real de electron-builder se extrae idéntico y con firma válida.

**Sin verificar:** `apply.ps1` en Windows (no hay Windows aquí); una actualización real entre dos Releases publicadas (la primera versión con actualizador es la 0.10.0, así que la prueba real será de 0.10.0 a la siguiente).
