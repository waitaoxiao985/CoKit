import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type CompressionSettings } from '../shared/types';
import { planBitrate, type BitrateInput } from '../src/platform/bitrate';

const phone4k: BitrateInput = {
  width: 3840,
  height: 2160,
  fps: 30,
  videoBitrate: 45_000_000,
  audioBitrate: 192_000,
  durationSec: 60,
  sizeBytes: Math.round(((45_000_000 + 192_000) / 8) * 60),
};

function settings(patch: Partial<CompressionSettings> = {}): CompressionSettings {
  return { ...DEFAULT_SETTINGS, ...patch };
}

describe('planBitrate (mobile BPP policy)', () => {
  it('computes BPP target for balanced HEVC 4K30', () => {
    const plan = planBitrate(phone4k, settings());
    // 3840*2160*30*0.075 = 18,662,400，低于相对封顶 45M*0.75 与 HEVC 上限 25M
    expect(plan.codec).toBe('h265');
    expect(plan.targetVideoBitrate).toBe(18_662_400);
    expect(plan.shouldSkip).toBe(false);
    expect(plan.estimatedSavingsPercent).toBeGreaterThan(50);
  });

  it('uses higher BPP for AVC than HEVC at same preset', () => {
    const hevc = planBitrate(phone4k, settings({ codec: 'h265' }));
    const avc = planBitrate(phone4k, settings({ codec: 'h264' }));
    expect(avc.targetVideoBitrate).toBeGreaterThan(hevc.targetVideoBitrate);
  });

  it('falls back av1 to h265 on mobile', () => {
    expect(planBitrate(phone4k, settings({ codec: 'av1' })).codec).toBe('h265');
  });

  it('caps target relative to source bitrate and skips when savings too small', () => {
    const alreadyTight: BitrateInput = {
      width: 1920,
      height: 1080,
      fps: 30,
      videoBitrate: 2_000_000,
      audioBitrate: 128_000,
      durationSec: 60,
      sizeBytes: Math.round(((2_000_000 + 128_000) / 8) * 60),
    };
    const plan = planBitrate(alreadyTight, settings({ preset: 'lossless' }));
    // 相对封顶 2M*0.92=1.84M，预估节省约 8% < 15% → 跳过
    expect(plan.targetVideoBitrate).toBe(1_840_000);
    expect(plan.shouldSkip).toBe(true);
    expect(plan.skipReason).toContain('负优化');
  });

  it('applies resolution cap on short edge with even dimensions', () => {
    const plan = planBitrate(phone4k, settings({ resolutionCap: '1080p' }));
    expect(plan.outputWidth).toBe(1920);
    expect(plan.outputHeight).toBe(1080);
  });

  it('caps frame rate at 60 and respects fpsCap setting', () => {
    const slowmo: BitrateInput = { ...phone4k, fps: 240 };
    expect(planBitrate(slowmo, settings()).frameRate).toBe(60);
    expect(planBitrate(slowmo, settings({ fpsCap: 30 })).frameRate).toBe(30);
  });

  it('enforces minimum bitrate floor for tiny videos', () => {
    const tiny: BitrateInput = {
      width: 320,
      height: 240,
      fps: 15,
      videoBitrate: null,
      audioBitrate: null,
      durationSec: 10,
      sizeBytes: 5_000_000,
    };
    expect(planBitrate(tiny, settings({ preset: 'compact' })).targetVideoBitrate).toBe(300_000);
  });

  it('enforces codec maximum bitrate ceiling', () => {
    const huge: BitrateInput = {
      width: 7680,
      height: 4320,
      fps: 60,
      videoBitrate: 200_000_000,
      audioBitrate: 320_000,
      durationSec: 30,
      sizeBytes: 800_000_000,
    };
    expect(planBitrate(huge, settings({ preset: 'lossless' })).targetVideoBitrate).toBe(25_000_000);
    expect(
      planBitrate(huge, settings({ preset: 'lossless', codec: 'h264' })).targetVideoBitrate,
    ).toBe(35_000_000);
  });

  it('handles unknown fps and bitrate gracefully', () => {
    const unknown: BitrateInput = { ...phone4k, fps: 0, videoBitrate: null };
    const plan = planBitrate(unknown, settings());
    expect(plan.frameRate).toBe(30);
    expect(plan.targetVideoBitrate).toBeGreaterThan(0);
  });
});
