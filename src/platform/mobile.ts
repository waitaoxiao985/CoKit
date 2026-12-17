import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  DEFAULT_SETTINGS,
  type CompressionJob,
  type CompressionSettings,
  type CoKitApi,
  type HardwareCapabilities,
  type UpdateState,
} from '../../shared/types';
import {
  GITHUB_RELEASES_PAGE,
  fetchLatestGitHubRelease,
  isSafeGitHubUrl,
  normalizeVersion,
} from '../../shared/update';
import { planBitrate } from './bitrate';
import type { PlatformAdapter } from './types';

/** 与 Android 端 CoKitCompressorPlugin.kt 对应的原生插件接口。 */
export interface NativeVideoRef {
  uri: string;
  name: string;
  sizeBytes: number;
}

export interface NativeProbeResult {
  name: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  videoBitrate: number | null;
  audioCodec: string | null;
  audioBitrate: number | null;
  rotation: number;
}

export interface NativeCompressResult {
  status: 'done' | 'skipped' | 'cancelled';
  outputUri: string | null;
  outputSizeBytes: number | null;
  encoderUsed: string | null;
  message: string | null;
}

export interface CoKitCompressorPlugin {
  pickVideos(): Promise<{ videos: NativeVideoRef[] }>;
  probe(options: { uri: string }): Promise<NativeProbeResult>;
  getCapabilities(): Promise<{ hevcEncoder: boolean; avcEncoder: boolean }>;
  startCompress(options: {
    jobId: string;
    uri: string;
    outputName: string;
    codec: 'h265' | 'h264';
    targetVideoBitrate: number;
    outputWidth: number;
    outputHeight: number;
    frameRate: number;
    minSavingsPercent: number;
  }): Promise<NativeCompressResult>;
  cancel(options: { jobId: string }): Promise<void>;
  openFile(options: { uri: string }): Promise<void>;
  getAppInfo?(): Promise<{ versionName: string }>;
  openExternalUrl?(options: { url: string }): Promise<void>;
  addListener(
    eventName: 'progress',
    listenerFunc: (event: { jobId: string; progress: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeCompressor = registerPlugin<CoKitCompressorPlugin>('CoKitCompressor');

const SETTINGS_KEY = 'cokit-settings';
const ACTIVE = new Set(['queued', 'probing', 'searching', 'encoding', 'verifying']);

function loadSettings(): CompressionSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<CompressionSettings>) };
  } catch {
    // 损坏的本地设置回退默认值
  }
  return { ...DEFAULT_SETTINGS, encodeMode: 'gpu' };
}

