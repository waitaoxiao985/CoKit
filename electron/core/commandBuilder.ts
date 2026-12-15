import { existsSync } from 'node:fs';
import path from 'node:path';
import type {
  CompressionSettings,
  HardwareCapabilities,
  MediaInfo,
  QualityPreset,
  ResolutionCap,
  SpeedPreset,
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

const SPEED_PRESET_TABLE: Record<
  'x265' | 'x264' | 'svtav1' | 'nvenc' | 'qsv' | 'amf',
  Record<SpeedPreset, string>
> = {
  x265: { fast: 'fast', balanced: 'medium', thorough: 'slow' },
  x264: { fast: 'fast', balanced: 'medium', thorough: 'slow' },
  svtav1: { fast: '8', balanced: '6', thorough: '4' },
  nvenc: { fast: 'p4', balanced: 'p5', thorough: 'p6' },
  qsv: { fast: 'fast', balanced: 'medium', thorough: 'slow' },
  amf: { fast: 'speed', balanced: 'balanced', thorough: 'quality' },
};

const DIRECT_QUALITY_TABLE: Record<string, Record<QualityPreset, number>> = {
  libx265: { lossless: 21, balanced: 25, compact: 29 },
  libx264: { lossless: 19, balanced: 23, compact: 27 },
  libsvtav1: { lossless: 26, balanced: 32, compact: 38 },
  hevc_nvenc: { lossless: 23, balanced: 27, compact: 31 },
  h264_nvenc: { lossless: 21, balanced: 25, compact: 29 },
  av1_nvenc: { lossless: 25, balanced: 30, compact: 35 },
  hevc_qsv: { lossless: 22, balanced: 26, compact: 30 },
  h264_qsv: { lossless: 20, balanced: 24, compact: 28 },
  av1_qsv: { lossless: 25, balanced: 30, compact: 35 },
  hevc_amf: { lossless: 22, balanced: 26, compact: 30 },
  h264_amf: { lossless: 20, balanced: 24, compact: 28 },
  av1_amf: { lossless: 25, balanced: 30, compact: 35 },
};

export function resolveEncoderSpeedFlag(
  encoderName: string,
  speedPreset: SpeedPreset = 'fast',
): string {
  if (encoderName === 'libx265') return SPEED_PRESET_TABLE.x265[speedPreset];
  if (encoderName === 'libx264') return SPEED_PRESET_TABLE.x264[speedPreset];
  if (encoderName === 'libsvtav1') return SPEED_PRESET_TABLE.svtav1[speedPreset];
  if (encoderName.endsWith('_nvenc')) return SPEED_PRESET_TABLE.nvenc[speedPreset];
  if (encoderName.endsWith('_qsv')) return SPEED_PRESET_TABLE.qsv[speedPreset];
  if (encoderName.endsWith('_amf')) return SPEED_PRESET_TABLE.amf[speedPreset];
  throw new Error(`不支持的编码器: ${encoderName}`);
}

export function getHwDecodeArgs(encoderName: string): string[] {
  if (encoderName.endsWith('_nvenc')) {
    return ['-hwaccel', 'cuda'];
  }
  if (encoderName.endsWith('_qsv')) {
    return ['-hwaccel', 'qsv'];
  }
  if (encoderName.endsWith('_amf')) {
    return ['-hwaccel', 'd3d11va'];
  }
  return [];
}

export function getDirectQualityValue(
  encoderName: string,
  preset: QualityPreset,
): number {
  const table = DIRECT_QUALITY_TABLE[encoderName];
  if (!table) {
    throw new Error(`不支持的编码器: ${encoderName}`);
  }
  return table[preset];
}

export function buildEncoderArgs(
  encoderName: string,
  qualityValue: number,
  speedPreset: SpeedPreset = 'fast',
): string[] {
  const q = String(Math.round(qualityValue));
  const presetFlag = resolveEncoderSpeedFlag(encoderName, speedPreset);

  switch (encoderName) {
    case 'libx265':
      return [
        '-c:v',
        'libx265',
        '-crf',
        q,
        '-preset',
        presetFlag,
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
        '-x265-params',
        'log-level=error',
      ];
    case 'libx264':
      return ['-c:v', 'libx264', '-crf', q, '-preset', presetFlag, '-pix_fmt', 'yuv420p'];
    case 'libsvtav1':
      return [
        '-c:v',
        'libsvtav1',
        '-crf',
        q,
        '-preset',
        presetFlag,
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
        presetFlag,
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
        presetFlag,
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
        presetFlag,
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
        presetFlag,
        '-pix_fmt',
        'yuv420p',
        '-tag:v',
        'hvc1',
      ];
    case 'h264_qsv':
      return [
        '-c:v',
        'h264_qsv',
        '-global_quality',
        q,
        '-preset',
        presetFlag,
        '-pix_fmt',
        'yuv420p',
      ];
    case 'av1_qsv':
      return [
        '-c:v',
        'av1_qsv',
        '-global_quality',
        q,
        '-preset',
        presetFlag,
        '-pix_fmt',
        'yuv420p',
      ];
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
        presetFlag,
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
        presetFlag,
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
        presetFlag,
        '-pix_fmt',
        'yuv420p',
      ];
    default:
      throw new Error(`不支持的编码器: ${encoderName}`);
  }
}

export function computeSampleWindows(durationSec: number): SampleWindow[] {
  if (durationSec <= 12) {
    return [{ startSec: 0, durationSec: Math.max(1, Math.min(durationSec, 4)) }];
  }
  if (durationSec <= 40) {
    return [
      { startSec: Math.round(durationSec * 0.25 * 10) / 10, durationSec: 2.5 },
      { startSec: Math.round(durationSec * 0.65 * 10) / 10, durationSec: 2.5 },
    ];
  }
  return [
    { startSec: Math.floor(durationSec * 0.2), durationSec: 2 },
    { startSec: Math.floor(durationSec * 0.5), durationSec: 2 },
    { startSec: Math.floor(durationSec * 0.8), durationSec: 2 },
  ];
}

export function buildFullEncodeArgs(params: {
  inputPath: string;
  outputPath: string;
  media: MediaInfo;
  settings: CompressionSettings;
  encoderName: string;
  qualityValue: number;
  useHwDecode?: boolean;
}): string[] {
  const {
    inputPath,
    outputPath,
    media,
    settings,
    encoderName,
    qualityValue,
    useHwDecode = false,
  } = params;
  const vf = buildVideoFilters(media, settings);
  const audioPlan = buildAudioPlan(media, settings);
  const encArgs = buildEncoderArgs(encoderName, qualityValue, settings.speedPreset);
  const hwDecodeArgs = useHwDecode ? getHwDecodeArgs(encoderName) : [];

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    ...hwDecodeArgs,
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
