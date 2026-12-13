/// <reference types="vite/client" />
import type { CompanionApi } from '@shared/state'

declare global {
  interface Window {
    companion: CompanionApi
  }
}
export {}
