import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { OBSWebSocket } from 'obs-websocket-js/json'
import { AppError, serializeError } from '@shared/errors'
import { IPC, type AppState } from '@shared/state'
import { CompanionCore } from './core'
import { RotatingLogger } from './logger'
import type { ObsClient } from './obs/controller'
import { OBS_DOWNLOAD_URL } from './obs/install'
import { currentEnv } from './obs/paths'
import { isValidHost } from './settings'

// Sólo en desarrollo: carpeta de datos aislada y captura automática (test de humo).
if (!app.isPackaged && process.env.OC_USER_DATA) app.setPath('userData', process.env.OC_USER_DATA)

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
    backgroundColor: '#0b0d12',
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
  else void win.loadFile(join(here, '../renderer/index.html'))
}

type Handler = (...args: any[]) => Promise<unknown> | unknown

function registerIpc(c: CompanionCore): void {
  const withState = async (fn: () => Promise<unknown> | unknown): Promise<AppState> => {
    await fn()
    return c.getState()
  }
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
    runNetTest: () => c.runNetTest()
  }

  ipcMain.handle(IPC.getState, () => c.getState())
  ipcMain.handle(IPC.call, async (event, name: string, ...args: unknown[]) => {
    // Sólo aceptamos llamadas desde nuestra propia ventana.
    if (!win || event.sender.id !== win.webContents.id) return { ok: false, error: serializeError(new AppError('INVALID_INPUT')) }
    if (name === 'openObsDownload') return void shell.openExternal(OBS_DOWNLOAD_URL)
    if (name === 'openLogs') return void c.openLogs()
    if (name === 'dismissNotice') return void c.dismissNotice()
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
  c.on('state', (s: AppState) => win?.webContents.send(IPC.state, s))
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
    }
  })
  registerIpc(core)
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
  void core?.stop()
})
