// Genera build/icon.png (1024×1024) renderizando el azulejo de la marca con Electron.
// Uso: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <radialGradient id="g" cx="30%" cy="22%" r="95%">
      <stop offset="0" stop-color="#8a63ff"/><stop offset=".55" stop-color="#5a2df0"/><stop offset="1" stop-color="#2a1680"/>
    </radialGradient>
    <linearGradient id="bevel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".32"/><stop offset=".14" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <filter id="sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="28" stdDeviation="30" flood-color="#2a1680" flood-opacity=".55"/></filter>
    <clipPath id="c"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath>
  </defs>
  <g filter="url(#sh)"><rect x="100" y="100" width="824" height="824" rx="186" fill="url(#g)"/></g>
  <g clip-path="url(#c)">
    <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#bevel)"/>
    <path d="M590 130a300 300 0 0 1 304 304" stroke="#fff" stroke-opacity=".28" stroke-width="44" fill="none" stroke-linecap="round"/>
    <path d="M590 -40a470 470 0 0 1 474 474" stroke="#fff" stroke-opacity=".14" stroke-width="44" fill="none" stroke-linecap="round"/>
  </g>
  <g transform="translate(232 232) scale(23.3)" fill="none" stroke="#ece8ff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="10" r="1.6"/>
    <path d="M8.6 6.6a4.8 4.8 0 0 0 0 6.8M15.4 6.6a4.8 4.8 0 0 1 0 6.8M5.8 3.8a8.8 8.8 0 0 0 0 12.4M18.2 3.8a8.8 8.8 0 0 1 0 12.4M12 11.6V21M9 21h6"/>
  </g>
</svg>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } })
  win.webContents.setZoomFactor(1)
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)}`)
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  const out = join(__dirname, '..', 'build')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'icon.png'), img.resize({ width: 1024, height: 1024 }).toPNG())
  writeFileSync(join(out, 'icon.svg'), svg)
  console.log('build/icon.png generado', img.getSize())
  app.quit()
})
