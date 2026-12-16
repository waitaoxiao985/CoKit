import type { PlatformAdapter } from './types';

export function createDesktopAdapter(): PlatformAdapter {
  const api = window.cokit;
  if (!api) {
    throw new Error('Electron preload 未注入 window.cokit');
  }
  return {
    kind: 'desktop',
    api,
    isReady: (capabilities) => Boolean(capabilities?.ffmpegPath && capabilities?.hasLibvmaf),
    describe: (capabilities) => {
      if (!capabilities) return '正在检测本机 FFmpeg 与硬件…';
      if (!capabilities.ffmpegPath) return '未检测到 FFmpeg，请在“高级”中指定路径或安装 FFmpeg';
      if (!capabilities.hasLibvmaf) return '当前 FFmpeg 缺少 libvmaf 滤镜，请使用完整版 FFmpeg';
      const gpuText =
        capabilities.gpuVendor !== 'none'
          ? `${capabilities.gpuVendor.toUpperCase()} 硬编可用`
          : '仅 CPU 软编';
      return `FFmpeg ${capabilities.ffmpegVersion ?? ''} · libvmaf · ${gpuText}`;
    },
  };
}
