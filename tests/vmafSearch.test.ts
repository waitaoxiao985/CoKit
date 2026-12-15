import { describe, expect, it } from 'vitest';
import { estimateSavingsPercent, parseVmafScore } from '../electron/core/vmafSearch';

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
});
