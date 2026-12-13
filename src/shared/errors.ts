/**
 * Errores de la app con mensaje para el usuario en español.
 * `detail` es técnico (va al log); `message` es lo que ve el usuario.
 */
export type ErrorCode =
  | 'OBS_NOT_INSTALLED'
  | 'OBS_NOT_RUNNING'
  | 'OBS_RUNNING_CONFIG_LOCKED'
  | 'OBS_AUTH_FAILED'
  | 'OBS_CONNECTION_LOST'
  | 'OBS_REQUEST_FAILED'
  | 'OBS_PLUGIN_MISSING'
  | 'NDI_SOURCE_NOT_FOUND'
  | 'PEER_UNREACHABLE'
  | 'PEER_NOT_PAIRED'
  | 'PEER_BAD_CODE'
  | 'PEER_PAIRING_CLOSED'
  | 'PEER_AUTH_FAILED'
  | 'NETTEST_FAILED'
  | 'SECRETS_UNAVAILABLE'
  | 'INVALID_INPUT'
  | 'OUTPUT_ACTIVE'
  | 'STREAM_KEY_MISSING'
  | 'REPLAY_BUFFER_OFF'
  | 'CLOUD_NOT_CONNECTED'
  | 'CLOUD_CONFIG_MISSING'
  | 'CLOUD_UPLOAD_FAILED'
  | 'CLOUD_QUOTA'
  | 'OAUTH_FAILED'
  | 'RCLONE_MISSING'
  | 'OBS_MUST_BE_CLOSED'
  | 'BACKUP_FAILED'
  | 'TRANSITION_MISSING'
  | 'PLUGIN_DOWNLOAD_FAILED'
  | 'PLUGIN_CHECKSUM'
  | 'PLUGIN_INCOMPATIBLE'
  | 'PLUGIN_INSTALL_FAILED'
  | 'PLUGIN_NO_BACKUP'
  | 'FFMPEG_MISSING'
  | 'FFMPEG_OLD'
  | 'EDITOR_NOT_FOUND'
  | 'EDITOR_INVALID'
  | 'EDITOR_MEDIA'
  | 'EDITOR_BUSY'
  | 'EDITOR_RENDER_FAILED'
  | 'EDITOR_NO_AUDIO'
  | 'WHISPER_NO_PYTHON'
  | 'WHISPER_INSTALL_FAILED'
  | 'WHISPER_NOT_READY'
  | 'WHISPER_FAILED'
  | 'WHISPER_CANCELED'
  | 'VISION_INSTALL_FAILED'
  | 'VISION_NOT_READY'
  | 'VISION_FAILED'
  | 'EDITOR_TOO_LONG'
  | 'LIBRARY_FAILED'
  | 'LIBRARY_NOT_FOUND'
  | 'LIBRARY_REJECTED'
  | 'LIBRARY_URL'
  | 'LIBRARY_ONLINE'
  | 'CONSENT_REQUIRED'
  | 'UPDATE_FAILED'
  | 'UPDATE_BUSY'
  | 'UNKNOWN'

