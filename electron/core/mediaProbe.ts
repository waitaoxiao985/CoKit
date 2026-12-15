import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { MediaInfo } from '../../shared/types';

const execFileAsync = promisify(execFile);

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  bit_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    size?: string;
    bit_rate?: string;
  };
}

function parseFrameRate(rate?: string): number {
  if (!rate || rate === '0/0') return 0;
  const parts = rate.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  const direct = Number(rate);
  return Number.isFinite(direct) ? direct : 0;
}

function parseRotation(stream: FfprobeStream): number {
  if (stream.tags?.rotate) {
    const r = Number(stream.tags.rotate);
    if (Number.isFinite(r)) return Math.abs(r) % 360;
  }
  const side = stream.side_data_list?.find((item) => typeof item.rotation === 'number');
  if (side && typeof side.rotation === 'number') {
    return Math.abs(side.rotation) % 360;
  }
  return 0;
}

export async function probeMedia(ffprobePath: string, filePath: string): Promise<MediaInfo> {
  const fileStat = await stat(filePath);
  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
  );

  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('未检测到有效的视频流');
  }

  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationSec = Number(parsed.format?.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('无法解析视频时长');
  }

  const rotation = parseRotation(videoStream);
  const rawW = videoStream.width ?? 0;
  const rawH = videoStream.height ?? 0;
  const isRotated = rotation === 90 || rotation === 270;
  const width = isRotated ? rawH : rawW;
  const height = isRotated ? rawW : rawH;

  const fpsRaw = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate) || 30;
  const fps = Math.round(fpsRaw * 100) / 100;

  const videoBitrate = videoStream.bit_rate ? Number(videoStream.bit_rate) : null;
  const audioBitrate = audioStream?.bit_rate ? Number(audioStream.bit_rate) : null;

  return {
    path: filePath,
    sizeBytes: fileStat.size,
    durationSec,
    width,
    height,
    fps,
    videoCodec: videoStream.codec_name ?? 'unknown',
    videoBitrate: videoBitrate && Number.isFinite(videoBitrate) ? videoBitrate : null,
    audioCodec: audioStream?.codec_name ?? null,
    audioBitrate: audioBitrate && Number.isFinite(audioBitrate) ? audioBitrate : null,
    audioChannels: audioStream?.channels ?? null,
    rotation,
  };
}

export async function verifyOutputMedia(
  ffprobePath: string,
  original: MediaInfo,
  outputPath: string,
): Promise<MediaInfo> {
  const outInfo = await probeMedia(ffprobePath, outputPath);
  if (outInfo.sizeBytes <= 0) {
    throw new Error('输出文件为空');
  }
  const tolerance = Math.max(2.0, original.durationSec * 0.05);
  if (Math.abs(outInfo.durationSec - original.durationSec) > tolerance) {
    throw new Error(
      `输出视频时长异常（原 ${original.durationSec.toFixed(1)}s，输出 ${outInfo.durationSec.toFixed(1)}s）`,
    );
  }
  return outInfo;
}
