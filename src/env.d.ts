import type { CoKitApi } from '../shared/types';

declare global {
  interface Window {
    cokit?: CoKitApi;
  }
}

export {};
