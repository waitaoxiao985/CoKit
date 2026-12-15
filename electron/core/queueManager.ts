import { randomUUID } from 'node:crypto';
import { readdir, rename, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import type {
  CompressionJob,
  CompressionSettings,
  HardwareCapabilities,
} from '../../shared/types';
import { compressVideo } from './compressor';

export const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.webm',
  '.m4v',
  '.flv',
  '.ts',
  '.mts',
  '.m2ts',
  '.wmv',
  '.mpg',
  '.mpeg',
]);

async function collectVideoFiles(inputPaths: string[]): Promise<string[]> {
  const results: string[] = [];
  const seen = new Set<string>();

  const walk = async (target: string): Promise<void> => {
    try {
      const info = await stat(target);
      if (info.isDirectory()) {
        const entries = await readdir(target, { withFileTypes: true });
        for (const entry of entries) {
          await walk(path.join(target, entry.name));
        }
      } else if (info.isFile()) {
        const ext = path.extname(target).toLowerCase();
        const normalized = path.resolve(target);
        if (VIDEO_EXTENSIONS.has(ext) && !seen.has(normalized)) {
          seen.add(normalized);
          results.push(normalized);
        }
      }
    } catch {
      // Ignore unreadable paths
    }
  };

  for (const p of inputPaths) {
    await walk(p);
  }
  return results;
}

interface InternalJob {
  job: CompressionJob;
  settings: CompressionSettings;
}

export class QueueManager {
  private items: InternalJob[] = [];
  private activeJobId: string | null = null;
  private activeAbort: AbortController | null = null;
  private isProcessing = false;
  private readonly getCapabilities: (customPath?: string) => Promise<HardwareCapabilities>;
  private readonly trashFile: (filePath: string) => Promise<void>;
  private readonly onUpdate: (jobs: CompressionJob[]) => void;

  constructor(options: {
    getCapabilities: (customPath?: string) => Promise<HardwareCapabilities>;
    trashFile: (filePath: string) => Promise<void>;
    onUpdate: (jobs: CompressionJob[]) => void;
  }) {
    this.getCapabilities = options.getCapabilities;
    this.trashFile = options.trashFile;
    this.onUpdate = options.onUpdate;
  }

  getJobs(): CompressionJob[] {
    return this.items.map((item) => ({ ...item.job }));
  }

  private emit(): void {
    this.onUpdate(this.getJobs());
  }

  async enqueuePaths(
    paths: string[],
    settings: CompressionSettings,
  ): Promise<CompressionJob[]> {
    const files = await collectVideoFiles(paths);
    const activeSet = new Set(
      this.items
        .filter((item) => ['queued', 'probing', 'searching', 'encoding', 'verifying'].includes(item.job.status))
        .map((item) => item.job.inputPath),
    );

    const added: CompressionJob[] = [];
    for (const filePath of files) {
      if (activeSet.has(filePath)) continue;
      let sizeBytes = 0;
      try {
        sizeBytes = (await stat(filePath)).size;
      } catch {
        continue;
      }

      const job: CompressionJob = {
        id: randomUUID(),
        inputPath: filePath,
        fileName: path.basename(filePath),
        outputPath: null,
        status: 'queued',
        stageLabel: '等待排队',
        progress: 0,
        originalSizeBytes: sizeBytes,
        outputSizeBytes: null,
        savingsPercent: null,
        vmafScore: null,
        chosenQualityValue: null,
        encoderUsed: null,
        durationSec: null,
        resolution: null,
        searchAttempts: [],
        message: null,
        replacedOriginal: false,
        createdAt: Date.now(),
        finishedAt: null,
      };
      this.items.push({ job, settings: { ...settings } });
      added.push(job);
    }

    if (added.length > 0) {
      this.emit();
      void this.processNext();
    }

    return added;
  }

  cancelJob(jobId: string): void {
    const entry = this.items.find((i) => i.job.id === jobId);
    if (!entry) return;

    if (this.activeJobId === jobId && this.activeAbort) {
      this.activeAbort.abort();
      return;
    }

    if (entry.job.status === 'queued') {
      entry.job.status = 'cancelled';
      entry.job.stageLabel = '已取消';
      entry.job.finishedAt = Date.now();
      this.emit();
    }
  }

