import { existsSync } from 'node:fs';
import path from 'node:path';
import { app, net, shell } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { UpdateState } from '../../shared/types';
import {
  GITHUB_OWNER,
  GITHUB_RELEASES_PAGE,
  GITHUB_REPO,
  fetchLatestGitHubRelease,
  formatReleaseNotes,
  isSafeGitHubUrl,
  normalizeVersion,
} from '../../shared/update';

const STARTUP_CHECK_DELAY_MS = 3500;

function formatUpdaterError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_TIMED_OUT|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|network|fetch failed|timeout/i.test(
      raw,
    )
  ) {
    return '网络连接失败，请稍后重试或前往 GitHub 下载';
  }
  if (/ERR_UPDATER_LATEST_VERSION_NOT_FOUND|404/i.test(raw)) {
    return '暂未找到已发布的版本信息';
  }
  return raw.length > 140 ? `${raw.slice(0, 137)}…` : raw;
}

function isMissingChannelFileError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' ||
    /ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|Cannot find .*latest.*\.yml/i.test(msg)
  );
}

export class AppUpdateManager {
  private readonly isPortable: boolean;
  private readonly canAutoInstall: boolean;
  private readonly onChange: (state: UpdateState) => void;
  private state: UpdateState;
  private checkInFlight: Promise<UpdateState> | null = null;
  private downloadInFlight: Promise<UpdateState> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private currentCheckSilent = false;
  private lastReportedPercent = -1;