function fileNameFromUri(uri: string): string {
  const tail = uri.split('/').pop() ?? uri;
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

let jobSeq = 0;

/**
 * 移动端适配器：在 JS 层维护与桌面端一致的 CompressionJob 队列，
 * 串行执行（手机硬编同一时间只跑一个），转码本身交给原生插件。
 */
export function createMobileAdapter(): PlatformAdapter {
  let jobs: CompressionJob[] = [];
  const listeners = new Set<(jobs: CompressionJob[]) => void>();
  const updateListeners = new Set<(state: UpdateState) => void>();
  const knownRefs = new Map<string, NativeVideoRef>();
  const cancelledIds = new Set<string>();
  let pumping = false;
  let progressHandle: PluginListenerHandle | null = null;
  let checkInFlight: Promise<UpdateState> | null = null;
  let currentCheckSilent = false;

  const fallbackVersion =
    typeof __APP_VERSION__ !== 'undefined' ? normalizeVersion(__APP_VERSION__) : '0.0.0';
  let updateState: UpdateState = {
    status: 'idle',
    currentVersion: fallbackVersion,
    latestVersion: null,
    progress: null,
    releaseNotes: null,
    downloadUrl: null,
    canAutoInstall: false,
    message: null,
  };

  const emitUpdate = () => {
    const snapshot = { ...updateState };
    updateListeners.forEach((cb) => cb(snapshot));
  };

  const setUpdateState = (patch: Partial<UpdateState>): UpdateState => {
    updateState = { ...updateState, ...patch };
    emitUpdate();
    return { ...updateState };
  };

  const syncNativeVersion = async () => {
    try {
      const info = await NativeCompressor.getAppInfo?.();
      if (info?.versionName) {
        setUpdateState({ currentVersion: normalizeVersion(info.versionName) });
      }
    } catch {
      // 沿用编译期注入的版本号
    }
  };

  const runUpdateCheck = async (silent: boolean): Promise<UpdateState> => {
    if (checkInFlight) {
      if (!silent && currentCheckSilent) {
        currentCheckSilent = false;
        setUpdateState({ status: 'checking', progress: null, message: null });
      }
      return checkInFlight;
    }

    currentCheckSilent = silent;
    const promise = (async () => {
      await syncNativeVersion();
      if (!currentCheckSilent) {
        setUpdateState({ status: 'checking', progress: null, message: null });
      }

      try {
        const parsed = await fetchLatestGitHubRelease({
          fetchFn: (url, init) => fetch(url, init),
          currentVersion: updateState.currentVersion,
          assetKind: 'android',
        });

        if (parsed.isUpdateAvailable) {
          return setUpdateState({
            status: 'available',
            latestVersion: parsed.latestVersion,
            progress: null,
            releaseNotes: parsed.releaseNotes,
            downloadUrl: parsed.downloadUrl,
            canAutoInstall: false,
            message: '请在浏览器下载新版 APK 并安装',
          });
        }

        if (currentCheckSilent) {
          return setUpdateState({ status: 'idle', message: null });
        }
        return setUpdateState({
          status: 'up-to-date',
          latestVersion: parsed.latestVersion,
          progress: null,
          releaseNotes: null,
          downloadUrl: null,
          canAutoInstall: false,
          message: null,
        });
      } catch {
        if (currentCheckSilent) {
          return setUpdateState({ status: 'idle', message: null });
        }
        return setUpdateState({
          status: 'error',
          progress: null,
          downloadUrl: GITHUB_RELEASES_PAGE,
          message: '网络连接失败，请稍后重试或前往 GitHub 下载',
        });
      }
    })().finally(() => {
      if (checkInFlight === promise) {
        checkInFlight = null;
      }
    });

    checkInFlight = promise;
    return promise;
  };

  const openExternal = async (url: string) => {
    const target = isSafeGitHubUrl(url) ? url : GITHUB_RELEASES_PAGE;
    try {
      if (NativeCompressor.openExternalUrl) {
        await NativeCompressor.openExternalUrl({ url: target });
        return;
      }
    } catch {
      // 回退到 WebView window.open
    }
    window.open(target, '_blank', 'noopener,noreferrer');
  };

  void syncNativeVersion();
  setTimeout(() => {
    void runUpdateCheck(true);
  }, 3500);

  const emit = () => {
    const snapshot = jobs.map((j) => ({ ...j }));
    listeners.forEach((cb) => cb(snapshot));
  };

  const patchJob = (id: string, patch: Partial<CompressionJob>) => {
    jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
    emit();
  };

  const ensureProgressListener = async () => {
    if (progressHandle) return;
    progressHandle = await NativeCompressor.addListener('progress', (event) => {
      patchJob(event.jobId, {
        progress: Math.max(0, Math.min(100, event.progress)),
        stageLabel: 'MediaCodec 硬编压制中',
      });
    });
  };

  const runJob = async (job: CompressionJob, settings: CompressionSettings) => {
    const uri = job.inputPath;
    try {
      patchJob(job.id, { status: 'probing', stageLabel: '读取视频信息', progress: 2 });
      const info = await NativeCompressor.probe({ uri });
      if (cancelledIds.has(job.id)) throw new Error('__cancelled__');
      patchJob(job.id, {
        originalSizeBytes: info.sizeBytes || job.originalSizeBytes,
        durationSec: info.durationSec,
        resolution: `${info.width}×${info.height}`,
      });

      const plan = planBitrate(
        {
          width: info.width,
          height: info.height,
          fps: info.fps,
          videoBitrate: info.videoBitrate,
          audioBitrate: info.audioBitrate,
          durationSec: info.durationSec,
          sizeBytes: info.sizeBytes || job.originalSizeBytes,
        },
        settings,
      );
      if (plan.shouldSkip) {
        patchJob(job.id, {
          status: 'skipped',
          stageLabel: '已跳过',
          progress: 100,
          message: plan.skipReason,
          finishedAt: Date.now(),
        });
        return;
      }

      await ensureProgressListener();
      patchJob(job.id, { status: 'encoding', stageLabel: 'MediaCodec 硬编压制中', progress: 5 });
      const baseName = job.fileName.replace(/\.[^.]+$/, '');
      const result = await NativeCompressor.startCompress({
        jobId: job.id,
        uri,
        outputName: `${baseName}_compressed.mp4`,
        codec: plan.codec,
        targetVideoBitrate: plan.targetVideoBitrate,
        outputWidth: plan.outputWidth,
        outputHeight: plan.outputHeight,
        frameRate: plan.frameRate,
        minSavingsPercent: settings.minSavingsPercent,
      });

      if (result.status === 'cancelled' || cancelledIds.has(job.id)) {
        patchJob(job.id, {
          status: 'cancelled',
          stageLabel: '已取消',
          message: '任务已取消',
          finishedAt: Date.now(),
        });
        return;
      }
      if (result.status === 'skipped') {
        patchJob(job.id, {
          status: 'skipped',
          stageLabel: '已跳过',
          progress: 100,
          message: result.message ?? plan.skipReason,
          finishedAt: Date.now(),
        });
        return;
      }

      const original = info.sizeBytes || job.originalSizeBytes;
      const output = result.outputSizeBytes;
      patchJob(job.id, {
        status: 'done',
        stageLabel: '完成',
        progress: 100,
        outputPath: result.outputUri,
        outputSizeBytes: output,
        savingsPercent:
          output !== null && original > 0
            ? Math.round((1 - output / original) * 1000) / 10
            : null,
        encoderUsed: result.encoderUsed,
        finishedAt: Date.now(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === '__cancelled__' || cancelledIds.has(job.id)) {
        patchJob(job.id, {
          status: 'cancelled',
          stageLabel: '已取消',
          message: '任务已取消',
          finishedAt: Date.now(),
        });
      } else {
        patchJob(job.id, {
          status: 'error',
          stageLabel: '出错',
          message,
          finishedAt: Date.now(),
        });
      }
    } finally {
      cancelledIds.delete(job.id);
    }
  };

  const pump = async (settings: CompressionSettings) => {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        const next = jobs.find((j) => j.status === 'queued');
        if (!next) break;
        if (cancelledIds.has(next.id)) {
          patchJob(next.id, {
            status: 'cancelled',
            stageLabel: '已取消',
            message: '任务已取消',
            finishedAt: Date.now(),
          });
          cancelledIds.delete(next.id);
          continue;
        }
        await runJob(next, settings);
      }
    } finally {
      pumping = false;
    }
  };

  const api: CoKitApi = {
    getCapabilities: async (): Promise<HardwareCapabilities> => {
      const caps = await NativeCompressor.getCapabilities();
      return {
        ffmpegPath: 'android-mediacodec',
        ffprobePath: 'android-mediacodec',
        ffmpegSource: 'system',
        ffmpegVersion: null,
        hasLibvmaf: false,
        encoders: {
          cpu: { h265: false, h264: false, av1: false },
          gpu: {
            h265: caps.hevcEncoder ? 'MediaCodec HEVC' : null,
            h264: caps.avcEncoder ? 'MediaCodec AVC' : null,
            av1: null,
          },
        },
        gpuVendor: 'none',
      };
    },
    getSettings: async () => loadSettings(),
    saveSettings: async (settings) => {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      return settings;
    },
    pickFiles: async () => {
      const { videos } = await NativeCompressor.pickVideos();
      videos.forEach((v) => knownRefs.set(v.uri, v));
      return videos.map((v) => v.uri);
    },
    pickFolder: async () => [],
    pickFfmpegBinary: async () => null,
    enqueuePaths: async (paths, settings) => {
      const added: CompressionJob[] = paths.map((uri) => {
        const ref = knownRefs.get(uri);
        jobSeq += 1;
        return {
          id: `mobile-${Date.now()}-${jobSeq}`,
          inputPath: uri,
          fileName: ref?.name ?? fileNameFromUri(uri),
          outputPath: null,
          status: 'queued',
          stageLabel: '排队中',
          progress: 0,
          originalSizeBytes: ref?.sizeBytes ?? 0,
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
      });
      jobs = [...jobs, ...added];
      emit();
      void pump(settings);
      return added;
    },
    getJobs: async () => jobs.map((j) => ({ ...j })),
    cancelJob: async (jobId) => {
      cancelledIds.add(jobId);
      const job = jobs.find((j) => j.id === jobId);
      if (job?.status === 'queued') {
        patchJob(jobId, {
          status: 'cancelled',
          stageLabel: '已取消',
          message: '任务已取消',
          finishedAt: Date.now(),
        });
        cancelledIds.delete(jobId);
      } else {
        await NativeCompressor.cancel({ jobId }).catch(() => undefined);
      }
    },
    removeJob: async (jobId) => {
      jobs = jobs.filter((j) => j.id !== jobId);
      emit();
    },
    clearFinished: async () => {
      jobs = jobs.filter((j) => ACTIVE.has(j.status));
      emit();
    },
    openFile: async (uri) => {
      await NativeCompressor.openFile({ uri });
    },
    showInFolder: async (uri) => {
      await NativeCompressor.openFile({ uri });
    },
    replaceOriginal: async () => ({
      ok: false,
      error: '手机端不替换原文件，压缩版已保存到相册 Movies/CoKit',
    }),
    getPathForFile: () => '',
    onJobsUpdated: (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    getUpdateState: async () => ({ ...updateState }),
    checkForUpdates: async () => runUpdateCheck(false),
    downloadUpdate: async () => {
      await openExternal(updateState.downloadUrl ?? GITHUB_RELEASES_PAGE);
      return { ...updateState };
    },
    installUpdate: async () => ({
      ok: false,
      error: '请在浏览器下载 APK 后点击安装',
    }),
    openUpdateDownload: async () => {
      await openExternal(updateState.downloadUrl ?? GITHUB_RELEASES_PAGE);
    },
    onUpdateStateChanged: (callback) => {
      updateListeners.add(callback);
      return () => {
        updateListeners.delete(callback);
      };
    },
  };

  return {
    kind: 'mobile',
    api,
    isReady: (capabilities) =>
      Boolean(capabilities?.encoders.gpu.h265 || capabilities?.encoders.gpu.h264),
    describe: (capabilities) => {
      if (!capabilities) return '正在检测 MediaCodec 硬件编码…';
      if (capabilities.encoders.gpu.h265) return 'MediaCodec H.265 硬编 · 输出到相册 Movies/CoKit';
      if (capabilities.encoders.gpu.h264) return 'MediaCodec H.264 硬编 · 输出到相册 Movies/CoKit';
      return '当前设备没有可用的硬件视频编码器';
    },
  };
}
