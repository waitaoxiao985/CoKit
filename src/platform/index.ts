import { Capacitor } from '@capacitor/core';
import { DEFAULT_SETTINGS, type CoKitApi, type UpdateState } from '../../shared/types';
import { normalizeVersion } from '../../shared/update';
import { createDesktopAdapter } from './desktop';
import { createMobileAdapter } from './mobile';
import type { PlatformAdapter } from './types';

export type { PlatformAdapter, PlatformKind } from './types';

/** 纯浏览器打开时的只读兜底，避免界面白屏；压缩功能需桌面版或安卓版。 */
function createWebAdapter(): PlatformAdapter {
  const webUpdateState: UpdateState = {
    status: 'unsupported',
    currentVersion:
      typeof __APP_VERSION__ !== 'undefined' ? normalizeVersion(__APP_VERSION__) : '0.0.0',
    latestVersion: null,
    progress: null,
    releaseNotes: null,
    downloadUrl: null,
    canAutoInstall: false,
    message: null,
  };
  const api: CoKitApi = {
    getCapabilities: async () => ({
      ffmpegPath: null,
      ffprobePath: null,
      ffmpegSource: 'missing',
      ffmpegVersion: null,
      hasLibvmaf: false,
      encoders: {
        cpu: { h265: false, h264: false, av1: false },
        gpu: { h265: null, h264: null, av1: null },
      },
      gpuVendor: 'none',
    }),
    getSettings: async () => ({ ...DEFAULT_SETTINGS }),
    saveSettings: async (settings) => settings,
    pickFiles: async () => [],
    pickFolder: async () => [],
    pickFfmpegBinary: async () => null,
    enqueuePaths: async () => [],
    getJobs: async () => [],
    cancelJob: async () => undefined,
    removeJob: async () => undefined,
    clearFinished: async () => undefined,
    openFile: async () => undefined,
    showInFolder: async () => undefined,
    replaceOriginal: async () => ({ ok: false, error: '网页版不支持压缩' }),
    getPathForFile: () => '',
    onJobsUpdated: () => () => undefined,
    getUpdateState: async () => ({ ...webUpdateState }),
    checkForUpdates: async () => ({ ...webUpdateState }),
    downloadUpdate: async () => ({ ...webUpdateState }),
    installUpdate: async () => ({ ok: false, error: '网页版不支持更新' }),
    openUpdateDownload: async () => undefined,
    onUpdateStateChanged: () => () => undefined,
  };
  return {
    kind: 'web',
    api,
    isReady: () => false,
    describe: () => '网页预览模式：压缩请使用桌面版或安卓版',
  };
}

let cached: PlatformAdapter | null = null;

export function getPlatform(): PlatformAdapter {
  if (cached) return cached;
  if (Capacitor.isNativePlatform()) {
    cached = createMobileAdapter();
  } else if (typeof window !== 'undefined' && window.cokit) {
    cached = createDesktopAdapter();
  } else {
    cached = createWebAdapter();
  }
  return cached;
}
