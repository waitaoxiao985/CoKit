import type { CoKitApi } from '../shared/types';

declare global {
  const __APP_VERSION__: string;
  interface Window {
    cokit?: CoKitApi;
  }
}

export {};
