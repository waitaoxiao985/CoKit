import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Sparkles } from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  type CompressionJob,
  type CompressionSettings,
  type HardwareCapabilities,
} from '../shared/types';
import { DropZone } from './components/DropZone';
import { PresetBar } from './components/PresetBar';
import { QueueList } from './components/QueueList';
import { getPlatform } from './platform';

const platform = getPlatform();
const api = platform.api;

export const App: React.FC = () => {
  const [settings, setSettings] = useState<CompressionSettings>(DEFAULT_SETTINGS);
  const [capabilities, setCapabilities] = useState<HardwareCapabilities | null>(null);
  const [jobs, setJobs] = useState<CompressionJob[]>([]);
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
      const [caps, existingJobs] = await Promise.all([
        api.getCapabilities(saved.customFfmpegPath),
        api.getJobs(),
      ]);
      if (!active) return;
      setCapabilities(caps);
      setJobs(existingJobs);
    };
    void init();

    const unsubscribe = api.onJobsUpdated((updated) => {
      setJobs(updated);
    });
    return () => {
      active = false;
      unsubscribe();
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

  const envReady = platform.isReady(capabilities);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={16} />
          </div>
          <div>
            <h1>CoKit</h1>
            <p>{platform.kind === 'mobile' ? 'MediaCodec 硬编视频压缩' : 'VMAF 感知无损视频压缩'}</p>
          </div>
        </div>

        <div className={`env-pill ${envReady ? 'env-pill--ok' : 'env-pill--warn'}`}>
          {envReady ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          <span>{platform.describe(capabilities)}</span>
        </div>
      </header>

      <main className="app-main">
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
