/// <reference types="vite/client" />

import type { SayItBridge } from './types/sayIt';

declare global {
  interface Window {
    /** Exposed by electron/preload.ts. Undefined when opened outside Electron. */
    sayIt?: SayItBridge;
  }
}

export {};
