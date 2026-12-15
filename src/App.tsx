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
      const saved = await window.cokit.getSettings();
      if (!active) return;
      setSettings(saved);
      const [caps, existingJobs] = await Promise.all([
        window.cokit.getCapabilities(saved.customFfmpegPath),
        window.cokit.getJobs(),
      ]);
      if (!active) return;
      setCapabilities(caps);
      setJobs(existingJobs);
    };
    void init();

    const unsubscribe = window.cokit.onJobsUpdated((updated) => {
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
    await window.cokit.saveSettings(next);
    if (ffmpegChanged) {
      const caps = await window.cokit.getCapabilities(next.customFfmpegPath);
      setCapabilities(caps);
    }
  };

  const handlePickFfmpeg = async () => {
    const picked = await window.cokit.pickFfmpegBinary();
    if (picked) {
      await handleSettingsChange({ ...settings, customFfmpegPath: picked });
    }
  };

  const handleEnqueue = async (paths: string[]) => {
    if (paths.length === 0) return;
    const added = await window.cokit.enqueuePaths(paths, settings);
    if (added.length === 0) {
      showToast('未发现新的可压缩视频文件');
    }
  };

  const handlePickFiles = async () => {
    const files = await window.cokit.pickFiles();
    await handleEnqueue(files);
  };

  const handlePickFolder = async () => {
    const folders = await window.cokit.pickFolder();
    await handleEnqueue(folders);
  };

  const handleReplaceOriginal = async (jobId: string) => {
    const res = await window.cokit.replaceOriginal(jobId);
    if (!res.ok) {
      showToast(res.error ?? '替换失败');
    } else {
      showToast('原文件已安全移入回收站，并替换为压缩版');
    }
  };

  const envReady = Boolean(capabilities?.ffmpegPath && capabilities?.hasLibvmaf);

  const envSummary = () => {
    if (!capabilities) return '正在检测本机 FFmpeg 与硬件…';
    if (!capabilities.ffmpegPath) return '未检测到 FFmpeg，请在“高级”中指定路径或安装 FFmpeg';
    if (!capabilities.hasLibvmaf) return '当前 FFmpeg 缺少 libvmaf 滤镜，请使用完整版 FFmpeg';
    const gpuText =
      capabilities.gpuVendor !== 'none'
        ? `${capabilities.gpuVendor.toUpperCase()} 硬编可用`
        : '仅 CPU 软编';
    return `FFmpeg ${capabilities.ffmpegVersion ?? ''} · libvmaf · ${gpuText}`;
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={16} />
          </div>
          <div>
            <h1>CoKit</h1>
            <p>VMAF 感知无损视频压缩</p>
          </div>
        </div>

        <div className={`env-pill ${envReady ? 'env-pill--ok' : 'env-pill--warn'}`}>
          {envReady ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          <span>{envSummary()}</span>
        </div>
      </header>

      <main className="app-main">
        <PresetBar
          settings={settings}
          capabilities={capabilities}
          onChange={(next) => void handleSettingsChange(next)}
          onPickFfmpeg={() => void handlePickFfmpeg()}
        />

        <DropZone
          compact={jobs.length > 0}
          disabled={!envReady}
          onPathsAdded={(paths) => void handleEnqueue(paths)}
          onPickFiles={() => void handlePickFiles()}
          onPickFolder={() => void handlePickFolder()}
        />

        <QueueList
          jobs={jobs}
          onCancel={(id) => void window.cokit.cancelJob(id)}
          onRemove={(id) => void window.cokit.removeJob(id)}
          onClearFinished={() => void window.cokit.clearFinished()}
          onOpenFile={(p) => void window.cokit.openFile(p)}
          onShowInFolder={(p) => void window.cokit.showInFolder(p)}
          onReplaceOriginal={handleReplaceOriginal}
        />
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};

export default App;
