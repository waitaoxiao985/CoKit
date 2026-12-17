import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  fetchLatestGitHubRelease,
  formatReleaseNotes,
  isNewerVersion,
  isSafeGitHubUrl,
  normalizeVersion,
  parseGitHubReleasePayload,
  pickReleaseAssetUrl,
} from '../shared/update';

describe('shared update helpers', () => {
  it('normalizes and compares semantic versions', () => {
    expect(normalizeVersion(' v0.2.0 ')).toBe('0.2.0');
    expect(compareVersions('v0.2.1', '0.2.0')).toBe(1);
    expect(compareVersions('0.2.0', 'v0.2.0')).toBe(0);
    expect(compareVersions('0.10.0', '0.2.9')).toBe(1);
    expect(compareVersions('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.1')).toBe(1);

    expect(isNewerVersion('v0.2.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('v0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('v0.1.9', '0.2.0')).toBe(false);
  });

  it('formats HTML and array release notes cleanly', () => {
    expect(formatReleaseNotes('<p>修复&amp;优化 &lt;VMAF&gt;</p>')).toBe('修复&优化 <VMAF>');
    expect(
      formatReleaseNotes([
        { note: '<p>第一条</p>' },
        { note: '<p>第二条</p>' },
      ]),
    ).toBe('第一条\n第二条');
    expect(formatReleaseNotes('   ')).toBeNull();
  });

  it('validates GitHub URLs and selects matching release assets', () => {
    expect(isSafeGitHubUrl('https://github.com/waitaoxiao985/CoKit/releases')).toBe(true);
    expect(isSafeGitHubUrl('https://objects.githubusercontent.com/file.exe')).toBe(true);
    expect(isSafeGitHubUrl('http://github.com/waitaoxiao985/CoKit')).toBe(false);
    expect(isSafeGitHubUrl('https://evil.example.com/CoKit.exe')).toBe(false);

    const assets = [
      {
        name: 'CoKit-0.2.1-setup-x64.exe',
        browser_download_url: 'https://github.com/waitaoxiao985/CoKit/releases/download/v0.2.1/CoKit-0.2.1-setup-x64.exe',
      },
      {
        name: 'CoKit-0.2.1-portable-x64.exe',
        browser_download_url: 'https://github.com/waitaoxiao985/CoKit/releases/download/v0.2.1/CoKit-0.2.1-portable-x64.exe',
      },
      {
        name: 'CoKit-0.2.1-android.apk',
        browser_download_url: 'https://github.com/waitaoxiao985/CoKit/releases/download/v0.2.1/CoKit-0.2.1-android.apk',
      },
    ];

    expect(pickReleaseAssetUrl(assets, 'windows-setup')).toContain('setup-x64.exe');
    expect(pickReleaseAssetUrl(assets, 'windows-portable')).toContain('portable-x64.exe');
    expect(pickReleaseAssetUrl(assets, 'android')).toContain('android.apk');
  });

  it('parses GitHub release payloads and falls back to release page', () => {
    const parsed = parseGitHubReleasePayload(
      {
        tag_name: 'v0.2.1',
        html_url: 'https://github.com/waitaoxiao985/CoKit/releases/tag/v0.2.1',
        body: '新增自动更新支持',
        assets: [],
      },
      '0.2.0',
      'android',
    );
    expect(parsed.isUpdateAvailable).toBe(true);
    expect(parsed.latestVersion).toBe('0.2.1');
    expect(parsed.downloadUrl).toBe('https://github.com/waitaoxiao985/CoKit/releases/tag/v0.2.1');
    expect(parsed.releaseNotes).toBe('新增自动更新支持');
  });

  it('fetches latest GitHub release via injected fetchFn and handles HTTP errors', async () => {
    const okResult = await fetchLatestGitHubRelease({
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v0.3.0',
          html_url: 'https://github.com/waitaoxiao985/CoKit/releases/tag/v0.3.0',
          assets: [
            {
              name: 'CoKit-0.3.0-android.apk',
              browser_download_url: 'https://github.com/waitaoxiao985/CoKit/releases/download/v0.3.0/CoKit-0.3.0-android.apk',
            },
          ],
        }),
      }),
      currentVersion: '0.2.0',
      assetKind: 'android',
    });
    expect(okResult.isUpdateAvailable).toBe(true);
    expect(okResult.downloadUrl).toContain('CoKit-0.3.0-android.apk');

    await expect(
      fetchLatestGitHubRelease({
        fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }),
        currentVersion: '0.2.0',
        assetKind: 'windows-setup',
      }),
    ).rejects.toThrow('HTTP 503');
  });
});
