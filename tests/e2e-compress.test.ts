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

describe('CoKit real FFmpeg + VMAF end-to-end compression', () => {
  it(
    'shrinks a high-bitrate video significantly while meeting target VMAF',
    async () => {
      const caps = await probeHardwareCapabilities();
      if (!caps.ffmpegPath || !caps.ffprobePath || !caps.hasLibvmaf) {
        return; // Skip gracefully on machines without libvmaf FFmpeg
      }

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-e2e-'));
      try {
        const inputPath = path.join(tmpDir, 'high_bitrate_source.mp4');
        // Generate a realistic high-bitrate 720p 6s video with detailed patterns + high bitrate audio
        await execFileAsync(
          caps.ffmpegPath,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=size=1280x720:rate=30',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:sample_rate=48000',
            '-t',
            '6',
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
            inputPath,
          ],
          { timeout: 30000 },
        );

        const outcome = await compressVideo({
          inputPath,
          capabilities: caps,
          settings: {
            ...DEFAULT_SETTINGS,
            codec: 'h265',
            encodeMode: 'cpu',
            targetVmaf: 93,
            minSavingsPercent: 15,
            smartAudio: true,
          },
        });

        expect(outcome.status).toBe('done');
        expect(outcome.outputPath).toBeTruthy();
        expect(outcome.vmafScore).toBeGreaterThanOrEqual(93);
        expect(outcome.outputSizeBytes).not.toBeNull();
        expect(outcome.savingsPercent).toBeGreaterThan(50);

        // Verify the output is a valid HEVC + AAC MP4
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
});
