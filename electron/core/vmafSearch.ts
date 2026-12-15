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
  getDirectQualityValue,
  type ResolvedEncoder,
  type SampleWindow,
} from './commandBuilder';

export const VMAF_EARLY_STOP_TOLERANCE = 0.6;

export function computeVmafSubsample(fps: number): number {
  return fps >= 50 ? 5 : 4;
}

export function buildMergedRefArgs(params: {
  inputPath: string;
  outputPath: string;
  windows: SampleWindow[];
  vf: string[];
}): string[] {
  const { inputPath, outputPath, windows, vf } = params;
  if (windows.length <= 1) {
    const win = windows[0] ?? { startSec: 0, durationSec: 4 };
    const args = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(win.startSec),
      '-t',
      String(win.durationSec),
      '-i',
      inputPath,
      '-map',
      '0:v:0',
      '-an',
    ];
    if (vf.length > 0) {
      args.push('-vf', vf.join(','));
    }
    args.push('-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '0', '-preset', 'ultrafast', outputPath);
    return args;
  }

  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
  for (const win of windows) {
    args.push('-ss', String(win.startSec), '-t', String(win.durationSec), '-i', inputPath);
  }

  const perInputFilter = ['setpts=PTS-STARTPTS', ...vf, 'format=yuv420p'].join(',');
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  for (let i = 0; i < windows.length; i += 1) {
    filterParts.push(`[${i}:v:0]${perInputFilter}[v${i}]`);
    concatInputs.push(`[v${i}]`);
  }
  filterParts.push(`${concatInputs.join('')}concat=n=${windows.length}:v=1:a=0[vout]`);

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-an',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '0',
    '-preset',
    'ultrafast',
    outputPath,
  );
  return args;
}

export function computeInitialQualityGuess(
  encoder: ResolvedEncoder,
  targetVmaf: number,
): number {
  const qLossless = getDirectQualityValue(encoder.encoderName, 'lossless');
  const qBalanced = getDirectQualityValue(encoder.encoderName, 'balanced');
  const qCompact = getDirectQualityValue(encoder.encoderName, 'compact');

  let est: number;
  if (targetVmaf >= 93) {
    const slope = (qLossless - qBalanced) / (95 - 93);
    est = qBalanced + (targetVmaf - 93) * slope;
  } else {
    const slope = (qBalanced - qCompact) / (93 - 90);
    est = qBalanced + (targetVmaf - 93) * slope;
  }

  return Math.max(encoder.minQuality, Math.min(encoder.maxQuality, Math.round(est)));
}

export function pickNextQualityCandidate(params: {
  low: number;
  high: number;
  targetVmaf: number;
  attempts: SearchAttempt[];
  encoder: ResolvedEncoder;
  step: number;
}): number {
  const { low, high, targetVmaf, attempts, encoder, step } = params;
  if (low >= high) return low;

  if (attempts.length === 0) {
    const guess = computeInitialQualityGuess(encoder, targetVmaf);
    return Math.max(low, Math.min(high, guess));
  }

  // Fallback to pure bisection after 4 guided steps to guarantee O(log N) worst-case termination
  if (step >= 5) {
    return Math.floor((low + high) / 2);
  }

  if (attempts.length === 1) {
    const p0 = attempts[0];
    const qLossless = getDirectQualityValue(encoder.encoderName, 'lossless');
    const qCompact = getDirectQualityValue(encoder.encoderName, 'compact');
    const priorSlope = (90 - 95) / Math.max(1, qCompact - qLossless);
    const projected = Math.round(p0.qualityValue + (targetVmaf - p0.vmaf) / priorSlope);
    return Math.max(low, Math.min(high, projected));
  }

  const passing = attempts.filter((a) => a.vmaf >= targetVmaf);
  const failing = attempts.filter((a) => a.vmaf < targetVmaf);

  let p1: SearchAttempt | null = null;
  let p2: SearchAttempt | null = null;

  if (passing.length > 0 && failing.length > 0) {
    p1 = passing.reduce((best, cur) => (cur.qualityValue > best.qualityValue ? cur : best));
    p2 = failing.reduce((best, cur) => (cur.qualityValue < best.qualityValue ? cur : best));
  } else {
    const sorted = [...attempts].sort(
      (a, b) => Math.abs(a.vmaf - targetVmaf) - Math.abs(b.vmaf - targetVmaf),
    );
    p1 = sorted[0];
    p2 = sorted.find((a) => a.qualityValue !== p1!.qualityValue) ?? null;
  }

  if (p1 && p2 && p1.qualityValue !== p2.qualityValue) {
    const slope = (p2.vmaf - p1.vmaf) / (p2.qualityValue - p1.qualityValue);
    if (slope < -0.05 && slope > -12) {
      const projected = Math.round(p1.qualityValue + (targetVmaf - p1.vmaf) / slope);
      return Math.max(low, Math.min(high, projected));
    }
  }

  return Math.floor((low + high) / 2);
}

