import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findBinaryInEnvPath, locateFfmpeg } from '../electron/core/ffmpegLocator';

describe('ffmpegLocator', () => {
  it('finds binaries inside PATH directories containing non-ASCII / CJK characters', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cokit-中文路径-'));
    try {
      const binName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
      const fakeBin = path.join(tmpDir, binName);
      await writeFile(fakeBin, '');

      const found = findBinaryInEnvPath(binName, `C:\\nonexistent${path.delimiter}"${tmpDir}"`);
      expect(found).toBe(fakeBin);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  // CI runner 上没有系统 FFmpeg，跳过；本机跑时照常验证
  it.skipIf(process.env.CI)('locates system FFmpeg on the current machine without GBK garbling', async () => {
    const res = await locateFfmpeg();
    expect(res.ffmpegPath).toBeTruthy();
    expect(res.ffprobePath).toBeTruthy();
  });
});
