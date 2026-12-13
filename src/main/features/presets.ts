import type { Goal, Platform, PresetSummary, Quality } from '@shared/features'
import type { HwEncoder } from '@shared/types'
import type { ObsRequest } from '../obs/controller'
import { SIMPLE_ENCODER_VALUE } from '../roles/transport'

/**
 * Presets del asistente (Fase 2). Todo es PURO: devuelve peticiones obs-websocket v5.
 *
 * Fuentes verificadas (OBS 33.0.3):
 *  - frontend/utility/SimpleOutput.cpp: [SimpleOutput] StreamEncoder, RecEncoder, VBitrate, ABitrate,
 *    RecQuality ("Stream" | "Small" | "HQ" | "Lossless"), RecFormat2 ("hybrid_mp4"…), RecRB, RecRBTime,
 *    RecRBSize, RecRBPrefix, FilePath. El tipo de encoder se elige al crear las salidas, por eso tras
 *    cambiarlo recargamos el perfil (ver core.applyPreset).
 *  - plugins/rtmp-services/data/services.json: Twitch máx. 6000 kbps vídeo / 320 audio, sólo H.264;
 *    "YouTube - RTMPS" máx. 51000 / 160. rtmp-common.c acepta server "auto" para Twitch.
 *  - Kick no está en services.json; su ayuda (help.kick.com/en/articles/7066931) indica servicio
 *    "Personalizado" con la URL y la clave de Canal → Stream URL and Key, H.264 CBR 1000–8000 kbps,
 *    máx. 1920×1080 a 60 fps, fotograma clave 2 s, audio estéreo a 48 kHz.
 *  - YouTube (support.google.com/youtube/answer/2853702): H.264 1080p60 mín. 6 / rec. 17 Mbps,
 *    1080p30 5/14, 720p60 3/8, 720p30 3/8; keyframe 2 s; audio 128 kbps estéreo.
 */

export const COMPANION_PROFILE = 'OBS Companion'

export const PLATFORM_LABEL: Record<Platform, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
  kick: 'Kick',
  custom_rtmp: 'Servidor RTMP propio',
  custom_srt: 'Servidor SRT propio'
}

interface VideoSpec {
  width: number
  height: number
  fps: number
}

const STREAM_VIDEO: Record<Quality, VideoSpec> = {
  alta: { width: 1920, height: 1080, fps: 60 },
  media: { width: 1280, height: 720, fps: 60 },
  baja: { width: 1280, height: 720, fps: 30 }
}

const RECORD_VIDEO: Record<Quality, VideoSpec> = {
  alta: { width: 1920, height: 1080, fps: 60 },
  media: { width: 1920, height: 1080, fps: 30 },
  baja: { width: 1280, height: 720, fps: 30 }
}

/** kbps de vídeo por plataforma y calidad (dentro de los límites verificados arriba). */
const STREAM_KBPS: Record<Platform, Record<Quality, number>> = {
  twitch: { alta: 6000, media: 4500, baja: 3000 },
  youtube: { alta: 12000, media: 6500, baja: 4000 },
  kick: { alta: 8000, media: 6000, baja: 3500 },
  custom_rtmp: { alta: 8000, media: 5000, baja: 3000 },
  custom_srt: { alta: 8000, media: 5000, baja: 3000 }
}

const AUDIO_KBPS: Record<Quality, number> = { alta: 160, media: 160, baja: 128 }

const RECORD_QUALITY: Record<Quality, 'HQ' | 'Small'> = { alta: 'HQ', media: 'Small', baja: 'Small' }

export const ENCODER_LABEL: Record<HwEncoder, string> = {
  nvenc: 'NVIDIA NVENC (H.264)',
  amd: 'AMD AMF (H.264)',
  qsv: 'Intel Quick Sync (H.264)',
  apple_h264: 'Apple VideoToolbox (H.264)',
  x264: 'x264 (por CPU)'
}

