import type { CompressionSettings, QualityPreset } from '../../shared/types';

/**
 * 移动端码率策略（与 Android 端 BitratePolicy.kt 保持一致）。
 *
 * 手机上没有 libvmaf，无法像桌面端那样抽样搜索。改用 BPP
 * (bits per pixel per frame) 经验模型：目标码率 = 宽 × 高 × 帧率 × BPP。
 * 三档预设对应桌面 VMAF 95 / 93 / 90 的大致观感，HEVC 效率约为 AVC 的 1.5 倍，
 * 因此同档 HEVC 的 BPP 更低。
 */
export const BPP_TABLE: Record<QualityPreset, { h265: number; h264: number }> = {
  lossless: { h265: 0.105, h264: 0.16 },
  balanced: { h265: 0.075, h264: 0.115 },
  compact: { h265: 0.05, h264: 0.08 },
};

/** 相对原视频码率的封顶比例：目标码率不得超过原码率的该比例。 */
export const RELATIVE_CAP: Record<QualityPreset, number> = {
  lossless: 0.92,
  balanced: 0.75,
  compact: 0.6,
};

export const MIN_VIDEO_BITRATE = 300_000;
export const MAX_VIDEO_BITRATE: Record<'h265' | 'h264', number> = {
  h265: 25_000_000,
  h264: 35_000_000,
};

const RESOLUTION_CAP_SHORT_EDGE: Record<string, number> = {
  '2160p': 2160,
  '1080p': 1080,
  '720p': 720,
};

export interface BitrateInput {
  width: number;
  height: number;
  /** 原始帧率；未知时传 0，按 30 处理。 */
  fps: number;
  /** 原视频码率 (bps)；未知时传 null。 */
  videoBitrate: number | null;
  /** 原音频码率 (bps)，用于估算输出体积；未知传 null。 */
  audioBitrate: number | null;
  durationSec: number;
  sizeBytes: number;
}

export interface BitratePlan {
  /** 移动端实际使用的编码：av1 回退为 h265。 */
  codec: 'h265' | 'h264';
  outputWidth: number;
  outputHeight: number;
  frameRate: number;
  targetVideoBitrate: number;
  estimatedOutputBytes: number;
  estimatedSavingsPercent: number;
  shouldSkip: boolean;
  skipReason: string | null;
}

function even(value: number): number {
  const rounded = Math.round(value);
  return Math.max(2, rounded - (rounded % 2));
}

export function planBitrate(
  media: BitrateInput,
  settings: CompressionSettings,
): BitratePlan {
  const codec: 'h265' | 'h264' = settings.codec === 'h264' ? 'h264' : 'h265';

  // 分辨率封顶：以短边为准（与桌面端 commandBuilder 一致），保持宽高比、偶数尺寸。
  let outputWidth = even(media.width);
  let outputHeight = even(media.height);
  const capShortEdge = RESOLUTION_CAP_SHORT_EDGE[settings.resolutionCap];
  if (capShortEdge && Math.min(media.width, media.height) > capShortEdge) {
    const scale = capShortEdge / Math.min(media.width, media.height);
    outputWidth = even(media.width * scale);
    outputHeight = even(media.height * scale);
  }

  const sourceFps = media.fps > 0 ? media.fps : 30;
  const fpsCap = settings.fpsCap === 'none' ? 60 : settings.fpsCap;
  const frameRate = Math.min(sourceFps, fpsCap, 60);

  const bpp = BPP_TABLE[settings.preset][codec];
  let target = outputWidth * outputHeight * frameRate * bpp;

  // 相对原码率封顶：原片已经压得很狠时不反向抬高码率。
  if (media.videoBitrate && media.videoBitrate > 0) {
    target = Math.min(target, media.videoBitrate * RELATIVE_CAP[settings.preset]);
  }
  target = Math.min(target, MAX_VIDEO_BITRATE[codec]);
  target = Math.max(target, MIN_VIDEO_BITRATE);
  const targetVideoBitrate = Math.round(target);

  const audioBitrate = media.audioBitrate ?? 128_000;
  const estimatedOutputBytes =
    media.durationSec > 0
      ? Math.round(((targetVideoBitrate + audioBitrate) / 8) * media.durationSec)
      : media.sizeBytes;
  const estimatedSavingsPercent =
    media.sizeBytes > 0
      ? Math.round((1 - estimatedOutputBytes / media.sizeBytes) * 1000) / 10
      : 0;

  const shouldSkip = estimatedSavingsPercent < settings.minSavingsPercent;
  return {
    codec,
    outputWidth,
    outputHeight,
    frameRate,
    targetVideoBitrate,
    estimatedOutputBytes,
    estimatedSavingsPercent,
    shouldSkip,
    skipReason: shouldSkip
      ? `预估仅节省 ${estimatedSavingsPercent}%，低于 ${settings.minSavingsPercent}% 阈值，跳过以免负优化`
      : null,
  };
}