export const USER_MESSAGES: Record<ErrorCode, string> = {
  OBS_NOT_INSTALLED:
    'No encontré OBS Studio en este equipo. Descárgalo desde obsproject.com (la página oficial) y vuelve a abrir la app.',
  OBS_NOT_RUNNING: 'OBS no está abierto. Pulsa "Abrir OBS" y espera unos segundos.',
  OBS_RUNNING_CONFIG_LOCKED:
    'Para activar el control remoto tengo que cambiar la configuración de OBS mientras está cerrado. Cierra OBS y pulsa de nuevo.',
  OBS_AUTH_FAILED:
    'OBS rechazó la contraseña del control remoto (WebSocket). Cierra OBS y pulsa "Preparar OBS" para regenerarla.',
  OBS_CONNECTION_LOST: 'Se perdió la conexión con OBS. Intentaré reconectar automáticamente.',
  OBS_REQUEST_FAILED: 'OBS no pudo completar la acción. Revisa el detalle en los registros.',
  OBS_PLUGIN_MISSING:
    'Falta un plugin de OBS necesario para esta función. Para NDI instala DistroAV y el NDI Runtime 6.3 o superior en ESTA PC, y reinicia OBS.',
  NDI_SOURCE_NOT_FOUND:
    'No veo la señal NDI de la PC de juego. Comprueba que ambas PCs estén en la misma red, que OBS esté abierto en la PC de juego y que el firewall permita NDI.',
  PEER_UNREACHABLE:
    'No puedo comunicarme con la otra PC. Revisa que la app esté abierta allí, que estén en la misma red y que el firewall permita "OBS Companion".',
  PEER_NOT_PAIRED: 'Estas PCs aún no están emparejadas. Introduce el código que aparece en la PC de juego.',
  PEER_BAD_CODE: 'El código de emparejamiento no es correcto. Revisa el que aparece en la PC de juego.',
  PEER_PAIRING_CLOSED:
    'La PC de juego no está esperando emparejamiento. Pulsa "Emparejar" en la PC de juego para mostrar un código nuevo.',
  PEER_AUTH_FAILED: 'La otra PC rechazó la conexión. Vuelve a emparejar las dos PCs.',
  NETTEST_FAILED: 'El test de red no pudo completarse. Revisa la conexión entre las PCs y vuelve a intentarlo.',
  SECRETS_UNAVAILABLE:
    'El llavero del sistema no está disponible, así que no puedo guardar datos sensibles de forma segura.',
  INVALID_INPUT: 'Algún dato introducido no es válido.',
  OUTPUT_ACTIVE: 'Estás emitiendo o grabando. Detén la emisión o la grabación antes de cambiar la configuración.',
  STREAM_KEY_MISSING: 'Falta la clave de emisión de esa plataforma. Pégala en el paso "Plataforma" del asistente.',
  REPLAY_BUFFER_OFF:
    'La repetición instantánea estaba apagada. Ya la encendí: a partir de ahora el botón de clip guarda los últimos segundos.',
  CLOUD_NOT_CONNECTED: 'Tu cuenta en la nube no está conectada. Ve a Clips → Nube y pulsa "Conectar".',
  CLOUD_CONFIG_MISSING:
    'Falta el ID de cliente de Google. Sigue los pasos de Clips → Nube para crear el tuyo (es gratis) y pégalo allí.',
  CLOUD_UPLOAD_FAILED: 'La subida falló. Lo reintentaré automáticamente; si sigue fallando revisa tu conexión a internet.',
  CLOUD_QUOTA:
    'Google rechazó la subida por límite de cuota (YouTube permite pocas subidas al día por proyecto). Se reintentará mañana o usa Google Drive.',
  OAUTH_FAILED: 'No se pudo conectar la cuenta. Vuelve a intentarlo y acepta los permisos en el navegador.',
  RCLONE_MISSING: 'No encontré rclone. Instálalo desde rclone.org y configura un remoto con "rclone config".',
  OBS_MUST_BE_CLOSED: 'Cierra OBS antes de hacer esto (los archivos están en uso mientras OBS está abierto).',
  BACKUP_FAILED: 'No se pudo completar la copia de seguridad. Revisa que haya espacio en disco.',
  TRANSITION_MISSING:
    'OBS no permite crear transiciones Stinger desde fuera. Créala una vez en OBS (Transiciones de escena → + → Stinger) y vuelve a pulsar.',
  PLUGIN_DOWNLOAD_FAILED: 'No se pudo descargar el plugin. Revisa tu conexión a internet.',
  PLUGIN_CHECKSUM: 'El archivo descargado no coincide con la huella del catálogo, así que NO lo instalé (podría estar dañado o manipulado).',
  PLUGIN_INCOMPATIBLE: 'Este plugin no es compatible con tu versión de OBS o con este sistema.',
  PLUGIN_INSTALL_FAILED: 'No se pudo instalar el plugin. Dejé todo como estaba.',
  PLUGIN_NO_BACKUP: 'No hay una versión anterior guardada a la que volver.',
  FFMPEG_MISSING: 'El editor necesita ffmpeg y no lo encuentro. Instálalo (ffmpeg.org) y pulsa "Buscar de nuevo".',
  FFMPEG_OLD: 'Tu ffmpeg es demasiado antiguo para el editor. Instala la versión 7 o posterior.',
  EDITOR_NOT_FOUND: 'No encuentro ese proyecto o clip. Puede que se haya movido o borrado.',
  EDITOR_INVALID: 'El proyecto tiene datos no válidos y no se ha guardado.',
  EDITOR_MEDIA: 'Ese archivo no se puede usar (formato no compatible o demasiado grande).',
  EDITOR_BUSY: 'Ya se está exportando este proyecto. Espera a que termine o cancélalo.',
  EDITOR_RENDER_FAILED: 'La exportación ha fallado. Revisa los registros para más detalle.',
  EDITOR_NO_AUDIO: 'Este clip no tiene audio: no hay nada que transcribir.',
  WHISPER_NO_PYTHON: 'No se encontró Python 3.9 o posterior. Instálalo desde python.org (en Windows marca "Add python.exe to PATH") y pulsa "Buscar de nuevo".',
  WHISPER_INSTALL_FAILED: 'No se pudo instalar faster-whisper. Comprueba la conexión a internet y vuelve a intentarlo; el detalle está en los registros.',
  WHISPER_NOT_READY: 'Los subtítulos automáticos aún no están instalados.',
  WHISPER_FAILED: 'La transcripción ha fallado. Si es la primera vez, comprueba la conexión (hay que descargar el modelo); el detalle está en los registros.',
  WHISPER_CANCELED: 'Transcripción cancelada.',
  VISION_INSTALL_FAILED: 'No se pudo instalar OpenCV. Comprueba la conexión a internet y vuelve a intentarlo; el detalle está en los registros.',
  VISION_NOT_READY: 'La detección de cámara aún no está instalada.',
  EDITOR_TOO_LONG: 'El clip es demasiado largo para las plataformas elegidas.',
  LIBRARY_FAILED: 'La biblioteca no está disponible. El detalle está en los registros.',
  LIBRARY_NOT_FOUND: 'Ese recurso ya no está en la biblioteca.',
  LIBRARY_REJECTED: 'El archivo no se ha importado.',
  LIBRARY_URL: 'No se pudo usar ese enlace.',
  LIBRARY_ONLINE: 'La búsqueda en línea no ha funcionado. Revisa la conexión y la API key.',
  CONSENT_REQUIRED: 'Antes hay que aceptar el aviso sobre material con derechos.',
  UPDATE_FAILED: 'No se pudo actualizar la app. Sigues con la versión actual; el detalle está en los registros.',
  UPDATE_BUSY: 'Hay un render, transcripción o análisis en curso: la actualización espera a que termine.',
  VISION_FAILED: 'No se pudo analizar el vídeo para buscar la cámara. El detalle está en los registros.',
  UNKNOWN: 'Ocurrió un error inesperado. Revisa los registros para más detalle.'
}

export class AppError extends Error {
  readonly code: ErrorCode
  readonly detail?: string
  constructor(code: ErrorCode, detail?: string, userMessage?: string) {
    super(userMessage ?? USER_MESSAGES[code])
    this.name = 'AppError'
    this.code = code
    this.detail = detail
  }
}

export interface SerializedError {
  code: ErrorCode
  message: string
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  return new AppError('UNKNOWN', detail)
}

export function serializeError(err: unknown): SerializedError {
  const e = toAppError(err)
  return { code: e.code, message: e.message }
}