export interface PresetInput {
  goal: Goal
  quality: Quality
  platform: Platform | null
  encoder: HwEncoder
  replaySeconds: number
  /** Carpeta donde OBS guarda grabaciones y repeticiones (luego movemos los clips). */
  recordDir: string
  /** Lienzo actual de OBS; si es más pequeño que la salida, usamos la salida como lienzo. */
  baseWidth?: number
  baseHeight?: number
}

export interface PresetPlan {
  summary: PresetSummary
  /** [categoría, parámetro, valor] para SetProfileParameter. */
  profileParams: [string, string, string][]
  video: ObsRequest
}

export function buildPreset(input: PresetInput): PresetPlan {
  const { goal, quality, encoder } = input
  if (goal === 'stream' && !input.platform) throw new Error('Falta la plataforma')
  const v = goal === 'stream' ? STREAM_VIDEO[quality] : RECORD_VIDEO[quality]
  const platform = goal === 'stream' ? input.platform! : null
  const videoKbps = platform ? STREAM_KBPS[platform][quality] : null
  const audioKbps = AUDIO_KBPS[quality]
  const enc = SIMPLE_ENCODER_VALUE[encoder]
  const replaySeconds = Math.max(5, Math.min(600, Math.round(input.replaySeconds)))
  // Tamaño máximo del búfer: ~2x el bitrate esperado durante el tiempo pedido (mín. 512 MB).
  const rbKbps = videoKbps ?? (quality === 'alta' ? 40000 : 20000)
  const rbSizeMb = Math.max(512, Math.ceil(((rbKbps + audioKbps) * replaySeconds * 2) / 8 / 1000))

  const recQuality = goal === 'stream' ? 'Stream' : RECORD_QUALITY[quality]
  const params: [string, string, string][] = [
    ['Output', 'Mode', 'Simple'],
    ['SimpleOutput', 'StreamEncoder', enc],
    ['SimpleOutput', 'RecEncoder', enc],
    ['SimpleOutput', 'ABitrate', String(audioKbps)],
    ['SimpleOutput', 'RecQuality', recQuality],
    ['SimpleOutput', 'RecFormat2', 'hybrid_mp4'],
    ['SimpleOutput', 'FilePath', input.recordDir],
    ['SimpleOutput', 'RecRB', 'true'],
    ['SimpleOutput', 'RecRBTime', String(replaySeconds)],
    ['SimpleOutput', 'RecRBSize', String(rbSizeMb)],
    ['SimpleOutput', 'RecRBPrefix', 'Clip'],
    ['Output', 'Reconnect', 'true'],
    ['Output', 'RetryDelay', '2'],
    ['Output', 'MaxRetries', '25']
  ]
  if (videoKbps) params.push(['SimpleOutput', 'VBitrate', String(videoKbps)])
  // Twitch no admite HEVC/AV1 (services.json): forzamos H.264 aunque haya encoder más moderno.

  const baseWidth = Math.max(input.baseWidth ?? 0, v.width)
  const baseHeight = Math.max(input.baseHeight ?? 0, v.height)
  const video: ObsRequest = {
    requestType: 'SetVideoSettings',
    requestData: { fpsNumerator: v.fps, fpsDenominator: 1, baseWidth, baseHeight, outputWidth: v.width, outputHeight: v.height }
  }

  const notes: string[] = []
  if (encoder === 'x264') notes.push('No detecté encoder por hardware: se usará x264, que carga más la CPU.')
  if (platform === 'twitch' && quality === 'alta') notes.push('Twitch limita a 6000 kbps; 1080p60 puede verse algo blando en juegos muy rápidos.')
  if (platform === 'kick') notes.push('Kick admite como máximo 8000 kbps, 1080p a 60 fps y sólo H.264; se emite con bitrate constante (CBR).')
  if (platform === 'youtube') notes.push('YouTube recomienda hasta 17 Mbps en 1080p60; usamos 12 Mbps para no saturar subidas domésticas.')
  if (platform?.startsWith('custom')) notes.push('Servidor propio: revisa que tu servidor acepte este bitrate.')
  if (goal === 'record') notes.push(quality === 'alta' ? 'Grabación de alta calidad: los archivos ocupan bastante (varios GB por hora).' : 'Grabación equilibrada entre tamaño y calidad.')
  notes.push(`Repetición instantánea: últimos ${replaySeconds} s listos para guardar como clip.`)

  return {
    summary: {
      goal,
      quality,
      platform,
      width: v.width,
      height: v.height,
      fps: v.fps,
      videoKbps,
      audioKbps,
      keyframeSec: 2,
      encoderLabel: ENCODER_LABEL[encoder],
      recordFormat: 'MP4 híbrido',
      recordQuality: goal === 'record' ? (recQuality === 'HQ' ? 'Alta (archivos grandes)' : 'Equilibrada') : 'Igual que la emisión',
      replaySeconds,
      notes
    },
    profileParams: params,
    video
  }
}

