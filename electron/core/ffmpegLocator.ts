import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FfmpegSource } from '../../shared/types';

const execFileAsync = promisify(execFile);

export interface ResolvedFfmpeg {
  ffmpegPath: string | null;
  ffprobePath: string | null;
  source: FfmpegSource;
}

const isWin = process.platform === 'win32';
const FFMPEG_BIN = isWin ? 'ffmpeg.exe' : 'ffmpeg';
const FFPROBE_BIN = isWin ? 'ffprobe.exe' : 'ffprobe';

function siblingProbe(ffmpegPath: string): string | null {
  const candidate = path.join(path.dirname(ffmpegPath), FFPROBE_BIN);
  return existsSync(candidate) ? candidate : null;
}

async function findInPath(binary: string): Promise<string | null> {
  const finder = isWin ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(finder, [binary], { timeout: 5000 });
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && existsSync(line));
    return first ?? null;
  } catch {
    return null;
  }
}

export async function locateFfmpeg(options?: {
  customFfmpegPath?: string;
  resourcesPath?: string;
  appRoot?: string;
}): Promise<ResolvedFfmpeg> {
  const candidates: Array<{ ffmpeg: string; source: FfmpegSource }> = [];

  if (options?.resourcesPath) {
    candidates.push({
      ffmpeg: path.join(options.resourcesPath, 'ffmpeg', FFMPEG_BIN),
      source: 'bundled',
    });
  }
  if (options?.appRoot) {
    candidates.push({
      ffmpeg: path.join(options.appRoot, 'resources', 'ffmpeg', FFMPEG_BIN),
      source: 'bundled',
    });
  }

  const custom = options?.customFfmpegPath?.trim();
  if (custom) {
    candidates.push({ ffmpeg: custom, source: 'custom' });
  }

  for (const item of candidates) {
    if (existsSync(item.ffmpeg)) {
      const probe = siblingProbe(item.ffmpeg) ?? (await findInPath(FFPROBE_BIN));
      return {
        ffmpegPath: item.ffmpeg,
        ffprobePath: probe,
        source: item.source,
      };
    }
  }

  const systemFfmpeg = await findInPath(FFMPEG_BIN);
  if (systemFfmpeg) {
    const systemProbe = siblingProbe(systemFfmpeg) ?? (await findInPath(FFPROBE_BIN));
    return {
      ffmpegPath: systemFfmpeg,
      ffprobePath: systemProbe,
      source: 'system',
    };
  }

  return {
    ffmpegPath: null,
    ffprobePath: null,
    source: 'missing',
  };
}
