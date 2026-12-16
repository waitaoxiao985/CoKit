import type { CoKitApi, HardwareCapabilities } from '../../shared/types';

export type PlatformKind = 'desktop' | 'mobile' | 'web';

/**
 * 平台适配层：界面只依赖 CoKitApi 接口与本适配器的能力描述，
 * 桌面端走 Electron IPC（window.cokit），移动端走 Capacitor 原生插件。
 */
export interface PlatformAdapter {
  kind: PlatformKind;
  api: CoKitApi;
  /** 环境是否就绪（桌面：FFmpeg+libvmaf；移动：MediaCodec 硬编可用）。 */
  isReady: (capabilities: HardwareCapabilities | null) => boolean;
  /** 顶部环境状态文案。 */
  describe: (capabilities: HardwareCapabilities | null) => string;
}