export function profileParamRequests(p: PresetPlan): ObsRequest[] {
  return p.profileParams.map(([parameterCategory, parameterName, parameterValue]) => ({
    requestType: 'SetProfileParameter',
    requestData: { parameterCategory, parameterName, parameterValue }
  }))
}

/** Petición SetStreamServiceSettings para la plataforma. La clave nunca se registra en logs (redact). */
export function streamServiceRequest(platform: Platform, key: string, server: string | null): ObsRequest {
  if (platform === 'twitch')
    return { requestType: 'SetStreamServiceSettings', requestData: { streamServiceType: 'rtmp_common', streamServiceSettings: { service: 'Twitch', server: 'auto', key } } }
  if (platform === 'youtube')
    return {
      requestType: 'SetStreamServiceSettings',
      requestData: { streamServiceType: 'rtmp_common', streamServiceSettings: { service: 'YouTube - RTMPS', server: 'rtmps://a.rtmps.youtube.com:443/live2', key } }
    }
  if (!server) throw new Error('Falta la URL del servidor')
  // Kick: servicio personalizado con la URL de su panel (rtmps://…/app), según su ayuda oficial.
  if (platform === 'kick')
    return { requestType: 'SetStreamServiceSettings', requestData: { streamServiceType: 'rtmp_custom', streamServiceSettings: { server, key, use_auth: false } } }
  // rtmp_custom acepta también srt:// (OBS 29.1+); en SRT la "clave" suele ir en la URL (streamid/passphrase).
  return { requestType: 'SetStreamServiceSettings', requestData: { streamServiceType: 'rtmp_custom', streamServiceSettings: { server, key, use_auth: false } } }
}

/** Dónde se consigue la clave de emisión (para el popup). */
export const STREAM_KEY_HELP: Record<Platform, { url: string | null; text: string }> = {
  twitch: { url: 'https://dashboard.twitch.tv/settings/stream', text: 'Panel de creador de Twitch → Configuración → Transmisión → Clave de transmisión principal.' },
  youtube: { url: 'https://studio.youtube.com/channel/UC/livestreaming', text: 'YouTube Studio → Emitir en directo → Clave de emisión.' },
  kick: { url: 'https://dashboard.kick.com/stream', text: 'Panel de creador de Kick → Canal → Stream URL and Key. Copia las dos: la URL del servidor y la clave.' },
  custom_rtmp: { url: null, text: 'Usa la URL rtmp:// o rtmps:// y la clave que te dio tu servidor.' },
  custom_srt: { url: null, text: 'Usa la URL srt:// completa que te dio tu servidor (con streamid si lo pide). La clave puede quedar vacía.' }
}

export function secretNameForKey(platform: Platform): `stream.key.${Platform}` {
  return `stream.key.${platform}` as const
}