  constructor(options: { onChange: (state: UpdateState) => void }) {
    this.onChange = options.onChange;
    this.isPortable = app.isPackaged && Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
    this.canAutoInstall = app.isPackaged && !this.isPortable;

    this.state = {
      status: 'idle',
      currentVersion: normalizeVersion(app.getVersion()),
      latestVersion: null,
      progress: null,
      releaseNotes: null,
      downloadUrl: null,
      canAutoInstall: this.canAutoInstall,
      message: null,
    };

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = this.canAutoInstall;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.allowPrerelease = false;
    if (app.isPackaged && !existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: GITHUB_OWNER,
        repo: GITHUB_REPO,
      });
    }
    autoUpdater.logger = {
      info: () => undefined,
      warn: (msg) => console.warn('[CoKit updater]', msg),
      error: (msg) => console.error('[CoKit updater]', msg),
    };

    this.bindEvents();
  }

  private bindEvents(): void {
    // 必须注册 error 监听，防止 EventEmitter 未捕获异常崩溃；具体错误提示由调用方 Promise 统一处理
    autoUpdater.on('error', () => undefined);

    autoUpdater.on('update-available', (info: UpdateInfo) => {
      const latestVersion = normalizeVersion(info.version);
      const tag = (info as UpdateInfo & { tag?: string }).tag ?? `v${latestVersion}`;
      const downloadUrl = this.isPortable
        ? `${GITHUB_RELEASES_PAGE}/download/${encodeURIComponent(tag)}/CoKit-${latestVersion}-portable-x64.exe`
        : `${GITHUB_RELEASES_PAGE}/tag/${encodeURIComponent(tag)}`;

      this.setState({
        status: 'available',
        latestVersion,
        progress: null,
        releaseNotes: formatReleaseNotes(info.releaseNotes),
        downloadUrl,
        canAutoInstall: this.canAutoInstall,
        message: this.isPortable ? '便携版需手动下载新版文件替换' : null,
      });
    });

    autoUpdater.on('update-not-available', () => {
      this.setState({
        status: 'up-to-date',
        latestVersion: this.state.currentVersion,
        progress: null,
        releaseNotes: null,
        downloadUrl: null,
        canAutoInstall: this.canAutoInstall,
        message: null,
      });
    });

    autoUpdater.on('download-progress', (info: ProgressInfo) => {
      const percent = Math.max(0, Math.min(100, Math.round(info.percent)));
      if (percent === this.lastReportedPercent && this.state.status === 'downloading') {
        return;
      }
      this.lastReportedPercent = percent;
      this.setState({
        status: 'downloading',
        progress: percent,
        message: null,
      });
    });

    autoUpdater.on('update-downloaded', (event) => {
      const latestVersion = normalizeVersion(event.version);
      this.lastReportedPercent = 100;
      this.setState({
        status: 'downloaded',
        latestVersion,
        progress: 100,
        releaseNotes: formatReleaseNotes(event.releaseNotes) ?? this.state.releaseNotes,
        canAutoInstall: this.canAutoInstall,
        message: null,
      });
    });
  }

  private setState(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch };
    this.onChange(this.getState());
    return this.getState();
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  scheduleStartupCheck(): void {
    if (this.startupTimer || !app.isPackaged) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkForUpdates({ silent: true });
    }, STARTUP_CHECK_DELAY_MS);
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
  }

  async checkForUpdates(options: { silent?: boolean } = {}): Promise<UpdateState> {
    const silent = options.silent ?? false;
    if (this.downloadInFlight || this.state.status === 'downloaded') {
      return this.getState();
    }
    if (this.checkInFlight) {
      if (!silent && this.currentCheckSilent) {
        this.currentCheckSilent = false;
        this.setState({ status: 'checking', progress: null, message: null });
      }
      return this.checkInFlight;
    }

    this.currentCheckSilent = silent;
    const promise = this.runCheck().finally(() => {
      if (this.checkInFlight === promise) {
        this.checkInFlight = null;
      }
    });
    this.checkInFlight = promise;
    return promise;
  }

  private async runCheck(): Promise<UpdateState> {
    if (!this.currentCheckSilent) {
      this.setState({ status: 'checking', progress: null, message: null });
    }

    if (!app.isPackaged) {
      return this.checkViaGitHubApi();
    }

    try {
      await autoUpdater.checkForUpdates();
      if (this.currentCheckSilent && this.state.status === 'up-to-date') {
        return this.setState({ status: 'idle', message: null });
      }
      return this.getState();
    } catch (err) {
      if (isMissingChannelFileError(err)) {
        return this.checkViaGitHubApi();
      }
      if (this.currentCheckSilent) {
        return this.setState({ status: 'idle', message: null });
      }
      return this.setState({
        status: 'error',
        progress: null,
        downloadUrl: this.state.downloadUrl ?? GITHUB_RELEASES_PAGE,
        message: formatUpdaterError(err),
      });
    }
  }

  private async checkViaGitHubApi(): Promise<UpdateState> {
    try {
      const assetKind = this.isPortable ? 'windows-portable' : 'windows-setup';
      const parsed = await fetchLatestGitHubRelease({
        fetchFn: (url, init) => net.fetch(url, init),
        currentVersion: this.state.currentVersion,
        assetKind,
        userAgent: `CoKit/${this.state.currentVersion}`,
      });

      if (parsed.isUpdateAvailable) {
        return this.setState({
          status: 'available',
          latestVersion: parsed.latestVersion,
          progress: null,
          releaseNotes: parsed.releaseNotes,
          downloadUrl: parsed.downloadUrl,
          canAutoInstall: false,
          message: !app.isPackaged
            ? '开发模式仅检测版本，请前往 GitHub 下载安装包'
            : this.isPortable
              ? '便携版需手动下载新版文件替换'
              : '该版本未包含自动更新清单，请前往 GitHub 下载',
        });
      }

      if (this.currentCheckSilent) {
        return this.setState({ status: 'idle', message: null });
      }
      return this.setState({
        status: 'up-to-date',
        latestVersion: parsed.latestVersion,
        progress: null,
        releaseNotes: null,
        downloadUrl: null,
        canAutoInstall: this.canAutoInstall,
        message: null,
      });
    } catch (err) {
      if (this.currentCheckSilent) {
        return this.setState({ status: 'idle', message: null });
      }
      return this.setState({
        status: 'error',
        progress: null,
        downloadUrl: GITHUB_RELEASES_PAGE,
        message: formatUpdaterError(err),
      });
    }
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (!this.canAutoInstall) {
      await this.openDownloadPage();
      return this.getState();
    }
    if (this.downloadInFlight) {
      return this.downloadInFlight;
    }
    if (this.state.status === 'downloaded') {
      return this.getState();
    }
    if (this.state.status !== 'available' && this.state.status !== 'error') {
      return this.getState();
    }

    this.lastReportedPercent = 0;
    this.setState({ status: 'downloading', progress: 0, message: null });

    const promise = autoUpdater
      .downloadUpdate()
      .then(() => this.getState())
      .catch((err) => {
        return this.setState({
          status: 'error',
          progress: null,
          downloadUrl: this.state.downloadUrl ?? GITHUB_RELEASES_PAGE,
          message: `下载更新失败：${formatUpdaterError(err)}`,
        });
      })
      .finally(() => {
        if (this.downloadInFlight === promise) {
          this.downloadInFlight = null;
        }
      });

    this.downloadInFlight = promise;
    return promise;
  }

  installUpdate(): { ok: boolean; error?: string } {
    if (!this.canAutoInstall || this.state.status !== 'downloaded') {
      return { ok: false, error: '当前没有可安装的更新包' };
    }
    setImmediate(() => {
      autoUpdater.quitAndInstall(true, true);
    });
    return { ok: true };
  }

  async openDownloadPage(): Promise<void> {
    const candidate = this.state.downloadUrl;
    const target = isSafeGitHubUrl(candidate) ? candidate : GITHUB_RELEASES_PAGE;
    await shell.openExternal(target);
  }
}
