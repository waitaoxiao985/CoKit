import { existsSync } from 'node:fs';
import path from 'node:path';
import type {
  CompressionSettings,
  HardwareCapabilities,
  MediaInfo,
  ResolutionCap,
} from '../../shared/types';

export interface ResolvedEncoder {
  encoderName: string;
  isGpu: boolean;
  minQuality: number;
  maxQuality: number;
  qualityLabel: 'CRF' | 'CQ' | 'QP';
}

export interface SampleWindow {
  startSec: number;
  durationSec: number;
}

const CAP_PIXELS: Record<Exclude<ResolutionCap, 'none'>, number> = {
  '2160p': 2160,
  '1080p': 1080,
  '720p': 720,
};

export function resolveEncoder(
  settings: CompressionSettings,
  caps: HardwareCapabilities,
): ResolvedEncoder {
  const wantGpu = settings.encodeMode === 'gpu';
  const gpuEnc = caps.encoders.gpu[settings.codec];

  if (wantGpu && gpuEnc) {
    const isAmf = gpuEnc.endsWith('_amf');
    const isNvenc = gpuEnc.endsWith('_nvenc');
    return {
      encoderName: gpuEnc,
      isGpu: true,
      minQuality: 18,
      maxQuality: settings.codec === 'av1' ? 46 : 40,
      qualityLabel: isAmf ? 'QP' : isNvenc ? 'CQ' : 'CQ',
    };
  }

  if (settings.codec === 'h265' && caps.encoders.cpu.h265) {
    return {
      encoderName: 'libx265',
      isGpu: false,
      minQuality: 18,
      maxQuality: 36,
      qualityLabel: 'CRF',
    };
  }
  if (settings.codec === 'av1' && caps.encoders.cpu.av1) {
    return {
      encoderName: 'libsvtav1',
      isGpu: false,
      minQuality: 20,
      maxQuality: 48,
      qualityLabel: 'CRF',
    };
  }
  if (caps.encoders.cpu.h264) {
    return {
      encoderName: 'libx264',
      isGpu: false,
      minQuality: 16,
      maxQuality: 32,
      qualityLabel: 'CRF',
    };
  }

  throw new Error(`当前 FFmpeg 缺少 ${settings.codec.toUpperCase()} 所需编码器`);
}

export function buildVideoFilters(media: MediaInfo, settings: CompressionSettings): string[] {
  const filters: string[] = [];

  if (settings.resolutionCap !== 'none') {
    const maxShortEdge = CAP_PIXELS[settings.resolutionCap];
    const shortEdge = Math.min(media.width, media.height);
    if (shortEdge > maxShortEdge) {
      if (media.width >= media.height) {
        // Landscape: cap height
        filters.push(`scale=-2:${maxShortEdge}:flags=lanczos`);
      } else {
        // Portrait: cap width
        filters.push(`scale=${maxShortEdge}:-2:flags=lanczos`);
      }
    }
  }

  if (settings.fpsCap !== 'none' && media.fps > settings.fpsCap + 0.5) {
    filters.push(`fps=${settings.fpsCap}`);
  }

  return filters;
}

export interface AudioPlan {
  args: string[];
  estimatedBitrateBps: number;
}

const MP4_COPY_SAFE_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3', 'opus']);

export function buildAudioPlan(media: MediaInfo, settings: CompressionSettings): AudioPlan {
  if (!media.audioCodec) {
    return { args: ['-an'], estimatedBitrateBps: 0 };
  }

  const channels = media.audioChannels ?? 2;
  const targetBitrateKbps = channels > 2 ? 192 : 128;
  const copyThresholdBps = channels > 2 ? 256_000 : 160_000;
  const isCopySafe = MP4_COPY_SAFE_AUDIO.has(media.audioCodec.toLowerCase());

  if (!settings.smartAudio) {
    if (isCopySafe) {
      return {
        args: ['-c:a', 'copy'],
        estimatedBitrateBps: media.audioBitrate ?? targetBitrateKbps * 1000,
      };
    }
    return {
      args: ['-c:a', 'aac', '-b:a', `${targetBitrateKbps}k`],
      estimatedBitrateBps: targetBitrateKbps * 1000,
    };
  }

  // Smart audio slimming: copy when already compact MP4-safe codec, else re-encode to clean AAC
  if (isCopySafe && media.audioBitrate !== null && media.audioBitrate <= copyThresholdBps) {
    return {
      args: ['-c:a', 'copy'],
      estimatedBitrateBps: media.audioBitrate,
    };
  }

  return {
    args: ['-c:a', 'aac', '-b:a', `${targetBitrateKbps}k`],
    estimatedBitrateBps: targetBitrateKbps * 1000,
  };
}

