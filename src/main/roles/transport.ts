import type { HwEncoder, LinkQuality, TransportRequest } from '@shared/types'
import type { ObsRequest } from '../obs/controller'

/**
 * Planificadores PUROS: devuelven la lista de peticiones obs-websocket v5 para
 * cada rol/transporte. IDs y claves verificados en el código fuente:
 *  - OBS 33.0.3: game_capture{capture_mode:any_fullscreen}, wasapi_output_capture{device_id:default},
 *    ffmpeg_source{is_local_file,input,buffering_mb,hw_decode,...}, SimpleOutput{StreamEncoder,VBitrate,ABitrate}
 *  - DistroAV 6.2.x: ndi_filter{ndi_filter_ndiname}, ndi_source{ndi_source_name,latency,ndi_bw_mode,ndi_sync}
 */

export const NAMES = {
  sendScene: 'Companion - Envío',
  gameCapture: 'Companion - Captura de juego',
  desktopAudio: 'Companion - Audio del escritorio',
  ndiFilter: 'Companion - Salida NDI',
  receiveScene: 'Companion - Juego',
  gameFeed: 'Companion - PC de juego'
} as const

/** Nombre NDI que publica la PC de juego. El receptor lo ve como "HOST (OBS Companion Juego)". */
export const NDI_SENDER_NAME = 'OBS Companion Juego'

export const QUALITY_SPECS: Record<LinkQuality, { width: number; height: number; fps: number }> = {
  '1080p60': { width: 1920, height: 1080, fps: 60 },
  '1080p30': { width: 1920, height: 1080, fps: 30 },
  '720p60': { width: 1280, height: 720, fps: 60 },
  '720p30': { width: 1280, height: 720, fps: 30 }
}

/** Valores de [SimpleOutput] StreamEncoder (OBSBasic.hpp, OBS 33). */
export const SIMPLE_ENCODER_VALUE: Record<HwEncoder, string> = {
  nvenc: 'nvenc',
  amd: 'amd',
  qsv: 'qsv',
  apple_h264: 'apple_h264',
  x264: 'x264'
}

/** Elige encoder por hardware a partir de los nombres de GPU (Windows) o la plataforma. */
export function pickEncoder(platform: NodeJS.Platform, gpuNames: string[]): HwEncoder {
  if (platform === 'darwin') return 'apple_h264'
  const joined = gpuNames.join(' | ').toLowerCase()
  if (/nvidia|geforce|rtx|gtx|quadro/.test(joined)) return 'nvenc'
  if (/amd|radeon/.test(joined)) return 'amd'
  if (/intel/.test(joined)) return 'qsv'
  return 'x264'
}

export function videoSettingsRequest(q: LinkQuality, baseWidth?: number, baseHeight?: number): ObsRequest {
  const s = QUALITY_SPECS[q]
  return {
    requestType: 'SetVideoSettings',
    requestData: {
      fpsNumerator: s.fps,
      fpsDenominator: 1,
      baseWidth: baseWidth ?? s.width,
      baseHeight: baseHeight ?? s.height,
      outputWidth: s.width,
      outputHeight: s.height
    }
  }
}

/** Escena de envío de la PC de juego (captura de juego + audio del escritorio). */
export function planGameScene(): ObsRequest[] {
  return [
    { requestType: 'CreateScene', requestData: { sceneName: NAMES.sendScene }, optional: true },
    {
      requestType: 'CreateInput',
      requestData: {
        sceneName: NAMES.sendScene,
        inputName: NAMES.gameCapture,
        inputKind: 'game_capture',
        inputSettings: { capture_mode: 'any_fullscreen', capture_cursor: false, limit_framerate: false },
        sceneItemEnabled: true
      },
      optional: true
    },
    {
      requestType: 'CreateInput',
      requestData: {
        sceneName: NAMES.sendScene,
        inputName: NAMES.desktopAudio,
        inputKind: 'wasapi_output_capture',
        inputSettings: { device_id: 'default' },
        sceneItemEnabled: true
      },
      optional: true
    },
    { requestType: 'SetCurrentProgramScene', requestData: { sceneName: NAMES.sendScene } }
  ]
}

