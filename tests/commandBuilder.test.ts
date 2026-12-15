import { describe, expect, it } from 'vitest';
import {
  buildAudioPlan,
  buildEncoderArgs,
  buildFullEncodeArgs,
  buildVideoFilters,
  computeSampleWindows,
  getDirectQualityValue,
  getHwDecodeArgs,
  resolveEncoder,
  resolveEncoderSpeedFlag,
} from '../electron/core/commandBuilder';
import { DEFAULT_SETTINGS, type HardwareCapabilities, type MediaInfo } from '../shared/types';

const mockCaps: HardwareCapabilities = {
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
  ffmpegSource: 'system',
  ffmpegVersion: '9.0.2',
  hasLibvmaf: true,
  encoders: {
    cpu: { h265: true, h264: true, av1: true },
    gpu: { h265: 'hevc_nvenc', h264: 'h264_nvenc', av1: 'av1_nvenc' },
  },
  gpuVendor: 'nvidia',
};

const sampleMedia: MediaInfo = {
  path: 'C:/videos/demo.mov',
  sizeBytes: 300 * 1024 * 1024,
  durationSec: 120,
  width: 3840,
  height: 2160,
  fps: 60,
  videoCodec: 'h264',
  videoBitrate: 20_000_000,
  audioCodec: 'pcm_s16le',
  audioBitrate: 1_536_000,
  audioChannels: 2,
  rotation: 0,
};

