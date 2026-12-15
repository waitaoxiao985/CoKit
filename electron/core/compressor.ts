import { spawn } from 'node:child_process';
import { rm, stat, utimes } from 'node:fs/promises';
import type {
  CompressionSettings,
  HardwareCapabilities,
  SearchAttempt,
} from '../../shared/types';
import {
  buildFullEncodeArgs,
  buildOutputPath,
  resolveEncoder,
} from './commandBuilder';
import { probeMedia, verifyOutputMedia } from './mediaProbe';
import { searchOptimalQuality } from './vmafSearch';

export interface CompressionProgressEvent {
  status: 'probing' | 'searching' | 'encoding' | 'verifying';
  stageLabel: string;
  progress: number;
  durationSec?: number;
  resolution?: string;
  encoderUsed?: string;
  attempt?: SearchAttempt;
}

export interface CompressionOutcome {
  status: 'done' | 'skipped';
  outputPath: string | null;
  originalSizeBytes: number;
  outputSizeBytes: number | null;
  savingsPercent: number | null;
  vmafScore: number;
  chosenQualityValue: number;
  encoderUsed: string;
  durationSec: number;
  resolution: string;
  attempts: SearchAttempt[];
  message: string | null;
}

function runFfmpegWithProgress(params: {
  ffmpegPath: string;
  args: string[];
  durationSec: number;
  signal?: AbortSignal;
  onPercent: (percent: number) => void;
}): Promise<void> {
  const { ffmpegPath, args, durationSec, signal, onPercent } = params;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }

    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    let buffer = '';

    const onAbort = () => {
      child.kill('SIGKILL');
      reject(new Error('CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=') || line.startsWith('out_time_ms=')) {
          const val = Number(line.split('=')[1]);
          if (Number.isFinite(val) && val > 0 && durationSec > 0) {
            const outSec = val / 1_000_000;
            const pct = Math.max(0, Math.min(99, Math.round((outSec / durationSec) * 100)));
            onPercent(pct);
          }
        }
      }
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
        onPercent(100);
        resolve();
      } else {
        reject(new Error(stderr.trim() || `FFmpeg 压制失败（退出码 ${code}）`));
      }
    });
  });
}

export async function compressVideo(params: {
  inputPath: string;
  settings: CompressionSettings;
  capabilities: HardwareCapabilities;
  signal?: AbortSignal;
  onProgress?: (ev: CompressionProgressEvent) => void;
}): Promise<CompressionOutcome> {
  const { inputPath, settings, capabilities, signal, onProgress } = params;

  if (!capabilities.ffmpegPath || !capabilities.ffprobePath) {
    throw new Error('未找到可用的 FFmpeg / FFprobe，请先安装或在设置中指定路径');
  }
  if (!capabilities.hasLibvmaf) {
    throw new Error('当前 FFmpeg 未编译 libvmaf 滤镜，请使用包含 libvmaf 的完整版 FFmpeg');
  }

  const encoder = resolveEncoder(settings, capabilities);

  // Stage 1: Probe media
  onProgress?.({
    status: 'probing',
    stageLabel: '解析视频信息',
    progress: 5,
    encoderUsed: encoder.encoderName,
  });

  const media = await probeMedia(capabilities.ffprobePath, inputPath);
  const resolution = `${media.width}×${media.height}`;

  onProgress?.({
    status: 'searching',
    stageLabel: '开始 VMAF 抽样寻优',
    progress: 10,
    durationSec: media.durationSec,
    resolution,
    encoderUsed: encoder.encoderName,
  });

  // Stage 2: VMAF binary search
  const search = await searchOptimalQuality({
    ffmpegPath: capabilities.ffmpegPath,
    media,
    settings,
    encoder,
    signal,
    onProgress: ({ percent, stageLabel, attempt }) => {
      onProgress?.({
        status: 'searching',
        stageLabel,
        progress: percent,
        durationSec: media.durationSec,
        resolution,
        encoderUsed: encoder.encoderName,
        attempt,
      });
    },
  });

  if (search.shouldSkip) {
    return {
      status: 'skipped',
      outputPath: null,
      originalSizeBytes: media.sizeBytes,
      outputSizeBytes: null,
      savingsPercent: search.predictedSavingsPercent,
      vmafScore: search.bestVmaf,
      chosenQualityValue: search.bestQualityValue,
      encoderUsed: encoder.encoderName,
      durationSec: media.durationSec,
      resolution,
      attempts: search.attempts,
      message: search.skipReason,
    };
  }

  // Stage 3: Full video encode
  const outputPath = buildOutputPath(inputPath);
  const encodeArgs = buildFullEncodeArgs({
    inputPath,
    outputPath,
    media,
    settings,
    encoderName: encoder.encoderName,
    qualityValue: search.bestQualityValue,
  });

  onProgress?.({
    status: 'encoding',
    stageLabel: `全片压制中（${encoder.encoderName} ${encoder.qualityLabel} ${search.bestQualityValue}）`,
    progress: 0,
    durationSec: media.durationSec,
    resolution,
    encoderUsed: encoder.encoderName,
  });

  try {
    await runFfmpegWithProgress({
      ffmpegPath: capabilities.ffmpegPath,
      args: encodeArgs,
      durationSec: media.durationSec,
      signal,
      onPercent: (pct) => {
        onProgress?.({
          status: 'encoding',
          stageLabel: `全片压制中（${encoder.encoderName} ${encoder.qualityLabel} ${search.bestQualityValue} · ${pct}%）`,
          progress: pct,
          durationSec: media.durationSec,
          resolution,
          encoderUsed: encoder.encoderName,
        });
      },
    });

    // Stage 4: Verify output integrity
    onProgress?.({
      status: 'verifying',
      stageLabel: '校验输出文件完整性',
      progress: 98,
      durationSec: media.durationSec,
      resolution,
      encoderUsed: encoder.encoderName,
    });

    const outInfo = await verifyOutputMedia(capabilities.ffprobePath, media, outputPath);

    // Final safety guard: never keep a compressed file that is larger than original
    if (outInfo.sizeBytes >= media.sizeBytes) {
      await rm(outputPath, { force: true }).catch(() => {});
      return {
        status: 'skipped',
        outputPath: null,
        originalSizeBytes: media.sizeBytes,
        outputSizeBytes: null,
        savingsPercent: 0,
        vmafScore: search.bestVmaf,
        chosenQualityValue: search.bestQualityValue,
        encoderUsed: encoder.encoderName,
        durationSec: media.durationSec,
        resolution,
        attempts: search.attempts,
        message: '实际输出体积未小于原视频，已自动清理并跳过',
      };
    }

    if (settings.keepMetadata) {
      const origStat = await stat(inputPath);
      await utimes(outputPath, origStat.atime, origStat.mtime).catch(() => {});
    }

    const savingsPercent =
      Math.round((1 - outInfo.sizeBytes / media.sizeBytes) * 1000) / 10;

    return {
      status: 'done',
      outputPath,
      originalSizeBytes: media.sizeBytes,
      outputSizeBytes: outInfo.sizeBytes,
      savingsPercent,
      vmafScore: search.bestVmaf,
      chosenQualityValue: search.bestQualityValue,
      encoderUsed: encoder.encoderName,
      durationSec: media.durationSec,
      resolution,
      attempts: search.attempts,
      message: null,
    };
  } catch (err) {
    // Clean up partial output on failure or cancel
    await rm(outputPath, { force: true }).catch(() => {});
    throw err;
  }
}
