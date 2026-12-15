import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GpuVendor, HardwareCapabilities } from '../../shared/types';
import { locateFfmpeg } from './ffmpegLocator';

const execFileAsync = promisify(execFile);

async function runText(bin: string, args: string[], timeout = 8000): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    return `${stdout}\n${stderr}`;
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
  }
}

async function testEncoderUsable(ffmpegPath: string, encoder: string): Promise<boolean> {
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x256:r=30:d=0.1',
        '-frames:v',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        encoder,
        '-f',
        'null',
        '-',
      ],
      { timeout: 6000 },
    );
    return true;
  } catch {
    return false;
  }
}

export async function probeHardwareCapabilities(options?: {
  customFfmpegPath?: string;
  resourcesPath?: string;
  appRoot?: string;
}): Promise<HardwareCapabilities> {
  const located = await locateFfmpeg(options);
  if (!located.ffmpegPath) {
    return {
      ffmpegPath: null,
      ffprobePath: null,
      ffmpegSource: 'missing',
      ffmpegVersion: null,
      hasLibvmaf: false,
      encoders: {
        cpu: { h265: false, h264: false, av1: false },
        gpu: { h265: null, h264: null, av1: null },
      },
      gpuVendor: 'none',
    };
  }

  const ffmpegPath = located.ffmpegPath;
  const [versionOut, filtersOut, encodersOut] = await Promise.all([
    runText(ffmpegPath, ['-version']),
    runText(ffmpegPath, ['-hide_banner', '-filters']),
    runText(ffmpegPath, ['-hide_banner', '-encoders']),
  ]);

  const versionMatch = versionOut.match(/ffmpeg version\s+([^\s]+)/i);
  const ffmpegVersion = versionMatch ? versionMatch[1] : null;
  const hasLibvmaf = /\blibvmaf\b/.test(filtersOut);

  const hasEnc = (name: string) => new RegExp(`\\b${name}\\b`).test(encodersOut);

  const cpu = {
    h265: hasEnc('libx265'),
    h264: hasEnc('libx264'),
    av1: hasEnc('libsvtav1'),
  };

  // Probe GPU encoders in priority order (NVENC -> QSV -> AMF) using an actual 1-frame smoke test
  const vendorCandidates: Array<{
    vendor: GpuVendor;
    h265: string;
    h264: string;
    av1: string;
  }> = [
    { vendor: 'nvidia', h265: 'hevc_nvenc', h264: 'h264_nvenc', av1: 'av1_nvenc' },
    { vendor: 'intel', h265: 'hevc_qsv', h264: 'h264_qsv', av1: 'av1_qsv' },
    { vendor: 'amd', h265: 'hevc_amf', h264: 'h264_amf', av1: 'av1_amf' },
  ];

  const gpu: { h265: string | null; h264: string | null; av1: string | null } = {
    h265: null,
    h264: null,
    av1: null,
  };
  let gpuVendor: GpuVendor = 'none';

  for (const vc of vendorCandidates) {
    const checks = await Promise.all([
      hasEnc(vc.h265) ? testEncoderUsable(ffmpegPath, vc.h265) : Promise.resolve(false),
      hasEnc(vc.h264) ? testEncoderUsable(ffmpegPath, vc.h264) : Promise.resolve(false),
      hasEnc(vc.av1) ? testEncoderUsable(ffmpegPath, vc.av1) : Promise.resolve(false),
    ]);

    if (checks[0] || checks[1] || checks[2]) {
      gpuVendor = vc.vendor;
      if (checks[0]) gpu.h265 = vc.h265;
      if (checks[1]) gpu.h264 = vc.h264;
      if (checks[2]) gpu.av1 = vc.av1;
      break;
    }
  }

  return {
    ffmpegPath,
    ffprobePath: located.ffprobePath,
    ffmpegSource: located.source,
    ffmpegVersion,
    hasLibvmaf,
    encoders: { cpu, gpu },
    gpuVendor,
  };
}
