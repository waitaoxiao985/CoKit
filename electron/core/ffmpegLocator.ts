import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { FfmpegSource } from '../../shared/types';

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

export function findBinaryInEnvPath(
  binary: string,
  envPath: string | undefined = process.env.PATH ?? process.env.Path,
): string | null {
  if (!envPath) return null;
  const dirs = envPath
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);

  for (const dir of dirs) {
    const full = path.join(dir, binary);
    if (existsSync(full)) {
      return full;
    }
  }
  return null;
}

function findWindowsCommonLocations(binary: string): string | null {
  if (!isWin) return null;
  const localAppData = process.env.LOCALAPPDATA;
  const userProfile = process.env.USERPROFILE;
  const candidates: string[] = [];

  if (localAppData) {
    // WinGet links directory (standard for winget packages)
    candidates.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', binary));

    // WinGet Packages directory (e.g., Gyan.FFmpeg / BtbN.FFmpeg)
    const packagesDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (existsSync(packagesDir)) {
      try {
        for (const pkg of readdirSync(packagesDir)) {
          if (!/ffmpeg/i.test(pkg)) continue;
          const pkgRoot = path.join(packagesDir, pkg);
          candidates.push(path.join(pkgRoot, 'bin', binary));
          try {
            for (const sub of readdirSync(pkgRoot)) {
              candidates.push(path.join(pkgRoot, sub, 'bin', binary));
            }
          } catch {
            // ignore unreadable subdirs
          }
        }
      } catch {
        // ignore
      }
    }
  }

  if (userProfile) {
    candidates.push(path.join(userProfile, 'scoop', 'shims', binary));
  }
  candidates.push(
    path.join('C:\\', 'ffmpeg', 'bin', binary),
    path.join('C:\\', 'ProgramData', 'chocolatey', 'bin', binary),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function findSystemBinary(binary: string): string | null {
  return findBinaryInEnvPath(binary) ?? findWindowsCommonLocations(binary);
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

  const custom = options?.customFfmpegPath?.trim().replace(/^"+|"+$/g, '');
  if (custom) {
    candidates.push({ ffmpeg: custom, source: 'custom' });
  }

  for (const item of candidates) {
    if (existsSync(item.ffmpeg)) {
      const probe = siblingProbe(item.ffmpeg) ?? findSystemBinary(FFPROBE_BIN);
      return {
        ffmpegPath: item.ffmpeg,
        ffprobePath: probe,
        source: item.source,
      };
    }
  }

  const systemFfmpeg = findSystemBinary(FFMPEG_BIN);
  if (systemFfmpeg) {
    const systemProbe = siblingProbe(systemFfmpeg) ?? findSystemBinary(FFPROBE_BIN);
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
