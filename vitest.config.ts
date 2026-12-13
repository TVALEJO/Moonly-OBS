import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: { globals: true, environment: 'node', include: ['tests/**/*.test.ts'] }
})