/** PC de juego por NDI: sin codificar vídeo; DistroAV publica la escena por la red. */
export function planGameNdi(req: TransportRequest): ObsRequest[] {
  return [
    { requestType: 'StopStream', optional: true },
    videoSettingsRequest(req.linkQuality),
    ...planGameScene(),
    // Si ya existía lo quitamos para aplicar ajustes limpios.
    { requestType: 'RemoveSourceFilter', requestData: { sourceName: NAMES.sendScene, filterName: NAMES.ndiFilter }, optional: true },
    {
      requestType: 'CreateSourceFilter',
      requestData: {
        sourceName: NAMES.sendScene,
        filterName: NAMES.ndiFilter,
        filterKind: 'ndi_filter',
        filterSettings: { ndi_filter_ndiname: NDI_SENDER_NAME, ndi_filter_ndigroups: '' }
      }
    }
  ]
}

/** URL SRT en modo caller (la PC de juego llama a la Mac). latency en microsegundos (semántica libsrt/FFmpeg). */
export function srtCallerUrl(host: string, port: number, latencyMs: number): string {
  return `srt://${host}:${port}?mode=caller&latency=${latencyMs * 1000}&pkt_size=1316`
}

export function srtListenerUrl(port: number, latencyMs: number): string {
  return `srt://0.0.0.0:${port}?mode=listener&latency=${latencyMs * 1000}&pkt_size=1316`
}

/** PC de juego por SRT: codifica con hardware y "transmite" a la Mac. */
export function planGameSrt(req: TransportRequest, encoder: HwEncoder): ObsRequest[] {
  if (!req.srt) throw new Error('Falta configuración SRT')
  return [
    { requestType: 'StopStream', optional: true },
    { requestType: 'RemoveSourceFilter', requestData: { sourceName: NAMES.sendScene, filterName: NAMES.ndiFilter }, optional: true },
    videoSettingsRequest(req.linkQuality),
    ...planGameScene(),
    { requestType: 'SetProfileParameter', requestData: { parameterCategory: 'Output', parameterName: 'Mode', parameterValue: 'Simple' } },
    {
      requestType: 'SetProfileParameter',
      requestData: { parameterCategory: 'SimpleOutput', parameterName: 'StreamEncoder', parameterValue: SIMPLE_ENCODER_VALUE[encoder] }
    },
    {
      requestType: 'SetProfileParameter',
      requestData: { parameterCategory: 'SimpleOutput', parameterName: 'VBitrate', parameterValue: String(req.srt.bitrateKbps) }
    },
    { requestType: 'SetProfileParameter', requestData: { parameterCategory: 'SimpleOutput', parameterName: 'ABitrate', parameterValue: '160' } },
    {
      requestType: 'SetStreamServiceSettings',
      requestData: {
        streamServiceType: 'rtmp_custom',
        streamServiceSettings: { server: srtCallerUrl(req.srt.host, req.srt.port, req.srt.latencyMs), key: '' }
      }
    },
    { requestType: 'StartStream' }
  ]
}

/** Ajustes de la fuente NDI en la Mac: baja latencia, máximo ancho de banda, sincronía por timestamp NDI. */
export function ndiReceiverSettings(sourceName: string): Record<string, unknown> {
  return {
    ndi_source_name: sourceName,
    ndi_bw_mode: 0, // PROP_BW_HIGHEST
    latency: 1, // PROP_LATENCY_LOW
    ndi_sync: 1, // PROP_SYNC_NDI_TIMESTAMP (mantiene audio/vídeo sincronizados)
    ndi_behavior: 2, // PROP_BEHAVIOR_STOP_RESUME_LAST_FRAME
    ndi_recv_hw_accel: true
  }
}

export function srtReceiverSettings(port: number, latencyMs: number): Record<string, unknown> {
  return {
    is_local_file: false,
    input: srtListenerUrl(port, latencyMs),
    input_format: 'mpegts',
    buffering_mb: 1,
    hw_decode: true,
    clear_on_media_end: false,
    restart_on_activate: false,
    close_when_inactive: false,
    reconnect_delay_sec: 1
  }
}

/** Escoge la fuente NDI de la PC de juego entre las que ve DistroAV. */
export function chooseNdiSource(items: { itemName?: string; itemValue?: unknown }[], peerName?: string): string | null {
  const names = items.map((i) => String(i.itemValue ?? i.itemName ?? '')).filter(Boolean)
  const ours = names.filter((n) => n.includes(`(${NDI_SENDER_NAME})`))
  if (peerName) {
    const exact = ours.find((n) => n.toLowerCase().startsWith(peerName.toLowerCase()))
    if (exact) return exact
  }
  return ours[0] ?? null
}
