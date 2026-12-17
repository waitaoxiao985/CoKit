import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  type CompressionJob,
  type CompressionSettings,
  type HardwareCapabilities,
  type UpdateState,
} from '../shared/types';
import { DropZone } from './components/DropZone';
import { PresetBar } from './components/PresetBar';
import { QueueList } from './components/QueueList';
import { UpdateBanner } from './components/UpdateBanner';
import { getPlatform } from './platform';

const platform = getPlatform();
const api = platform.api;
const ACTIVE_JOB_STATUSES = new Set(['queued', 'probing', 'searching', 'encoding', 'verifying']);

export const App: React.FC = () => {
  const [settings, setSettings] = useState<CompressionSettings>(DEFAULT_SETTINGS);
  const [capabilities, setCapabilities] = useState<HardwareCapabilities | null>(null);
  const [jobs, setJobs] = useState<CompressionJob[]>([]);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  useEffect(() => {
    let active = true;
    const init = async () => {
      const saved = await api.getSettings();
      if (!active) return;
      setSettings(saved);
      const [caps, existingJobs, initialUpdate] = await Promise.all([
        api.getCapabilities(saved.customFfmpegPath),
        api.getJobs(),
        api.getUpdateState(),
      ]);
      if (!active) return;
      setCapabilities(caps);
      setJobs(existingJobs);
      setUpdateState(initialUpdate);
    };
    void init();

    const unsubscribeJobs = api.onJobsUpdated((updated) => {
      setJobs(updated);
    });
    const unsubscribeUpdate = api.onUpdateStateChanged((next) => {
      setUpdateState((prev) => {
        if (
          next.status === 'downloaded' ||
          (next.status === 'available' && prev?.latestVersion !== next.latestVersion)
        ) {
          setBannerDismissed(false);
        }
        return next;
      });
    });
    return () => {
      active = false;
      unsubscribeJobs();
      unsubscribeUpdate();
    };
  }, []);

  const handleSettingsChange = async (next: CompressionSettings) => {
    const ffmpegChanged = next.customFfmpegPath !== settings.customFfmpegPath;
    setSettings(next);
    await api.saveSettings(next);
    if (ffmpegChanged) {
      const caps = await api.getCapabilities(next.customFfmpegPath);
      setCapabilities(caps);
    }
  };

  const handlePickFfmpeg = async () => {
    const picked = await api.pickFfmpegBinary();
    if (picked) {
      await handleSettingsChange({ ...settings, customFfmpegPath: picked });
    }
  };

  const handleEnqueue = async (paths: string[]) => {
    if (paths.length === 0) return;
    const added = await api.enqueuePaths(paths, settings);
    if (added.length === 0) {
      showToast('未发现新的可压缩视频文件');
    }
  };

  const handlePickFiles = async () => {
    const files = await api.pickFiles();
    await handleEnqueue(files);
  };

  const handlePickFolder = async () => {
    const folders = await api.pickFolder();
    await handleEnqueue(folders);
  };

  const handleReplaceOriginal = async (jobId: string) => {
    const res = await api.replaceOriginal(jobId);
    if (!res.ok) {
      showToast(res.error ?? '替换失败');
    } else {
      showToast('原文件已安全移入回收站，并替换为压缩版');
    }
  };

  const handleCheckUpdates = async () => {
    setBannerDismissed(false);
    const next = await api.checkForUpdates();
    setUpdateState(next);
    if (next.status === 'up-to-date') {
      showToast(`当前已是最新版本 v${next.currentVersion}`);
    }
  };

  const handleVersionPillClick = () => {
    if (!updateState || updateState.status === 'unsupported') return;
    if (
      bannerDismissed &&
      (updateState.status === 'available' ||
        updateState.status === 'downloaded' ||
        updateState.status === 'error')
    ) {
      setBannerDismissed(false);
      return;
    }
    if (updateState.status === 'downloading') return;
    if (updateState.status === 'available' || updateState.status === 'downloaded') {
      setBannerDismissed(false);
      return;
    }
    void handleCheckUpdates();
  };

  const handleDownloadUpdate = async () => {
    const next = await api.downloadUpdate();
    setUpdateState(next);
  };

  const handleInstallUpdate = async () => {
    const res = await api.installUpdate();
    if (!res.ok && res.error) {
      showToast(res.error);
    }
  };

  const envReady = platform.isReady(capabilities);
  const hasActiveJobs = jobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status));

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={16} />
          </div>
          <div>
            <div className="brand-title-row">
              <h1>CoKit</h1>
              {updateState && updateState.status !== 'unsupported' && (
                <button
                  type="button"
                  className={`version-pill ${
                    updateState.status === 'available' || updateState.status === 'downloaded'
                      ? 'version-pill--update'
                      : ''
                  }`}
                  onClick={handleVersionPillClick}
                  disabled={updateState.status === 'checking'}
                  title={
                    updateState.status === 'available'
                      ? `发现新版本 v${updateState.latestVersion}`
                      : updateState.status === 'downloaded'
                        ? `v${updateState.latestVersion} 已下载，点击查看更新`
                        : '点击检查更新'
                  }
                >
                  {updateState.status === 'checking' ? (
                    <Loader2 size={11} className="spin" />
                  ) : updateState.status === 'available' || updateState.status === 'downloaded' ? (
                    <ArrowUpCircle size={11} />
                  ) : (
                    <RefreshCw size={11} />
                  )}
                  <span>
                    v{updateState.currentVersion}
                    {updateState.status === 'checking'
                      ? ' 检查中'
                      : updateState.status === 'available' && updateState.latestVersion
                        ? ` → v${updateState.latestVersion}`
                        : updateState.status === 'downloaded'
                          ? ' · 可重启更新'
                          : ''}
                  </span>
                </button>
              )}
            </div>
            <p>{platform.kind === 'mobile' ? 'MediaCodec 硬编视频压缩' : 'VMAF 感知无损视频压缩'}</p>
          </div>
        </div>

        <div className={`env-pill ${envReady ? 'env-pill--ok' : 'env-pill--warn'}`}>
          {envReady ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          <span>{platform.describe(capabilities)}</span>
        </div>
      </header>

      <main className="app-main">
        {updateState && !bannerDismissed && (
          <UpdateBanner
            state={updateState}
            hasActiveJobs={hasActiveJobs}
            onRetryCheck={() => void handleCheckUpdates()}
            onDownload={() => void handleDownloadUpdate()}
            onInstall={() => void handleInstallUpdate()}
            onOpenDownload={() => void api.openUpdateDownload()}
            onDismiss={() => setBannerDismissed(true)}
          />
        )}

        <PresetBar
          platformKind={platform.kind}
          settings={settings}
          capabilities={capabilities}
          onChange={(next) => void handleSettingsChange(next)}
          onPickFfmpeg={() => void handlePickFfmpeg()}
        />

        <DropZone
          platformKind={platform.kind}
          compact={jobs.length > 0}
          disabled={!envReady}
          onPathsAdded={(paths) => void handleEnqueue(paths)}
          onPickFiles={() => void handlePickFiles()}
          onPickFolder={() => void handlePickFolder()}
        />

        <QueueList
          platformKind={platform.kind}
          jobs={jobs}
          onCancel={(id) => void api.cancelJob(id)}
          onRemove={(id) => void api.removeJob(id)}
          onClearFinished={() => void api.clearFinished()}
          onOpenFile={(p) => void api.openFile(p)}
          onShowInFolder={(p) => void api.showInFolder(p)}
          onReplaceOriginal={handleReplaceOriginal}
        />
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};

export default App;
