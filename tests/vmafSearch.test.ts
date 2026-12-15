import { describe, expect, it } from 'vitest';
import type { ResolvedEncoder } from '../electron/core/commandBuilder';
import {
  buildMergedRefArgs,
  computeVmafSubsample,
  estimateSavingsPercent,
  parseVmafScore,
  runGuidedQualitySearch,
} from '../electron/core/vmafSearch';

const x265Encoder: ResolvedEncoder = {
  encoderName: 'libx265',
  isGpu: false,
  minQuality: 18,
  maxQuality: 36,
  qualityLabel: 'CRF',
};

describe('vmafSearch utilities', () => {
  it('parses VMAF score from FFmpeg libvmaf stderr output', () => {
    const sampleStderr =
      '[Parsed_libvmaf_2 @ 0000018eb92891c0] VMAF score: 94.499963\nframe= 60 fps=0.0';
    expect(parseVmafScore(sampleStderr)).toBe(94.5);
  });

  it('throws when VMAF score is missing', () => {
    expect(() => parseVmafScore('ffmpeg output without score')).toThrow();
  });

  it('estimates total file savings from sample encoded bytes', () => {
    // 100MB original, 100s duration; 10s sample encoded to 1MB => ~10MB video + ~1.6MB audio => ~88% savings
    const savings = estimateSavingsPercent({
      sampleEncodedBytes: 1 * 1024 * 1024,
      sampleDurationSec: 10,
      fullDurationSec: 100,
      estimatedAudioBitrateBps: 128_000,
      originalSizeBytes: 100 * 1024 * 1024,
    });
    expect(savings).toBeGreaterThan(85);
    expect(savings).toBeLessThan(90);
  });

  it('selects faster VMAF n_subsample (4 default, 5 for >=50fps)', () => {
    expect(computeVmafSubsample(24)).toBe(4);
    expect(computeVmafSubsample(30)).toBe(4);
    expect(computeVmafSubsample(50)).toBe(5);
    expect(computeVmafSubsample(60)).toBe(5);
  });

  it('builds single-call merged reference args for 1 or multiple windows', () => {
    const singleArgs = buildMergedRefArgs({
      inputPath: 'C:/videos/测试.mp4',
      outputPath: 'C:/tmp/ref_merged.mkv',
      windows: [{ startSec: 0, durationSec: 4 }],
      vf: ['scale=-2:1080:flags=lanczos'],
    });
    expect(singleArgs).toContain('-vf');
    expect(singleArgs).not.toContain('-filter_complex');
    expect(singleArgs.at(-1)).toBe('C:/tmp/ref_merged.mkv');

    const multiArgs = buildMergedRefArgs({
      inputPath: 'C:/videos/测试.mp4',
      outputPath: 'C:/tmp/ref_merged.mkv',
      windows: [
        { startSec: 20, durationSec: 2 },
        { startSec: 50, durationSec: 2 },
        { startSec: 80, durationSec: 2 },
      ],
      vf: ['scale=-2:1080:flags=lanczos'],
    });
    const fcIdx = multiArgs.indexOf('-filter_complex');
    expect(fcIdx).toBeGreaterThan(-1);
    const fc = multiArgs[fcIdx + 1];
    expect(fc).toContain('setpts=PTS-STARTPTS');
    expect(fc).toContain('concat=n=3:v=1:a=0[vout]');
    expect(multiArgs.filter((a) => a === '-i')).toHaveLength(3);
  });

  it('converges in 2-3 iterations via secant-guided search with early stop', async () => {
    // Realistic curve: VMAF = 100 - 0.72 * (q - 19) => target 93 is around q = 28.7 => q=28 (93.52)
    const vmafCurve = (q: number) => Math.round((100 - 0.72 * (q - 19)) * 100) / 100;
    const seen = new Set<number>();

    const { chosen, attempts } = await runGuidedQualitySearch({
      encoder: x265Encoder,
      targetVmaf: 93,
      evaluate: async (q) => {
        expect(seen.has(q)).toBe(false);
        seen.add(q);
        return { qualityValue: q, vmaf: vmafCurve(q), predictedSavingsPercent: 55 };
      },
    });

    expect(chosen.vmaf).toBeGreaterThanOrEqual(93);
    expect(chosen.vmaf).toBeLessThanOrEqual(93.6);
    expect(chosen.qualityValue).toBe(28);
    expect(attempts.length).toBeLessThanOrEqual(3);
  });

  it('handles extreme curves (always above or always below target) without looping', async () => {
    // Always above target even at maxQuality
    const easy = await runGuidedQualitySearch({
      encoder: x265Encoder,
      targetVmaf: 93,
      evaluate: async (q) => ({
        qualityValue: q,
        vmaf: 99 - (q - 18) * 0.1,
        predictedSavingsPercent: 70,
      }),
    });
    expect(easy.chosen.qualityValue).toBe(36);
    expect(easy.attempts.length).toBeLessThanOrEqual(4);

    // Always below target even at minQuality
    const hard = await runGuidedQualitySearch({
      encoder: x265Encoder,
      targetVmaf: 98,
      evaluate: async (q) => ({
        qualityValue: q,
        vmaf: 92 - (q - 18) * 0.5,
        predictedSavingsPercent: 30,
      }),
    });
    expect(hard.chosen.qualityValue).toBe(18);
    expect(hard.attempts.length).toBeLessThanOrEqual(4);
  });
});