describe('commandBuilder', () => {
  it('resolves CPU and GPU encoders with automatic CPU fallback', () => {
    const cpuEnc = resolveEncoder({ ...DEFAULT_SETTINGS, codec: 'h265', encodeMode: 'cpu' }, mockCaps);
    expect(cpuEnc.encoderName).toBe('libx265');
    expect(cpuEnc.isGpu).toBe(false);

    const gpuEnc = resolveEncoder({ ...DEFAULT_SETTINGS, codec: 'h265', encodeMode: 'gpu' }, mockCaps);
    expect(gpuEnc.encoderName).toBe('hevc_nvenc');
    expect(gpuEnc.isGpu).toBe(true);

    const noGpuCaps: HardwareCapabilities = {
      ...mockCaps,
      encoders: { ...mockCaps.encoders, gpu: { h265: null, h264: null, av1: null } },
      gpuVendor: 'none',
    };
    const fallbackEnc = resolveEncoder(
      { ...DEFAULT_SETTINGS, codec: 'h265', encodeMode: 'gpu' },
      noGpuCaps,
    );
    expect(fallbackEnc.encoderName).toBe('libx265');
    expect(fallbackEnc.isGpu).toBe(false);
  });

  it('handles landscape and portrait resolution capping without upscaling', () => {
    const landscapeFilters = buildVideoFilters(sampleMedia, {
      ...DEFAULT_SETTINGS,
      resolutionCap: '1080p',
      fpsCap: 30,
    });
    expect(landscapeFilters).toEqual(['scale=-2:1080:flags=lanczos', 'fps=30']);

    const portraitMedia: MediaInfo = { ...sampleMedia, width: 2160, height: 3840 };
    const portraitFilters = buildVideoFilters(portraitMedia, {
      ...DEFAULT_SETTINGS,
      resolutionCap: '1080p',
    });
    expect(portraitFilters).toEqual(['scale=1080:-2:flags=lanczos']);

    const smallMedia: MediaInfo = { ...sampleMedia, width: 1280, height: 720, fps: 30 };
    const noUpscale = buildVideoFilters(smallMedia, {
      ...DEFAULT_SETTINGS,
      resolutionCap: '1080p',
      fpsCap: 60,
    });
    expect(noUpscale).toEqual([]);
  });

  it('slims bloated audio and stream-copies compact AAC audio', () => {
    const bloatedPlan = buildAudioPlan(sampleMedia, { ...DEFAULT_SETTINGS, smartAudio: true });
    expect(bloatedPlan.args).toEqual(['-c:a', 'aac', '-b:a', '128k']);

    const compactAudioMedia: MediaInfo = {
      ...sampleMedia,
      audioCodec: 'aac',
      audioBitrate: 128_000,
    };
    const copyPlan = buildAudioPlan(compactAudioMedia, { ...DEFAULT_SETTINGS, smartAudio: true });
    expect(copyPlan.args).toEqual(['-c:a', 'copy']);

    const noAudioMedia: MediaInfo = { ...sampleMedia, audioCodec: null, audioBitrate: null };
    expect(buildAudioPlan(noAudioMedia, DEFAULT_SETTINGS).args).toEqual(['-an']);
  });

  it('adds hvc1 tag for HEVC encoders and faststart + metadata flags', () => {
    expect(buildEncoderArgs('libx265', 26)).toContain('hvc1');
    expect(buildEncoderArgs('hevc_nvenc', 28)).toContain('hvc1');

    const fullArgs = buildFullEncodeArgs({
      inputPath: 'C:/videos/demo.mov',
      outputPath: 'C:/videos/demo_compressed.mp4',
      media: sampleMedia,
      settings: { ...DEFAULT_SETTINGS, keepMetadata: true },
      encoderName: 'libx265',
      qualityValue: 25,
    });
    expect(fullArgs).toContain('-map_metadata');
    expect(fullArgs).toContain('+faststart');
    expect(fullArgs).toContain('hvc1');
  });

  it('maps speedPreset correctly across CPU and GPU encoder families', () => {
    expect(resolveEncoderSpeedFlag('libx265', 'fast')).toBe('fast');
    expect(resolveEncoderSpeedFlag('libx265', 'balanced')).toBe('medium');
    expect(resolveEncoderSpeedFlag('libx265', 'thorough')).toBe('slow');

    expect(resolveEncoderSpeedFlag('libx264', 'fast')).toBe('fast');
    expect(resolveEncoderSpeedFlag('libx264', 'balanced')).toBe('medium');
    expect(resolveEncoderSpeedFlag('libx264', 'thorough')).toBe('slow');

    expect(resolveEncoderSpeedFlag('libsvtav1', 'fast')).toBe('8');
    expect(resolveEncoderSpeedFlag('libsvtav1', 'balanced')).toBe('6');
    expect(resolveEncoderSpeedFlag('libsvtav1', 'thorough')).toBe('4');

    expect(resolveEncoderSpeedFlag('hevc_nvenc', 'fast')).toBe('p4');
    expect(resolveEncoderSpeedFlag('h264_nvenc', 'balanced')).toBe('p5');
    expect(resolveEncoderSpeedFlag('av1_nvenc', 'thorough')).toBe('p6');

    expect(resolveEncoderSpeedFlag('hevc_qsv', 'fast')).toBe('fast');
    expect(resolveEncoderSpeedFlag('h264_qsv', 'balanced')).toBe('medium');
    expect(resolveEncoderSpeedFlag('av1_qsv', 'thorough')).toBe('slow');

    expect(resolveEncoderSpeedFlag('hevc_amf', 'fast')).toBe('speed');
    expect(resolveEncoderSpeedFlag('h264_amf', 'balanced')).toBe('balanced');
    expect(resolveEncoderSpeedFlag('av1_amf', 'thorough')).toBe('quality');

    expect(buildEncoderArgs('libx265', 26, 'fast')).toContain('fast');
    expect(buildEncoderArgs('hevc_nvenc', 28, 'fast')).toContain('p4');
    expect(buildEncoderArgs('hevc_amf', 26, 'fast')).toContain('speed');
  });

  it('builds hardware decode args before -i only when enabled for GPU encoders', () => {
    expect(getHwDecodeArgs('hevc_nvenc')).toEqual(['-hwaccel', 'cuda']);
    expect(getHwDecodeArgs('h264_qsv')).toEqual(['-hwaccel', 'qsv']);
    expect(getHwDecodeArgs('av1_amf')).toEqual(['-hwaccel', 'd3d11va']);
    expect(getHwDecodeArgs('libx265')).toEqual([]);

    const gpuHwArgs = buildFullEncodeArgs({
      inputPath: 'C:/videos/demo.mov',
      outputPath: 'C:/videos/demo_compressed.mp4',
      media: sampleMedia,
      settings: { ...DEFAULT_SETTINGS, encodeMode: 'gpu', speedPreset: 'fast' },
      encoderName: 'hevc_nvenc',
      qualityValue: 27,
      useHwDecode: true,
    });
    const hwIdx = gpuHwArgs.indexOf('-hwaccel');
    const inputIdx = gpuHwArgs.indexOf('-i');
    expect(hwIdx).toBeGreaterThan(-1);
    expect(gpuHwArgs[hwIdx + 1]).toBe('cuda');
    expect(hwIdx).toBeLessThan(inputIdx);

    const gpuSwArgs = buildFullEncodeArgs({
      inputPath: 'C:/videos/demo.mov',
      outputPath: 'C:/videos/demo_compressed.mp4',
      media: sampleMedia,
      settings: { ...DEFAULT_SETTINGS, encodeMode: 'gpu', speedPreset: 'fast' },
      encoderName: 'hevc_nvenc',
      qualityValue: 27,
      useHwDecode: false,
    });
    expect(gpuSwArgs).not.toContain('-hwaccel');
  });

  it('provides monotonically ordered direct CRF/CQ values per preset', () => {
    for (const enc of ['libx265', 'libx264', 'libsvtav1', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf']) {
      const lossless = getDirectQualityValue(enc, 'lossless');
      const balanced = getDirectQualityValue(enc, 'balanced');
      const compact = getDirectQualityValue(enc, 'compact');
      expect(lossless).toBeLessThan(balanced);
      expect(balanced).toBeLessThan(compact);
    }
  });

  it('computes shortened adaptive sample windows (total <= 6s)', () => {
    const shortWin = computeSampleWindows(8);
    expect(shortWin).toEqual([{ startSec: 0, durationSec: 4 }]);

    const tinyWin = computeSampleWindows(2.5);
    expect(tinyWin).toEqual([{ startSec: 0, durationSec: 2.5 }]);

    const midWin = computeSampleWindows(25);
    expect(midWin).toHaveLength(2);
    expect(midWin.every((w) => w.durationSec === 2.5)).toBe(true);
    expect(midWin.reduce((acc, w) => acc + w.durationSec, 0)).toBe(5);

    const longWin = computeSampleWindows(180);
    expect(longWin).toHaveLength(3);
    expect(longWin.every((w) => w.durationSec === 2)).toBe(true);
    expect(longWin.reduce((acc, w) => acc + w.durationSec, 0)).toBe(6);
  });
});