export async function runGuidedQualitySearch(params: {
  encoder: ResolvedEncoder;
  targetVmaf: number;
  evaluate: (qualityValue: number, step: number) => Promise<SearchAttempt>;
}): Promise<{ chosen: SearchAttempt; attempts: SearchAttempt[] }> {
  const { encoder, targetVmaf, evaluate } = params;
  let low = encoder.minQuality;
  let high = encoder.maxQuality;
  const attempts: SearchAttempt[] = [];
  let bestMeetingTarget: SearchAttempt | null = null;
  let step = 0;

  while (low <= high) {
    step += 1;
    const candidate = pickNextQualityCandidate({
      low,
      high,
      targetVmaf,
      attempts,
      encoder,
      step,
    });

    const attempt = await evaluate(candidate, step);
    attempts.push(attempt);

    if (attempt.vmaf >= targetVmaf) {
      if (!bestMeetingTarget || attempt.qualityValue > bestMeetingTarget.qualityValue) {
        bestMeetingTarget = attempt;
      }
      if (attempt.vmaf <= targetVmaf + VMAF_EARLY_STOP_TOLERANCE) {
        break;
      }
      low = candidate + 1;
    } else {
      high = candidate - 1;
    }
  }

  const chosen =
    bestMeetingTarget ??
    attempts.reduce((best, cur) => (cur.vmaf > best.vmaf ? cur : best), attempts[0]);

  return { chosen, attempts };
}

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
    const threads = Math.max(2, os.cpus().length);
    const subsample = computeVmafSubsample(media.fps);
    const totalSampleDuration = windows.reduce((acc, w) => acc + w.durationSec, 0);

    // Step 1: Extract and concatenate all sample windows into ONE single lossless reference clip
    onProgress?.({
      percent: 15,
      stageLabel:
        windows.length > 1
          ? `提取并拼接 ${windows.length} 段画质参考样本（共 ${totalSampleDuration.toFixed(1).replace(/\.0$/, '')}s）`
          : `提取画质参考片段（${totalSampleDuration.toFixed(1).replace(/\.0$/, '')}s）`,
    });

    const refMergedPath = path.join(tmpDir, 'ref_merged.mkv');
    const refArgs = buildMergedRefArgs({
      inputPath: media.path,
      outputPath: refMergedPath,
      windows,
      vf,
    });
    await runFfmpegSimple(ffmpegPath, refArgs, signal);

    // Step 2: Secant/interpolated-guided search over [minQuality, maxQuality] with early stop
    const expectedSteps = 3;
    const { chosen, attempts } = await runGuidedQualitySearch({
      encoder,
      targetVmaf: settings.targetVmaf,
      evaluate: async (candidate, step) => {
        onProgress?.({
          percent: Math.min(92, Math.round(((1 + step * 0.7) / (1 + expectedSteps + 1)) * 100)),
          stageLabel: `VMAF 寻优第 ${step} 轮（测试 ${encoder.qualityLabel} ${candidate}）`,
        });

        const distPath = path.join(tmpDir, `dist_${candidate}.mp4`);
        try {
          const encArgs = [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            refMergedPath,
            '-an',
            ...buildEncoderArgs(encoder.encoderName, candidate, settings.speedPreset),
            distPath,
          ];
          await runFfmpegSimple(ffmpegPath, encArgs, signal);

          const distStat = await stat(distPath);
          const vmafArgs = [
            '-hide_banner',
            '-i',
            distPath,
            '-i',
            refMergedPath,
            '-lavfi',
            `[0:v]settb=AVTB,setpts=N/FRAME_RATE/TB[dist];[1:v]settb=AVTB,setpts=N/FRAME_RATE/TB[ref];[dist][ref]libvmaf=n_threads=${threads}:n_subsample=${subsample}`,
            '-f',
            'null',
            '-',
          ];
          const vmafRes = await runFfmpegSimple(ffmpegPath, vmafArgs, signal);
          const vmaf = parseVmafScore(vmafRes.stderr + vmafRes.stdout);

          const predictedSavingsPercent = estimateSavingsPercent({
            sampleEncodedBytes: distStat.size,
            sampleDurationSec: totalSampleDuration,
            fullDurationSec: media.durationSec,
            estimatedAudioBitrateBps: audioPlan.estimatedBitrateBps,
            originalSizeBytes: media.sizeBytes,
          });

          const attempt: SearchAttempt = {
            qualityValue: candidate,
            vmaf,
            predictedSavingsPercent,
          };

          onProgress?.({
            percent: Math.min(98, Math.round(((1 + step) / (1 + expectedSteps + 1)) * 100)),
            stageLabel: `${encoder.qualityLabel} ${candidate} → VMAF ${vmaf.toFixed(1)}`,
            attempt,
          });

          return attempt;
        } finally {
          await rm(distPath, { force: true }).catch(() => {});
        }
      },
    });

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
