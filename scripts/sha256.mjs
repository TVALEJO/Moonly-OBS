// Escribe <archivo>.sha256 ("<hash>  <nombre>") junto a cada archivo indicado. Uso: node scripts/sha256.mjs release/*.zip
import { createHash } from 'node:crypto'
import { createReadStream, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

for (const f of process.argv.slice(2)) {
  const h = createHash('sha256')
  await new Promise((res, rej) => createReadStream(f).on('data', (c) => h.update(c)).on('error', rej).on('end', res))
  const line = `${h.digest('hex')}  ${basename(f)}\n`
  writeFileSync(`${f}.sha256`, line)
  process.stdout.write(line)
}