export function buildEncoderArgs(encoderName: string, qualityValue: number): string[] {
  const q = String(Math.round(qualityValue));
  switch (encoderName) {
    case 'libx265':
      return [
        '-c:v',
        'libx265',
        '-crf',
        q,
        '-preset',
        'medium',
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
        '-x265-params',
        'log-level=error',
      ];
    case 'libx264':
      return ['-c:v', 'libx264', '-crf', q, '-preset', 'medium', '-pix_fmt', 'yuv420p'];
    case 'libsvtav1':
      return [
        '-c:v',
        'libsvtav1',
        '-crf',
        q,
        '-preset',
        '6',
        '-pix_fmt',
        'yuv420p',
        '-svtav1-params',
        'tune=0',
      ];
    case 'hevc_nvenc':
      return [
        '-c:v',
        'hevc_nvenc',
        '-rc',
        'vbr',
        '-cq',
        q,
        '-b:v',
        '0',
        '-preset',
        'p5',
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
      ];
    case 'h264_nvenc':
      return [
        '-c:v',
        'h264_nvenc',
        '-rc',
        'vbr',
        '-cq',
        q,
        '-b:v',
        '0',
        '-preset',
        'p5',
        '-pix_fmt',
        'yuv420p',
      ];
    case 'av1_nvenc':
      return [
        '-c:v',
        'av1_nvenc',
        '-rc',
        'vbr',
        '-cq',
        q,
        '-b:v',
        '0',
        '-preset',
        'p5',
        '-pix_fmt',
        'yuv420p',
      ];
    case 'hevc_qsv':
      return [
        '-c:v',
        'hevc_qsv',
        '-global_quality',
        q,
        '-preset',
        'medium',
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
      ];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-global_quality', q, '-preset', 'medium', '-pix_fmt', 'yuv420p'];
    case 'av1_qsv':
      return ['-c:v', 'av1_qsv', '-global_quality', q, '-preset', 'medium', '-pix_fmt', 'yuv420p'];
    case 'hevc_amf':
      return [
        '-c:v',
        'hevc_amf',
        '-rc',
        'cqp',
        '-qp_i',
        q,
        '-qp_p',
        q,
        '-quality',
        'quality',
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
      ];
    case 'h264_amf':
      return [
        '-c:v',
        'h264_amf',
        '-rc',
        'cqp',
        '-qp_i',
        q,
        '-qp_p',
        q,
        '-quality',
        'quality',
        '-pix_fmt',
        'yuv420p',
      ];
    case 'av1_amf':
      return [
        '-c:v',
        'av1_amf',
        '-rc',
        'cqp',
        '-qp_i',
        q,
        '-qp_p',
        q,
        '-quality',
        'quality',
        '-pix_fmt',
        'yuv420p',
      ];
    default:
      throw new Error(`不支持的编码器: ${encoderName}`);
  }
}

export function computeSampleWindows(durationSec: number): SampleWindow[] {
  if (durationSec <= 12) {
    return [{ startSec: 0, durationSec: Math.max(1, Math.min(durationSec, 8)) }];
  }
  if (durationSec <= 40) {
    return [
      { startSec: Math.floor(durationSec * 0.25), durationSec: 4 },
      { startSec: Math.floor(durationSec * 0.65), durationSec: 4 },
    ];
  }
  return [
    { startSec: Math.floor(durationSec * 0.2), durationSec: 4 },
    { startSec: Math.floor(durationSec * 0.5), durationSec: 4 },
    { startSec: Math.floor(durationSec * 0.8), durationSec: 4 },
  ];
}

export function buildFullEncodeArgs(params: {
  inputPath: string;
  outputPath: string;
  media: MediaInfo;
  settings: CompressionSettings;
  encoderName: string;
  qualityValue: number;
}): string[] {
  const { inputPath, outputPath, media, settings, encoderName, qualityValue } = params;
  const vf = buildVideoFilters(media, settings);
  const audioPlan = buildAudioPlan(media, settings);
  const encArgs = buildEncoderArgs(encoderName, qualityValue);

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
  ];

  if (media.audioCodec) {
    args.push('-map', '0:a:0?');
  }

  if (vf.length > 0) {
    args.push('-vf', vf.join(','));
  }

  args.push(...encArgs);
  args.push(...audioPlan.args);

  if (settings.keepMetadata) {
    args.push('-map_metadata', '0');
  } else {
    args.push('-map_metadata', '-1');
  }

  args.push('-movflags', '+faststart', outputPath);
  return args;
}

export function buildOutputPath(inputPath: string): string {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);

  let candidate = path.join(dir, `${base}_compressed.mp4`);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${base}_compressed_${counter}.mp4`);
    counter += 1;
  }
  return candidate;
}
