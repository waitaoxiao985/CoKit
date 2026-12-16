import React, { useState } from 'react';
import {
  Play,
  FolderOpen,
  Trash2,
  X,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  SkipForward,
  ArrowRight,
  Loader2,
} from 'lucide-react';
import type { CompressionJob } from '../../shared/types';
import { formatBytes, formatDuration } from '../utils/format';
import type { PlatformKind } from '../platform';

interface QueueListProps {
  platformKind: PlatformKind;
  jobs: CompressionJob[];
  onCancel: (jobId: string) => void;
  onRemove: (jobId: string) => void;
  onClearFinished: () => void;
  onOpenFile: (filePath: string) => void;
  onShowInFolder: (filePath: string) => void;
  onReplaceOriginal: (jobId: string) => Promise<void>;
}

const ACTIVE_STATUSES = new Set(['queued', 'probing', 'searching', 'encoding', 'verifying']);

export const QueueList: React.FC<QueueListProps> = ({
  platformKind,
  jobs,
  onCancel,
  onRemove,
  onClearFinished,
  onOpenFile,
  onShowInFolder,
  onReplaceOriginal,
}) => {
  const isMobile = platformKind === 'mobile';
  const [confirmReplaceId, setConfirmReplaceId] = useState<string | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);

  if (jobs.length === 0) return null;

  const doneJobs = jobs.filter((j) => j.status === 'done' && j.outputSizeBytes !== null);
  const totalOrig = doneJobs.reduce((acc, j) => acc + j.originalSizeBytes, 0);
  const totalOut = doneJobs.reduce((acc, j) => acc + (j.outputSizeBytes ?? 0), 0);
  const totalSaved = Math.max(0, totalOrig - totalOut);
  const totalSavedPct = totalOrig > 0 ? Math.round((totalSaved / totalOrig) * 1000) / 10 : 0;
  const hasFinished = jobs.some((j) => !ACTIVE_STATUSES.has(j.status));

  const handleReplace = async (jobId: string) => {
    setReplacingId(jobId);
    try {
      await onReplaceOriginal(jobId);
    } finally {
      setReplacingId(null);
      setConfirmReplaceId(null);
    }
  };

  return (
    <section className="queue-section">
      <div className="queue-header">
        <div className="queue-summary">
          <span>任务队列（{jobs.length}）</span>
          {doneJobs.length > 0 && (
            <span className="summary-pill">
              已完成 {doneJobs.length} 个 · 共省 {formatBytes(totalSaved)}（-{totalSavedPct}%）
            </span>
          )}
        </div>
        {hasFinished && (
          <button type="button" className="btn btn--subtle" onClick={onClearFinished}>
            清理已完成
          </button>
        )}
      </div>

      <div className="job-list">
        {jobs.map((job) => {
          const isActive = ACTIVE_STATUSES.has(job.status);
          const isSearching = job.status === 'searching' || job.status === 'probing';
          const isEncoding = job.status === 'encoding' || job.status === 'verifying';

          return (
            <article key={job.id} className={`job-card job-card--${job.status}`}>
              <div className="job-top">
                <div className="job-title-wrap">
                  <span className="job-status-icon">
                    {isActive && <Loader2 size={16} className="spin" />}
                    {job.status === 'done' && <CheckCircle2 size={16} className="text-green" />}
                    {job.status === 'skipped' && <SkipForward size={16} className="text-amber" />}
                    {(job.status === 'error' || job.status === 'cancelled') && (
                      <AlertTriangle size={16} className="text-red" />
                    )}
                  </span>
                  <div className="job-info">
                    <div className="job-name" title={job.inputPath}>
                      {job.fileName}
                    </div>
                    <div className="job-meta">
                      <span>{formatBytes(job.originalSizeBytes)}</span>
                      {job.resolution && <span>{job.resolution}</span>}
                      {job.durationSec !== null && <span>{formatDuration(job.durationSec)}</span>}
                      {job.encoderUsed && <span>{job.encoderUsed}</span>}
                      {job.chosenQualityValue !== null && <span>Q={job.chosenQualityValue}</span>}
                    </div>
                  </div>
                </div>

                <div className="job-actions">
                  {isActive && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="取消任务"
                      onClick={() => onCancel(job.id)}
                    >
                      <X size={15} />
                    </button>
                  )}
                  {!isActive && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="从列表移除"
                      onClick={() => onRemove(job.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>

              {isActive && (
                <div className="job-progress-wrap">
                  <div className="stage-row">
                    <div className="stage-pills">
                      <span className={`stage-pill ${isSearching ? 'stage-pill--now' : job.status !== 'queued' ? 'stage-pill--done' : ''}`}>
                        {isMobile ? '1. 读取视频信息' : '1. VMAF 抽样寻优'}
                      </span>
                      <span className={`stage-pill ${isEncoding ? 'stage-pill--now' : ''}`}>
                        {isMobile ? '2. 硬编压制保存' : '2. 全片压制校验'}
                      </span>
                    </div>
                    <span className="stage-text">{job.stageLabel}</span>
                  </div>
                  <div className="progress-track">
                    <div
                      className={`progress-fill ${isSearching ? 'progress-fill--search' : 'progress-fill--encode'}`}
                      style={{ width: `${Math.max(4, job.progress)}%` }}
                    />
                  </div>
                  {job.searchAttempts.length > 0 && isSearching && (
                    <div className="attempt-row">
                      {job.searchAttempts.map((a, idx) => (
                        <span key={`${a.qualityValue}-${idx}`} className="attempt-chip">
                          Q{a.qualityValue} → VMAF {a.vmaf.toFixed(1)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {job.status === 'done' && job.outputPath && (
                <div className="job-result">
                  <div className="result-metrics">
                    <span className="size-compare">
                      {formatBytes(job.originalSizeBytes)}
                      <ArrowRight size={13} />
                      <strong>{formatBytes(job.outputSizeBytes)}</strong>
                    </span>
                    {job.savingsPercent !== null && (
                      <span className="badge badge--green">-{job.savingsPercent.toFixed(1)}%</span>
                    )}
                    {job.vmafScore !== null && (
                      <span className="badge badge--blue">VMAF {job.vmafScore.toFixed(1)}</span>
                    )}
                    {job.replacedOriginal && (
                      <span className="badge badge--muted">已替换原文件</span>
                    )}
                  </div>

                  <div className="result-actions">
                    <button
                      type="button"
                      className="btn btn--mini"
                      onClick={() => onOpenFile(job.outputPath!)}
                    >
                      <Play size={13} />
                      播放
                    </button>
                    {!isMobile && (
                    <button
                      type="button"
                      className="btn btn--mini"
                      onClick={() => onShowInFolder(job.outputPath!)}
                    >
                      <FolderOpen size={13} />
                      目录
                    </button>
                    )}
                    {!isMobile && !job.replacedOriginal && confirmReplaceId !== job.id && (
                      <button
                        type="button"
                        className="btn btn--mini btn--replace"
                        onClick={() => setConfirmReplaceId(job.id)}
                      >
                        <RefreshCw size={13} />
                        替换原文件
                      </button>
                    )}
                    {!isMobile && !job.replacedOriginal && confirmReplaceId === job.id && (
                      <span className="confirm-inline">
                        <button
                          type="button"
                          className="btn btn--mini btn--danger"
                          disabled={replacingId === job.id}
                          onClick={() => void handleReplace(job.id)}
                        >
                          {replacingId === job.id ? '替换中…' : '确认移入回收站并替换'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--mini"
                          onClick={() => setConfirmReplaceId(null)}
                        >
                          取消
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {(job.status === 'skipped' || job.status === 'error' || job.status === 'cancelled') &&
                job.message && <div className="job-message">{job.message}</div>}
            </article>
          );
        })}
      </div>
    </section>
  );
};
