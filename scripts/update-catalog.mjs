#!/usr/bin/env node
// Regenera resources/plugins-catalog.json desde las últimas releases de GitHub.
// La huella SHA-256 sale del campo "digest" que GitHub calcula para cada asset.
// Uso: node scripts/update-catalog.mjs   (GH_TOKEN opcional para más límite de API)
import { readFileSync, writeFileSync } from 'node:fs'

const src = JSON.parse(readFileSync(new URL('./plugins.source.json', import.meta.url), 'utf8'))
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'obs-companion-catalog' }
if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`

function pick(assets, pattern) {
  if (!pattern) return null
  const re = new RegExp(pattern, 'i')
  const a = assets.find((x) => re.test(x.name))
  if (!a) return null
  const sha = (a.digest ?? '').replace(/^sha256:/, '')
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error(`Sin digest SHA-256 para ${a.name}`)
  return { asset: a.name, url: a.browser_download_url, sha256: sha, size: a.size }
}

const plugins = []
for (const p of src) {
  const r = await fetch(`https://api.github.com/repos/${p.repo}/releases/latest`, { headers })
  if (!r.ok) throw new Error(`${p.repo}: HTTP ${r.status}`)
  const rel = await r.json()
  const entry = {
    id: p.id,
    name: p.name,
    description: p.description,
    repo: p.repo,
    homepage: `https://github.com/${p.repo}`,
    version: rel.tag_name.replace(/^v/i, ''),
    publishedAt: rel.published_at,
    minObs: p.minObs,
    minObsVerified: !!p.minObsVerified,
    mac: pick(rel.assets, p.mac),
    win: pick(rel.assets, p.win),
    diskNames: p.diskNames ?? [],
    ...(p.notes ? { notes: p.notes } : {})
  }
  plugins.push(entry)
  console.log(`${p.id.padEnd(24)} ${entry.version.padEnd(10)} mac:${entry.mac ? 'sí' : 'no'} win:${entry.win ? 'sí' : 'no'}`)
}
const now = new Date()
const catalog = { schemaVersion: 1, catalogVersion: now.toISOString().slice(0, 10).replace(/-/g, '.'), generatedAt: now.toISOString(), plugins }
writeFileSync(new URL('../resources/plugins-catalog.json', import.meta.url), JSON.stringify(catalog, null, 2) + '\n')
console.log(`Catálogo ${catalog.catalogVersion}: ${plugins.length} plugins`)
