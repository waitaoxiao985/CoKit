import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CompressionSettings,
  MediaInfo,
  SearchAttempt,
} from '../../shared/types';
import {
  buildAudioPlan,
  buildEncoderArgs,
  buildVideoFilters,
  computeSampleWindows,
  type ResolvedEncoder,
} from './commandBuilder';

export interface VmafSearchResult {
  bestQualityValue: number;
  bestVmaf: number;
  predictedSavingsPercent: number;
  attempts: SearchAttempt[];
  shouldSkip: boolean;
  skipReason: string | null;
}

export function runFfmpegSimple(
  ffmpegPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }

    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';

    const onAbort = () => {
      child.kill('SIGKILL');
      reject(new Error('CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(new Error('CANCELLED'));
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}`));
      }
    });
  });
}

export function parseVmafScore(output: string): number {
  const match = output.match(/VMAF score:\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (!match) {
    throw new Error('未能从 FFmpeg 输出中解析到 VMAF 分数');
  }
  const score = Number(match[1]);
  if (!Number.isFinite(score)) {
    throw new Error('VMAF 分数格式无效');
  }
  return Math.round(score * 100) / 100;
}

export function estimateSavingsPercent(params: {
  sampleEncodedBytes: number;
  sampleDurationSec: number;
  fullDurationSec: number;
  estimatedAudioBitrateBps: number;
  originalSizeBytes: number;
}): number {
  const {
    sampleEncodedBytes,
    sampleDurationSec,
    fullDurationSec,
    estimatedAudioBitrateBps,
    originalSizeBytes,
  } = params;
  if (sampleDurationSec <= 0 || originalSizeBytes <= 0) return 0;

  const estVideoBytes = (sampleEncodedBytes / sampleDurationSec) * fullDurationSec;
  const estAudioBytes = (estimatedAudioBitrateBps / 8) * fullDurationSec;
  // Add ~1% MP4 container overhead
  const estTotalBytes = (estVideoBytes + estAudioBytes) * 1.01;
  const savings = (1 - estTotalBytes / originalSizeBytes) * 100;
  return Math.round(savings * 10) / 10;
}

export async function searchOptimalQuality(params: {
  ffmpegPath: string;
  media: MediaInfo;
  settings: CompressionSettings;
  encoder: ResolvedEncoder;
  signal?: AbortSignal;
  onProgress?: (info: {
    percent: number;
    stageLabel: string;
    attempt?: SearchAttempt;
  }) => void;
}): Promise<VmafSearchResult> {
  const { ffmpegPath, media, settings, encoder, signal, onProgress } = params;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-vmaf-'));

  try {
    const windows = computeSampleWindows(media.durationSec);
    const vf = buildVideoFilters(media, settings);
    const audioPlan = buildAudioPlan(media, settings);
    const threads = Math.max(2, Math.min(8, os.cpus().length));

    // Step 1: Extract lossless reference sample clips
    const refClips: Array<{ refPath: string; durationSec: number }> = [];
    for (let i = 0; i < windows.length; i += 1) {
      const win = windows[i];
      onProgress?.({
        percent: Math.round(((i + 0.5) / (windows.length + 6)) * 100),
        stageLabel: `提取画质参考片段 (${i + 1}/${windows.length})`,
      });
      const refPath = path.join(tmpDir, `ref_${i}.mkv`);
      const refArgs = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(win.startSec),
        '-t',
        String(win.durationSec),
        '-i',
        media.path,
        '-map',
        '0:v:0',
        '-an',
      ];
      if (vf.length > 0) {
        refArgs.push('-vf', vf.join(','));
      }
      refArgs.push('-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '0', '-preset', 'ultrafast', refPath);

      await runFfmpegSimple(ffmpegPath, refArgs, signal);
      refClips.push({ refPath, durationSec: win.durationSec });
    }

    const totalSampleDuration = refClips.reduce((acc, c) => acc + c.durationSec, 0);

    // Step 2: Binary search over [minQuality, maxQuality]
    // Higher qualityValue (CRF/CQ) => smaller file, lower VMAF
    let low = encoder.minQuality;
    let high = encoder.maxQuality;
    const attempts: SearchAttempt[] = [];
    let bestMeetingTarget: SearchAttempt | null = null;
    const maxSteps = Math.ceil(Math.log2(high - low + 2)) + 1;
    let step = 0;

    while (low <= high) {
      step += 1;
      const mid = Math.floor((low + high) / 2);
      onProgress?.({
        percent: Math.min(
          95,
          Math.round(((windows.length + step) / (windows.length + maxSteps + 1)) * 100),
        ),
        stageLabel: `VMAF 寻优第 ${step} 轮（测试 ${encoder.qualityLabel} ${mid}）`,
      });

      let weightedVmafSum = 0;
      let totalEncodedBytes = 0;

      for (let i = 0; i < refClips.length; i += 1) {
        const clip = refClips[i];
        const distPath = path.join(tmpDir, `dist_${mid}_${i}.mp4`);
        const encArgs = [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          clip.refPath,
          '-an',
          ...buildEncoderArgs(encoder.encoderName, mid),
          distPath,
        ];
        await runFfmpegSimple(ffmpegPath, encArgs, signal);

        const distStat = await stat(distPath);
        totalEncodedBytes += distStat.size;

        const vmafArgs = [
          '-hide_banner',
          '-i',
          distPath,
          '-i',
          clip.refPath,
          '-lavfi',
          `[0:v]settb=AVTB,setpts=N/FRAME_RATE/TB[dist];[1:v]settb=AVTB,setpts=N/FRAME_RATE/TB[ref];[dist][ref]libvmaf=n_threads=${threads}:n_subsample=2`,
          '-f',
          'null',
          '-',
        ];
        const vmafRes = await runFfmpegSimple(ffmpegPath, vmafArgs, signal);
        const clipVmaf = parseVmafScore(vmafRes.stderr + vmafRes.stdout);
        weightedVmafSum += clipVmaf * clip.durationSec;

        await rm(distPath, { force: true }).catch(() => {});
      }

      const avgVmaf = Math.round((weightedVmafSum / totalSampleDuration) * 100) / 100;
      const predictedSavingsPercent = estimateSavingsPercent({
        sampleEncodedBytes: totalEncodedBytes,
        sampleDurationSec: totalSampleDuration,
        fullDurationSec: media.durationSec,
        estimatedAudioBitrateBps: audioPlan.estimatedBitrateBps,
        originalSizeBytes: media.sizeBytes,
      });

      const attempt: SearchAttempt = {
        qualityValue: mid,
        vmaf: avgVmaf,
        predictedSavingsPercent,
      };
      attempts.push(attempt);
      onProgress?.({
        percent: Math.min(
          98,
          Math.round(((windows.length + step) / (windows.length + maxSteps + 1)) * 100),
        ),
        stageLabel: `${encoder.qualityLabel} ${mid} → VMAF ${avgVmaf.toFixed(1)}`,
        attempt,
      });

      if (avgVmaf >= settings.targetVmaf) {
        bestMeetingTarget = attempt;
        // Try higher CRF/CQ to compress even smaller while staying >= targetVmaf
        low = mid + 1;
      } else {
        // Need higher quality (lower CRF/CQ)
        high = mid - 1;
      }
    }

    // Pick bestMeetingTarget, or fallback to highest VMAF observed
    const chosen =
      bestMeetingTarget ??
      attempts.reduce((best, cur) => (cur.vmaf > best.vmaf ? cur : best), attempts[0]);

    const shouldSkip = chosen.predictedSavingsPercent < settings.minSavingsPercent;
    const skipReason = shouldSkip
      ? `原视频压缩空间有限（满足 VMAF ≥ ${settings.targetVmaf} 时预估仅省 ${chosen.predictedSavingsPercent.toFixed(1)}%，低于 ${settings.minSavingsPercent}% 阈值），已自动跳过`
      : null;

    return {
      bestQualityValue: chosen.qualityValue,
      bestVmaf: chosen.vmaf,
      predictedSavingsPercent: chosen.predictedSavingsPercent,
      attempts,
      shouldSkip,
      skipReason,
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
