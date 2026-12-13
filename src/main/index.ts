import type { ExportPresetId } from '../shared/editor/presets'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installInfo } from './update/updater'
import { validRepo, type UpdateConfig } from '@shared/update'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, protocol, safeStorage, shell } from 'electron'
import { registerMediaProtocol, MEDIA_SCHEME } from './editor/protocol'
import { OBSWebSocket } from 'obs-websocket-js/json'
import { AppError, serializeError } from '@shared/errors'
import { IPC, type AppState } from '@shared/state'
import { CompanionCore } from './core'
import { RotatingLogger } from './logger'
import type { ObsClient } from './obs/controller'
import { OBS_DOWNLOAD_URL } from './obs/install'
import { currentEnv } from './obs/paths'
import { isValidHost } from './settings'
import { HOTKEY_SCENES } from './features/scenes'
import { STREAM_KEY_HELP } from './features/presets'
import type { HelpTopic } from '@shared/state'

// Ayudas externas permitidas (la UI sólo pide un tema, nunca una URL).
const HELP_URLS: Record<HelpTopic, string> = {
  twitchKey: STREAM_KEY_HELP.twitch.url!,
  youtubeKey: 'https://studio.youtube.com',
  kickKey: STREAM_KEY_HELP.kick.url!,
  googleConsole: 'https://console.cloud.google.com/apis/credentials',
  ndiRuntime: 'https://ndi.video/tools/',
  rclone: 'https://rclone.org/install/',
  youtubeQuota: 'https://developers.google.com/youtube/v3/determine_quota_cost',
  python: 'https://www.python.org/downloads/',
  whisperGpu: 'https://github.com/SYSTRAN/faster-whisper#gpu',
  ffmpeg: 'https://ffmpeg.org/download.html'
}

const PLATFORMS = ['twitch', 'youtube', 'kick', 'custom_rtmp', 'custom_srt']
const GOALS = ['stream', 'record']
const QUALITIES = ['alta', 'media', 'baja']
function oneOf<T extends string>(v: unknown, list: string[], what: string): T {
  if (typeof v !== 'string' || !list.includes(v)) throw new AppError('INVALID_INPUT', what)
  return v as T
}
function str(v: unknown, what: string, max = 1024): string {
  if (typeof v !== 'string' || v.length > max) throw new AppError('INVALID_INPUT', what)
  return v
}
function optPlatform(v: unknown): any {
  return v === null || v === undefined ? null : oneOf(v, PLATFORMS, 'plataforma')
}

// Sólo en desarrollo: carpeta de datos aislada y captura automática (test de humo).
if (!app.isPackaged && process.env.OC_USER_DATA) app.setPath('userData', process.env.OC_USER_DATA)

// Protocolo propio de sólo lectura para que el editor reproduzca proxies y audios (con Range).
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const logger = new RotatingLogger({ dir: join(app.getPath('userData'), 'logs'), echo: !app.isPackaged })
const log = logger.scope('main')
process.on('uncaughtException', (e) => log.error('uncaughtException', { e: String(e), stack: e.stack }))
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { e: String(e) }))

const here = dirname(fileURLToPath(import.meta.url))
let win: BrowserWindow | null = null
let core: CompanionCore | null = null

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#08070d',
    title: 'OBS Companion',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    show: false,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  const shot = !app.isPackaged ? process.env.OC_SCREENSHOT : undefined
  if (shot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (process.env.OC_SCROLL) await win!.webContents.executeJavaScript(`document.querySelector('.content')?.scrollTo(0, ${Number(process.env.OC_SCROLL)})`)
        await new Promise((r) => setTimeout(r, 300))
        const img = await win!.webContents.capturePage()
        const { writeFileSync } = await import('node:fs')
        writeFileSync(shot, img.toPNG())
        log.info('Captura de humo guardada', { shot })
        if (process.env.OC_SCREENSHOT_QUIT) app.quit()
      }, Number(process.env.OC_SCREENSHOT_DELAY ?? 2500))
    })
  }
  // Endurecimiento: nada de navegar fuera de la app ni abrir ventanas.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://') && !url.startsWith(process.env.ELECTRON_RENDERER_URL ?? '\u0000')) e.preventDefault()
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(here, '../renderer/index.html'), !app.isPackaged && process.env.OC_VIEW ? { hash: `view=${process.env.OC_VIEW}${process.env.OC_EDIT ? `&edit=${encodeURIComponent(process.env.OC_EDIT)}` : ''}` } : undefined)
}

