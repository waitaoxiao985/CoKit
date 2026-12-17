export const GITHUB_OWNER = 'waitaoxiao985';
export const GITHUB_REPO = 'CoKit';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_LATEST_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

export type ReleaseAssetKind = 'android' | 'windows-portable' | 'windows-setup';

export interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

export interface ParsedReleaseInfo {
  isUpdateAvailable: boolean;
  latestVersion: string;
  tagName: string;
  releaseNotes: string | null;
  downloadUrl: string;
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

interface ParsedSemver {
  core: [number, number, number];
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split('+')[0] ?? '';
  if (!cleaned) return null;
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx === -1 ? cleaned : cleaned.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? '' : cleaned.slice(dashIdx + 1);
  const segments = corePart.split('.');
  if (segments.length === 0 || segments.length > 3) return null;
  const nums = [0, 0, 0];
  for (let i = 0; i < segments.length; i += 1) {
    if (!/^\d+$/.test(segments[i])) return null;
    nums[i] = Number(segments[i]);
  }
  const prerelease = prePart ? prePart.split('.').filter(Boolean) : [];
  return {
    core: [nums[0], nums[1], nums[2]],
    prerelease,
  };
}

function comparePrereleasePart(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff > 0 ? 1 : -1;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  return a === b ? 0 : a > b ? 1 : -1;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = normalizeVersion(a);
    const nb = normalizeVersion(b);
    return na === nb ? 0 : na > nb ? 1 : -1;
  }

  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i] !== pb.core[i]) {
      return pa.core[i] > pb.core[i] ? 1 : -1;
    }
  }

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const partA = pa.prerelease[i];
    const partB = pb.prerelease[i];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;
    const cmp = comparePrereleasePart(partA, partB);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function formatReleaseNotes(
  raw: string | Array<{ note?: string | null }> | null | undefined,
): string | null {
  if (!raw) return null;
  const combined = Array.isArray(raw)
    ? raw
        .map((entry) => entry.note ?? '')
        .filter(Boolean)
        .join('\n')
    : raw;
  const stripped = decodeBasicEntities(
    combined
      .replace(/<\/(?:p|div|li|h[1-6])>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  if (!stripped) return null;
  return stripped.length > 260 ? `${stripped.slice(0, 257)}…` : stripped;
}

export function isSafeGitHubUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'github.com' ||
        parsed.hostname === 'objects.githubusercontent.com' ||
        parsed.hostname.endsWith('.githubusercontent.com'))
    );
  } catch {
    return false;
  }
}

export function pickReleaseAssetUrl(
  assets: GitHubReleaseAsset[] | undefined,
  kind: ReleaseAssetKind,
): string | null {
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    const name = (asset.name ?? '').toLowerCase();
    const url = asset.browser_download_url;
    if (!name || !isSafeGitHubUrl(url)) continue;

    if (kind === 'android' && name.endsWith('.apk')) {
      return url;
    }
    if (kind === 'windows-portable' && name.endsWith('.exe') && name.includes('portable')) {
      return url;
    }
    if (kind === 'windows-setup' && name.endsWith('.exe') && !name.includes('portable')) {
      return url;
    }
  }
  return null;
}

export function parseGitHubReleasePayload(
  payload: unknown,
  currentVersion: string,
  assetKind: ReleaseAssetKind,
): ParsedReleaseInfo {
  if (!payload || typeof payload !== 'object') {
    throw new Error('GitHub 返回的更新信息格式无效');
  }
  const obj = payload as Record<string, unknown>;
  const rawTag = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  if (!rawTag) {
    throw new Error('未找到有效的发布版本号');
  }

  const latestVersion = normalizeVersion(rawTag);
  const assets = Array.isArray(obj.assets) ? (obj.assets as GitHubReleaseAsset[]) : undefined;
  const htmlUrl = typeof obj.html_url === 'string' && isSafeGitHubUrl(obj.html_url)
    ? obj.html_url
    : `${GITHUB_RELEASES_PAGE}/tag/${encodeURIComponent(rawTag)}`;
  const downloadUrl = pickReleaseAssetUrl(assets, assetKind) ?? htmlUrl;
  const body = typeof obj.body === 'string' ? obj.body : null;

  return {
    isUpdateAvailable: isNewerVersion(latestVersion, currentVersion),
    latestVersion,
    tagName: rawTag,
    releaseNotes: formatReleaseNotes(body),
    downloadUrl,
  };
}

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export async function fetchLatestGitHubRelease(options: {
  fetchFn: FetchLike;
  currentVersion: string;
  assetKind: ReleaseAssetKind;
  timeoutMs?: number;
  userAgent?: string;
}): Promise<ParsedReleaseInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (options.userAgent) {
    headers['User-Agent'] = options.userAgent;
  }
  try {
    const res = await options.fetchFn(GITHUB_LATEST_API_URL, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload: unknown = await res.json();
    return parseGitHubReleasePayload(payload, options.currentVersion, options.assetKind);
  } finally {
    clearTimeout(timer);
  }
}
