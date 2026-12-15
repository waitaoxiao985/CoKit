import { describe, expect, it } from 'vitest';
import {
  buildAudioPlan,
  buildEncoderArgs,
  buildFullEncodeArgs,
  buildVideoFilters,
  computeSampleWindows,
  resolveEncoder,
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

  it('computes adaptive sample windows by duration', () => {
    expect(computeSampleWindows(8)).toHaveLength(1);
    expect(computeSampleWindows(25)).toHaveLength(2);
    expect(computeSampleWindows(180)).toHaveLength(3);
  });
});