type Handler = (...args: any[]) => Promise<unknown> | unknown

function registerIpc(c: CompanionCore): void {
  const withState = async (fn: () => Promise<unknown> | unknown): Promise<AppState> => {
    await fn()
    return c.getState()
  }
  const h = c.hub
  const handlers: Record<string, Handler> = {
    chooseRole: (role: unknown) => {
      if (role !== 'game' && role !== 'broadcast') throw new AppError('INVALID_INPUT', 'rol')
      return withState(() => c.chooseRole(role))
    },
    resetRole: () => withState(() => c.resetRole()),
    updateSettings: (patch: unknown) => withState(() => c.updateSettings((patch ?? {}) as object)),
    prepareObs: () => c.prepareObs().then(() => null),
    startPairing: () => (c.startPairing(), null),
    stopPairing: () => (c.stopPairing(), null),
    pairWith: (host: unknown, port: unknown, code: unknown) => {
      if (!isValidHost(host)) throw new AppError('INVALID_INPUT', 'host', 'La dirección IP no es válida.')
      if (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65535) throw new AppError('INVALID_INPUT', 'port')
      if (typeof code !== 'string' || code.length < 4 || code.length > 16) throw new AppError('PEER_BAD_CODE')
      return c.pairWith(host, port as number, code).then(() => null)
    },
    unpair: () => (c.unpair(), null),
    connectLink: () => c.connectLink().then(() => null),
    runNetTest: () => c.runNetTest(),
    // ---- Fase 2
    saveStreamKey: (p: unknown, k: unknown, srv: unknown) => (h.saveStreamKey(oneOf(p, PLATFORMS, 'plataforma'), str(k, 'clave', 600), srv === null || srv === undefined ? null : str(srv, 'servidor', 600)), null),
    deleteStreamKey: (p: unknown) => (h.deleteStreamKey(oneOf(p, PLATFORMS, 'plataforma')), null),
    previewPreset: (g: unknown, q: unknown, p: unknown) => h.previewPreset(oneOf(g, GOALS, 'objetivo'), oneOf(q, QUALITIES, 'calidad'), optPlatform(p)),
    applyPreset: (g: unknown, q: unknown, p: unknown) => h.applyPreset(oneOf(g, GOALS, 'objetivo'), oneOf(q, QUALITIES, 'calidad'), optPlatform(p)),
    startSession: (g: unknown, q: unknown, p: unknown) => h.startSession(oneOf(g, GOALS, 'objetivo'), oneOf(q, QUALITIES, 'calidad'), optPlatform(p)),
    stopSession: () => h.stopSession().then(() => null),
    // ---- Fase 3
    clip: () => h.clip().then(() => null),
    refreshClips: () => (h.refreshClips(), null),
    openClipsDir: () => h.openClipsDir().then(() => null),
    revealClip: (f: unknown) => h.revealClip(str(f, 'archivo')).then(() => null),
    uploadClip: (f: unknown, p: unknown) => (h.uploadClip(str(f, 'archivo'), p === undefined || p === null ? undefined : oneOf(p, ['gdrive', 'youtube', 'rclone'], 'proveedor')), null),
    retryUpload: (id: unknown) => (h.retryUpload(str(id, 'id', 64)), null),
    removeUpload: (id: unknown) => (h.removeUpload(str(id, 'id', 64)), null),
    clearDoneUploads: () => (h.clearDoneUploads(), null),
    connectCloud: (k: unknown) => h.connectCloud(oneOf(k, ['gdrive', 'youtube'], 'cuenta')).then(() => null),
    disconnectCloud: (k: unknown) => h.disconnectCloud(oneOf(k, ['gdrive', 'youtube'], 'cuenta')).then(() => null),
    setClientSecret: (v: unknown) => (h.setClientSecret(v === null ? null : str(v, 'secreto', 200)), null),
    // ---- Fase 4
    createTemplates: () => h.createTemplates(),
    switchScene: (n: unknown) => h.switchScene(str(n, 'escena', 200)).then(() => null),
    ensureMic: () => h.ensureMic().then(() => null),
    setMicDevice: (id: unknown) => h.setMicDevice(str(id, 'micro', 500)).then(() => null),
    setMetering: (on: unknown) => h.setMetering(on === true).then(() => null),
    measureMic: () => h.measureMic(),
    applyMic: (p: unknown, g: unknown) => h.applyMic(oneOf(p, ['suave', 'normal', 'fuerte', 'asmr'], 'preset'), typeof g === 'number' ? g : 0),
    remoteMicInfo: () => c.remoteMicInfo(),
    setupAll: (o: unknown) => {
      const r = (o ?? {}) as { micPreset?: unknown; quality?: unknown }
      return c.setupAll({ micPreset: oneOf(r.micPreset, ['suave', 'normal', 'fuerte', 'asmr'], 'preset'), quality: oneOf(r.quality, ['alta', 'media', 'baja'], 'calidad') })
    },
    remoteMicDevice: (id: unknown) => c.remoteMicDevice(str(id, 'micro', 500)).then(() => null),
    remoteMicApply: (p: unknown, g: unknown) => c.remoteMicApply(oneOf(p, ['suave', 'normal', 'fuerte', 'asmr'], 'preset'), typeof g === 'number' && Number.isFinite(g) ? g : 0),
    remoteMicMeasure: () => c.remoteMicMeasure(),
    setTransition: (ch: unknown, ms: unknown) => h.setTransition(oneOf(ch, ['cut', 'fade', 'stinger'], 'transición'), typeof ms === 'number' ? ms : 300, null).then(() => null),
    chooseStinger: async (ms: unknown) => {
      const r = await dialog.showOpenDialog(win!, { title: 'Elige el vídeo del stinger', properties: ['openFile'], filters: [{ name: 'Vídeo', extensions: ['webm', 'mov', 'mp4', 'mkv'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      await h.setTransition('stinger', typeof ms === 'number' ? ms : 1000, r.filePaths[0])
      return null
    },
    chooseSceneImage: async (key: unknown) => {
      const k = oneOf<'game' | 'starting' | 'brb' | 'ending'>(key, ['game', 'starting', 'brb', 'ending'], 'escena')
      const r = await dialog.showOpenDialog(win!, { title: 'Elige la imagen de la escena', properties: ['openFile'], filters: [{ name: 'Imagen', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      await h.setSceneImage(k, r.filePaths[0])
      return null
    },
    clearSceneImage: (key: unknown) => h.setSceneImage(oneOf<'game' | 'starting' | 'brb' | 'ending'>(key, ['game', 'starting', 'brb', 'ending'], 'escena'), null).then(() => null),
    backupNow: () => (h.backupNow(), null),
    restoreBackup: (id: unknown) => h.restore(str(id, 'copia', 64)).then(() => null),
    openBackupsDir: () => h.openBackupsDir().then(() => null),
    // ---- Fase 5
    refreshPlugins: () => h.refreshPlugins().then(() => null),
    installPlugin: (id: unknown) => h.installPlugin(str(id, 'plugin', 40)).then(() => null),
    installPluginClosingObs: (id: unknown) => h.installPluginClosingObs(str(id, 'plugin', 40)).then(() => null),
    rollbackPlugin: (id: unknown) => h.rollbackPlugin(str(id, 'plugin', 40)).then(() => null),
    uninstallPlugin: (id: unknown) => h.uninstallPlugin(str(id, 'plugin', 40)).then(() => null),
    openPluginPage: (id: unknown) => h.openPluginPage(str(id, 'plugin', 40)).then(() => null),
    // ---- Editor de clips (el proyecto se valida entero en EditorService.save)
    editorOpen: (f: unknown) => c.editor.open(str(f, 'clip', 4096)),
    editorLoad: (id: unknown) => c.editor.load(str(id, 'proyecto', 16)),
    editorSave: (p: unknown) => c.editor.save(p),
    editorImportAudio: async (id: unknown) => {
      const pid = str(id, 'proyecto', 16)
      c.editor.load(pid)
      const r = await dialog.showOpenDialog(win!, { title: 'Elige un audio', properties: ['openFile'], filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      return c.editor.importAudio(pid, r.filePaths[0])
    },
    editorRender: (id: unknown) => c.editor.render(str(id, 'proyecto', 16)).then(() => null),
    editorCancel: (id: unknown) => (c.editor.cancel(str(id, 'proyecto', 16)), null),
    editorSaveTemplate: (pid: unknown, n: unknown) => (c.editor.saveTemplate(str(pid, 'proyecto', 16), str(n, 'nombre', 60)), null),
    editorDeleteTemplate: (id: unknown) => (c.editor.deleteTemplate(str(id, 'plantilla', 40)), null),
    editorLocateFfmpeg: () => c.editor.locateFfmpeg().then(() => null),
    editorTranscribe: (id: unknown, o: unknown) => {
      const opts = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>
      return c.editor.transcribe(str(id, 'proyecto', 16), {
        model: str(opts.model ?? 'small', 'modelo', 10) as never,
        language: str(opts.language ?? '', 'idioma', 3),
        lowPriority: opts.lowPriority === true
      })
    },
    editorCancelTranscribe: () => (c.editor.cancelTranscribe(), null),
    editorMomentsAnalyze: async (o: unknown) => {
      const opts = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>
      // Sólo en desarrollo: archivo fijo para las pruebas automáticas (el diálogo nativo no se puede pulsar).
      const devPick = !app.isPackaged ? process.env.OC_PICK_FILE : undefined
      const r = devPick ? { canceled: false, filePaths: [devPick] } : await dialog.showOpenDialog({
        title: 'Elige una grabación larga',
        defaultPath: app.getPath('videos'),
        properties: ['openFile'],
        filters: [{ name: 'Vídeo', extensions: ['mp4', 'mov', 'mkv', 'm4v', 'webm', 'flv'] }]
      })
      if (r.canceled || !r.filePaths[0]) return false
      const count = typeof opts.count === 'number' && Number.isFinite(opts.count) ? opts.count : 10
      await c.editor.startMoments(r.filePaths[0], { count, keywords: opts.keywords === true, lowPriority: opts.lowPriority === true })
      return true
    },
    editorMomentsCancel: () => (c.editor.cancelMoments(), null),
    editorMomentsCut: async (id: unknown) => {
      const clip = await c.editor.cutMoment(str(id, 'momento', 8))
      return c.editor.open(clip)
    },
    editorWhisperInstall: () => c.editor.whisper.install().then(() => null),
    editorWhisperDetect: () => c.editor.whisper.detect().then(() => null),
    editorDetectCamera: (id: unknown) => c.editor.detectCamera(str(id, 'proyecto', 16)),
    updateCheck: async () => (await c.update.check(true), null),
    updateDownload: async () => (await c.update.download(), null),
    updateApply: () => (c.update.applyWhenFree(), null),
    updateLater: () => (c.update.later(), null),
    updateSetConfig: (patch: unknown) => {
      const o = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>
      const p: Partial<UpdateConfig> = {}
      if (o.mode !== undefined) p.mode = oneOf(o.mode, ['auto', 'preguntar', 'desactivado'], 'modo')
      if (o.beta !== undefined) p.beta = o.beta === true
      if (o.repo !== undefined) {
        if (!validRepo(o.repo)) throw new AppError('INVALID_INPUT', 'repo')
        p.repo = o.repo
      }
      if (o.intervalHours !== undefined) p.intervalHours = Number(o.intervalHours)
      return c.update.setConfig(p)
    },
    updateSetToken: (t: unknown) => {
      if (t === null || t === '') c.secrets.delete('update.githubToken')
      else c.secrets.set('update.githubToken', str(t, 'token', 300))
      c.update.emit('change')
      return null
    },
    updateGitPull: () => c.update.gitPull(),
    updateOpenRelease: async () => {
      const u = c.getState().update.candidate?.url
      // Sólo páginas de github.com (lo que devuelve la API en html_url).
      if (u && /^https:\/\/github\.com\//.test(u)) await shell.openExternal(u)
      return null
    },
    editorRightsSummary: async (id: unknown) => c.editor.rightsSummary(str(id, 'proyecto', 16)),
    editorRenderWithout: (id: unknown) => c.editor.renderWithoutUnverified(str(id, 'proyecto', 16)).then(() => null),
    editorAutoEditRules: async () => c.editor.autoEditRules(),
    editorAutoEditLoudness: (id: unknown) => c.editor.timelineLoudness(str(id, 'proyecto', 16)),
    editorSourceOverview: (id: unknown) => c.editor.sourceOverview(str(id, 'proyecto', 16)),
    editorOpenAutoEditRules: async () => {
      const f = c.editor.autoEditRulesFile()
      const err = await shell.openPath(f)
      if (err) shell.showItemInFolder(f)
    },
    editorResetAutoEditRules: async () => c.editor.resetAutoEditRules(),
    editorVisionInstall: () => c.editor.whisper.installOpencv().then(() => null),
    editorBatchExport: (ids: unknown, presets: unknown) => {
      if (!Array.isArray(ids) || !Array.isArray(presets) || ids.length > 100 || presets.length > 3) throw new AppError('INVALID_INPUT', 'lote')
      c.editor.startBatch(
        ids.map((x) => str(x, 'proyecto', 16)),
        presets.map((x) => str(x, 'plataforma', 10) as ExportPresetId)
      )
      return null
    },
    editorBatchCancel: () => (c.editor.cancelBatch(), null),
    editorAddLibraryAsset: (pid: unknown, aid: unknown) => c.editor.addLibraryAsset(str(pid, 'proyecto', 16), str(aid, 'recurso', 16)),
    // ---- Biblioteca de recursos (todo se valida aquí y en LibraryService)
    libraryList: (q: unknown) => {
      const o = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>
      return c.editor.library.list({
        text: typeof o.text === 'string' ? o.text.slice(0, 80) : '',
        kind: o.kind ? oneOf(o.kind, ['sonido', 'musica', 'imagen', 'animacion'], 'tipo') : null,
        category: typeof o.category === 'string' ? o.category.slice(0, 40) : null,
        favorites: o.favorites === true,
        recent: o.recent === true,
        onlyFree: o.onlyFree === true,
        limit: typeof o.limit === 'number' ? o.limit : 500
      })
    },
    libraryFavorites: () => c.editor.library.favorites(),
    libraryImportPaths: (p: unknown) => {
      if (!Array.isArray(p) || p.length === 0 || p.length > 500) throw new AppError('INVALID_INPUT', 'archivos')
      return c.editor.library.importPaths(p.map((x) => str(x, 'archivo', 4096)))
    },
    libraryImportDialog: async (folders: unknown) => {
      const devPick = !app.isPackaged ? process.env.OC_PICK_LIBRARY : undefined
      const r = devPick
        ? { canceled: false, filePaths: [devPick] }
        : await dialog.showOpenDialog(win!, {
            title: folders === true ? 'Elige carpetas con memes y sonidos' : 'Elige memes, sonidos o packs ZIP',
            properties: folders === true ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
            filters: folders === true ? [] : [{ name: 'Memes, sonidos y packs', extensions: ['mp3', 'wav', 'ogg', 'opus', 'flac', 'm4a', 'aac', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mkv', 'zip'] }]
          })
      if (r.canceled || !r.filePaths.length) return null
      return c.editor.library.importPaths(r.filePaths)
    },
    libraryImportUrl: (u: unknown) => c.editor.library.importUrl(str(u, 'enlace', 2048)),
    libraryUpdate: (id: unknown, p: unknown) => c.editor.library.update(str(id, 'recurso', 16), p),
    libraryRemove: (id: unknown) => (c.editor.library.remove(str(id, 'recurso', 16)), null),
    libraryExportPack: async (ids: unknown) => {
      if (!Array.isArray(ids) || !ids.length || ids.length > 2000) throw new AppError('INVALID_INPUT', 'recursos')
      const list = ids.map((x) => str(x, 'recurso', 16))
      const r = await dialog.showSaveDialog(win!, { title: 'Guardar pack', defaultPath: join(app.getPath('documents'), 'Pack OBS Companion.zip'), filters: [{ name: 'Pack ZIP', extensions: ['zip'] }] })
      if (r.canceled || !r.filePath) return null
      return c.editor.library.exportPack(list, r.filePath)
    },
    librarySearchOnline: (p: unknown, q: unknown) => c.editor.library.searchOnline(oneOf(p, ['freesound', 'giphy'], 'fuente'), str(q, 'búsqueda', 100)),
    libraryDownloadOnline: (id: unknown) => c.editor.library.downloadOnline(str(id, 'recurso', 48)),
    libraryAcceptConsent: (d: unknown) => (c.editor.library.acceptConsent(d === true), null),
    librarySetWarnMode: (m: unknown) => (c.editor.library.setWarnMode(oneOf(m, ['siempre', 'una-vez', 'nunca'], 'modo')), null)
  }

  ipcMain.handle(IPC.getState, () => c.getState())
  ipcMain.handle(IPC.call, async (event, name: string, ...args: unknown[]) => {
    // Sólo aceptamos llamadas desde nuestra propia ventana.
    if (!win || event.sender.id !== win.webContents.id) return { ok: false, error: serializeError(new AppError('INVALID_INPUT')) }
    if (name === 'openObsDownload') return void shell.openExternal(OBS_DOWNLOAD_URL)
    if (name === 'openLogs') return void c.openLogs()
    if (name === 'dismissNotice') return void c.dismissNotice()
    if (name === 'openHelp') {
      const url = HELP_URLS[args[0] as HelpTopic]
      return url ? void shell.openExternal(url) : undefined
    }
    const h = handlers[name]
    if (!h) return { ok: false, error: serializeError(new AppError('INVALID_INPUT', `IPC desconocido: ${name}`)) }
    try {
      return { ok: true, data: await h(...args) }
    } catch (e) {
      const err = serializeError(e)
      log.warn(`IPC ${name} falló`, { code: err.code, detail: (e as AppError).detail })
      return { ok: false, error: err }
    }
  })
  c.on('state', (s: AppState) => {
    win?.webContents.send(IPC.state, s)
    syncHotkeys(c, s)
  })
}

// ------------------------------------------------------------------ atajos globales
let hotkeyKey = ''
function syncHotkeys(c: CompanionCore, s: AppState): void {
  const key = `${s.settings.role}|${s.settings.clipHotkey}|${s.settings.sceneHotkeys}`
  if (key === hotkeyKey) return
  hotkeyKey = key
  globalShortcut.unregisterAll()
  if (!s.settings.role) return
  let clipOk = false
  try {
    clipOk = globalShortcut.register(s.settings.clipHotkey, () => void c.hub.safe('Clip', () => c.hub.clip()))
  } catch (e) {
    log.warn('Atajo de clip inválido', { hotkey: s.settings.clipHotkey, e: String(e) })
  }
  let scenesOk = false
  if (s.settings.role === 'broadcast' && s.settings.sceneHotkeys) {
    scenesOk = HOTKEY_SCENES.map((scene, i) => {
      try {
        return globalShortcut.register(`CommandOrControl+Alt+${i + 1}`, () => void c.hub.safe('Atajo de escena', () => c.hub.switchScene(scene)))
      } catch {
        return false
      }
    }).every(Boolean)
  }
  c.hub.setHotkeyStatus({ clip: s.settings.clipHotkey, clipOk, scenes: s.settings.sceneHotkeys, scenesOk })
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.whenReady().then(async () => {
  log.info('Inicio', { version: app.getVersion(), platform: process.platform, arch: process.arch })
  core = new CompanionCore({
    userDataDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    env: currentEnv(),
    crypto: safeStorage,
    logger,
    createObsClient: () => new OBSWebSocket() as unknown as ObsClient,
    openExternal: (url) => shell.openExternal(url),
    openPath: async (p) => {
      shell.showItemInFolder(p)
    },
    desktopDir: (!app.isPackaged && process.env.OC_DESKTOP) || app.getPath('desktop'),
    resourcesDir: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
    videosDir: app.getPath('videos'),
    arch: process.arch,
    install: installInfo({ platform: process.platform, exePath: app.getPath('exe'), isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesDir: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources') }),
    quit: () => app.quit()
  })
  registerIpc(core)
  registerMediaProtocol(core.editor)
  createWindow()
  await core.start().catch((e) => log.error('Error en arranque', { e: String(e) }))
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  globalShortcut.unregisterAll()
  void core?.stop()
})
