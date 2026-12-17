export type VideoCodec = 'h265' | 'h264' | 'av1';
export type EncodeMode = 'cpu' | 'gpu';
export type QualityPreset = 'lossless' | 'balanced' | 'compact';
export type SpeedPreset = 'fast' | 'balanced' | 'thorough';
export type ResolutionCap = 'none' | '2160p' | '1080p' | '720p';
export type FpsCap = 'none' | 60 | 30;

export const PRESET_VMAF_MAP: Record<QualityPreset, number> = {
  lossless: 95,
  balanced: 93,
  compact: 90,
};

export interface CompressionSettings {
  preset: QualityPreset;
  targetVmaf: number;
  codec: VideoCodec;
  encodeMode: EncodeMode;
  speedPreset: SpeedPreset;
  skipVmafSearch: boolean;
  minSavingsPercent: number;
  resolutionCap: ResolutionCap;
  fpsCap: FpsCap;
  smartAudio: boolean;
  keepMetadata: boolean;
  customFfmpegPath: string;
}

export const DEFAULT_SETTINGS: CompressionSettings = {
  preset: 'balanced',
  targetVmaf: 93,
  codec: 'h265',
  encodeMode: 'cpu',
  speedPreset: 'fast',
  skipVmafSearch: false,
  minSavingsPercent: 15,
  resolutionCap: 'none',
  fpsCap: 'none',
  smartAudio: true,
  keepMetadata: true,
  customFfmpegPath: '',
};

export type FfmpegSource = 'bundled' | 'custom' | 'system' | 'missing';
export type GpuVendor = 'nvidia' | 'intel' | 'amd' | 'none';

export interface HardwareCapabilities {
  ffmpegPath: string | null;
  ffprobePath: string | null;
  ffmpegSource: FfmpegSource;
  ffmpegVersion: string | null;
  hasLibvmaf: boolean;
  encoders: {
    cpu: {
      h265: boolean;
      h264: boolean;
      av1: boolean;
    };
    gpu: {
      h265: string | null;
      h264: string | null;
      av1: string | null;
    };
  };
  gpuVendor: GpuVendor;
}

export interface MediaInfo {
  path: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  videoBitrate: number | null;
  audioCodec: string | null;
  audioBitrate: number | null;
  audioChannels: number | null;
  rotation: number;
}

export type JobStatus =
  | 'queued'
  | 'probing'
  | 'searching'
  | 'encoding'
  | 'verifying'
  | 'done'
  | 'skipped'
  | 'cancelled'
  | 'error';

export interface SearchAttempt {
  qualityValue: number;
  vmaf: number;
  predictedSavingsPercent: number;
}

export interface CompressionJob {
  id: string;
  inputPath: string;
  fileName: string;
  outputPath: string | null;
  status: JobStatus;
  stageLabel: string;
  progress: number;
  originalSizeBytes: number;
  outputSizeBytes: number | null;
  savingsPercent: number | null;
  vmafScore: number | null;
  chosenQualityValue: number | null;
  encoderUsed: string | null;
  durationSec: number | null;
  resolution: string | null;
  searchAttempts: SearchAttempt[];
  message: string | null;
  replacedOriginal: boolean;
  createdAt: number;
  finishedAt: number | null;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'unsupported'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  progress: number | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
  canAutoInstall: boolean;
  message: string | null;
}

export interface CoKitApi {
  getCapabilities: (customFfmpegPath?: string) => Promise<HardwareCapabilities>;
  getSettings: () => Promise<CompressionSettings>;
  saveSettings: (settings: CompressionSettings) => Promise<CompressionSettings>;
  pickFiles: () => Promise<string[]>;
  pickFolder: () => Promise<string[]>;
  pickFfmpegBinary: () => Promise<string | null>;
  enqueuePaths: (paths: string[], settings: CompressionSettings) => Promise<CompressionJob[]>;
  getJobs: () => Promise<CompressionJob[]>;
  cancelJob: (jobId: string) => Promise<void>;
  removeJob: (jobId: string) => Promise<void>;
  clearFinished: () => Promise<void>;
  openFile: (filePath: string) => Promise<void>;
  showInFolder: (filePath: string) => Promise<void>;
  replaceOriginal: (jobId: string) => Promise<{ ok: boolean; error?: string; job?: CompressionJob }>;
  getPathForFile: (file: File) => string;
  onJobsUpdated: (callback: (jobs: CompressionJob[]) => void) => () => void;
  getUpdateState: () => Promise<UpdateState>;
  checkForUpdates: () => Promise<UpdateState>;
  downloadUpdate: () => Promise<UpdateState>;
  installUpdate: () => Promise<{ ok: boolean; error?: string }>;
  openUpdateDownload: () => Promise<void>;
  onUpdateStateChanged: (callback: (state: UpdateState) => void) => () => void;
}
