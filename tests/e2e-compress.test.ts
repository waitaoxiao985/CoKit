import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compressVideo } from '../electron/core/compressor';
import { probeHardwareCapabilities } from '../electron/core/hardwareProbe';
import { probeMedia } from '../electron/core/mediaProbe';
import { DEFAULT_SETTINGS } from '../shared/types';

const execFileAsync = promisify(execFile);

async function generateTestVideo(
  ffmpegPath: string,
  outputPath: string,
  options: { width: number; height: number; durationSec: number; fps?: number },
): Promise<void> {
  const fps = options.fps ?? 30;
  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${options.width}x${options.height}:rate=${fps}`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      String(options.durationSec),
      '-c:v',
      'libx264',
      '-crf',
      '8',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '320k',
      outputPath,
    ],
    { timeout: 30_000 },
  );
}

describe('CoKit real FFmpeg + VMAF end-to-end compression', () => {
  it(
    'shrinks a high-bitrate video significantly via fast VMAF-guided CPU search',
    async () => {
      const caps = await probeHardwareCapabilities();
      if (!caps.ffmpegPath || !caps.ffprobePath || !caps.hasLibvmaf) {
        return; // Skip gracefully on machines without libvmaf FFmpeg
      }

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-e2e-cpu-'));
      try {
        const inputPath = path.join(tmpDir, 'high_bitrate_source.mp4');
        await generateTestVideo(caps.ffmpegPath, inputPath, {
          width: 1280,
          height: 720,
          durationSec: 6,
        });

        const t0 = Date.now();
        const outcome = await compressVideo({
          inputPath,
          capabilities: caps,
          settings: {
            ...DEFAULT_SETTINGS,
            codec: 'h265',
            encodeMode: 'cpu',
            speedPreset: 'fast',
            skipVmafSearch: false,
            targetVmaf: 93,
            minSavingsPercent: 15,
            smartAudio: true,
          },
        });
        const elapsedMs = Date.now() - t0;
        console.log(
          `[e2e CPU VMAF-guided] ${elapsedMs}ms | attempts=${outcome.attempts.length} | Q=${outcome.chosenQualityValue} | VMAF=${outcome.vmafScore} | savings=${outcome.savingsPercent}%`,
        );

        expect(outcome.status).toBe('done');
        expect(outcome.outputPath).toBeTruthy();
        expect(outcome.vmafScore).not.toBeNull();
        expect(outcome.vmafScore!).toBeGreaterThanOrEqual(93);
        expect(outcome.attempts.length).toBeGreaterThanOrEqual(1);
        expect(outcome.attempts.length).toBeLessThanOrEqual(5);
        expect(outcome.outputSizeBytes).not.toBeNull();
        expect(outcome.savingsPercent).toBeGreaterThan(50);

        const outMedia = await probeMedia(caps.ffprobePath, outcome.outputPath!);
        expect(outMedia.videoCodec).toBe('hevc');
        expect(outMedia.audioCodec).toBe('aac');
        expect(outMedia.sizeBytes).toBeLessThan(outcome.originalSizeBytes * 0.5);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it(
    'supports multi-window merged ref_merged.mkv VMAF search (>12s video)',
    async () => {
      const caps = await probeHardwareCapabilities();
      if (!caps.ffmpegPath || !caps.ffprobePath || !caps.hasLibvmaf) {
        return;
      }

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-e2e-multi-'));
      try {
        const inputPath = path.join(tmpDir, 'mid_length_source.mp4');
        await generateTestVideo(caps.ffmpegPath, inputPath, {
          width: 640,
          height: 360,
          durationSec: 15,
        });

        const t0 = Date.now();
        const outcome = await compressVideo({
          inputPath,
          capabilities: caps,
          settings: {
            ...DEFAULT_SETTINGS,
            codec: 'h265',
            encodeMode: caps.encoders.gpu.h265 ? 'gpu' : 'cpu',
            speedPreset: 'fast',
            skipVmafSearch: false,
            targetVmaf: 93,
            minSavingsPercent: 15,
          },
        });
        const elapsedMs = Date.now() - t0;
        console.log(
          `[e2e multi-window (${outcome.encoderUsed})] ${elapsedMs}ms | attempts=${outcome.attempts.length} | Q=${outcome.chosenQualityValue} | VMAF=${outcome.vmafScore} | savings=${outcome.savingsPercent}%`,
        );

        expect(outcome.status).toBe('done');
        expect(outcome.outputPath).toBeTruthy();
        expect(outcome.vmafScore).not.toBeNull();
        expect(outcome.vmafScore!).toBeGreaterThanOrEqual(93);
        expect(outcome.savingsPercent).toBeGreaterThan(40);
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it(
    'supports skipVmafSearch direct fast-encode and GPU hwdecode path',
    async () => {
      const caps = await probeHardwareCapabilities();
      if (!caps.ffmpegPath || !caps.ffprobePath) {
        return;
      }

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-e2e-direct-'));
      try {
        const inputPath = path.join(tmpDir, 'direct_source.mp4');
        await generateTestVideo(caps.ffmpegPath, inputPath, {
          width: 1280,
          height: 720,
          durationSec: 6,
        });

        const useGpu = Boolean(caps.encoders.gpu.h265);
        const t0 = Date.now();
        const outcome = await compressVideo({
          inputPath,
          capabilities: caps,
          settings: {
            ...DEFAULT_SETTINGS,
            codec: 'h265',
            encodeMode: useGpu ? 'gpu' : 'cpu',
            preset: 'balanced',
            speedPreset: 'fast',
            skipVmafSearch: true,
            smartAudio: true,
          },
        });
        const elapsedMs = Date.now() - t0;
        console.log(
          `[e2e skipVmafSearch (${outcome.encoderUsed})] ${elapsedMs}ms | Q=${outcome.chosenQualityValue} | savings=${outcome.savingsPercent}%`,
        );

        expect(outcome.status).toBe('done');
        expect(outcome.outputPath).toBeTruthy();
        expect(outcome.vmafScore).toBeNull();
        expect(outcome.attempts).toEqual([]);
        expect(outcome.savingsPercent).toBeGreaterThan(50);

        const outMedia = await probeMedia(caps.ffprobePath, outcome.outputPath!);
        expect(outMedia.videoCodec).toBe('hevc');
        expect(outMedia.audioCodec).toBe('aac');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
