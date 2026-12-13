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