  removeJob(jobId: string): void {
    if (this.activeJobId === jobId) {
      this.cancelJob(jobId);
    }
    this.items = this.items.filter((i) => i.job.id !== jobId);
    this.emit();
  }

  clearFinished(): void {
    this.items = this.items.filter((i) =>
      ['queued', 'probing', 'searching', 'encoding', 'verifying'].includes(i.job.status),
    );
    this.emit();
  }

  dispose(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
  }

  async replaceOriginal(
    jobId: string,
  ): Promise<{ ok: boolean; error?: string; job?: CompressionJob }> {
    const entry = this.items.find((i) => i.job.id === jobId);
    if (!entry) {
      return { ok: false, error: '任务不存在' };
    }
    const { job } = entry;
    if (job.status !== 'done' || !job.outputPath) {
      return { ok: false, error: '仅已完成的压缩任务支持安全替换' };
    }
    if (job.replacedOriginal) {
      return { ok: true, job: { ...job } };
    }

    try {
      const origStat = await stat(job.inputPath);
      const dir = path.dirname(job.inputPath);
      const origBase = path.basename(job.inputPath, path.extname(job.inputPath));
      const targetPath = path.join(dir, `${origBase}.mp4`);

      // Move original file safely to OS Recycle Bin first
      await this.trashFile(job.inputPath);

      // Rename compressed file to original basename (.mp4)
      if (path.resolve(job.outputPath) !== path.resolve(targetPath)) {
        await rename(job.outputPath, targetPath);
      }

      await utimes(targetPath, origStat.atime, origStat.mtime).catch(() => {});

      job.outputPath = targetPath;
      job.replacedOriginal = true;
      job.message = '原文件已移入回收站并替换为压缩版';
      this.emit();
      return { ok: true, job: { ...job } };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `替换失败：${message}` };
    }
  }

  private async processNext(): Promise<void> {
    if (this.isProcessing) return;
    const next = this.items.find((i) => i.job.status === 'queued');
    if (!next) return;

    this.isProcessing = true;
    this.activeJobId = next.job.id;
    this.activeAbort = new AbortController();

    try {
      const caps = await this.getCapabilities(next.settings.customFfmpegPath);
      const outcome = await compressVideo({
        inputPath: next.job.inputPath,
        settings: next.settings,
        capabilities: caps,
        signal: this.activeAbort.signal,
        onProgress: (ev) => {
          next.job.status = ev.status;
          next.job.stageLabel = ev.stageLabel;
          next.job.progress = ev.progress;
          if (ev.durationSec !== undefined) next.job.durationSec = ev.durationSec;
          if (ev.resolution !== undefined) next.job.resolution = ev.resolution;
          if (ev.encoderUsed !== undefined) next.job.encoderUsed = ev.encoderUsed;
          if (ev.attempt) {
            next.job.searchAttempts = [...next.job.searchAttempts, ev.attempt];
          }
          this.emit();
        },
      });

      next.job.status = outcome.status;
      next.job.outputPath = outcome.outputPath;
      next.job.outputSizeBytes = outcome.outputSizeBytes;
      next.job.savingsPercent = outcome.savingsPercent;
      next.job.vmafScore = outcome.vmafScore;
      next.job.chosenQualityValue = outcome.chosenQualityValue;
      next.job.encoderUsed = outcome.encoderUsed;
      next.job.durationSec = outcome.durationSec;
      next.job.resolution = outcome.resolution;
      next.job.searchAttempts = outcome.attempts;
      next.job.message = outcome.message;
      next.job.progress = 100;
      next.job.stageLabel = outcome.status === 'done' ? '压缩完成' : '已自动跳过';
      next.job.finishedAt = Date.now();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'CANCELLED' || this.activeAbort?.signal.aborted) {
        next.job.status = 'cancelled';
        next.job.stageLabel = '已取消';
        next.job.message = '任务已手动取消';
      } else {
        next.job.status = 'error';
        next.job.stageLabel = '处理失败';
        next.job.message = msg;
      }
      next.job.finishedAt = Date.now();
    } finally {
      this.isProcessing = false;
      this.activeJobId = null;
      this.activeAbort = null;
      this.emit();
      void this.processNext();
    }
  }
}
