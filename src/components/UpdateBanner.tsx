import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Download,
  ExternalLink,
  RotateCw,
  X,
} from 'lucide-react';
import type { UpdateState } from '../../shared/types';

interface UpdateBannerProps {
  state: UpdateState;
  hasActiveJobs: boolean;
  onRetryCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onOpenDownload: () => void;
  onDismiss: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  state,
  hasActiveJobs,
  onRetryCheck,
  onDownload,
  onInstall,
  onOpenDownload,
  onDismiss,
}) => {
  const [confirmRestart, setConfirmRestart] = useState(false);

  useEffect(() => {
    setConfirmRestart(false);
  }, [state.status, hasActiveJobs]);

  if (
    state.status !== 'available' &&
    state.status !== 'downloading' &&
    state.status !== 'downloaded' &&
    state.status !== 'error'
  ) {
    return null;
  }

  return (
    <section
      className={`panel update-banner ${
        state.status === 'error'
          ? 'update-banner--error'
          : state.status === 'downloaded'
            ? 'update-banner--ready'
            : ''
      }`}
      aria-live="polite"
    >
      <div className="update-banner__row">
        <div className="update-banner__info">
          <div className="update-banner__title">
            {state.status === 'error' ? (
              <AlertTriangle size={15} className="text-amber" />
            ) : state.status === 'downloading' ? (
              <Download size={15} className="text-accent" />
            ) : (
              <ArrowUpCircle size={15} className="text-green" />
            )}

            {state.status === 'available' && (
              <strong>发现新版本 v{state.latestVersion}</strong>
            )}
            {state.status === 'downloading' && (
              <strong>
                正在下载 v{state.latestVersion} · {state.progress ?? 0}%
              </strong>
            )}
            {state.status === 'downloaded' && (
              <strong>新版本 v{state.latestVersion} 已下载完成</strong>
            )}
            {state.status === 'error' && <strong>更新提示</strong>}
          </div>

          {state.status === 'available' && (state.releaseNotes || state.message) && (
            <p className="update-banner__desc">{state.message ?? state.releaseNotes}</p>
          )}
          {state.status === 'available' && state.message && state.releaseNotes && (
            <p className="update-banner__notes">{state.releaseNotes}</p>
          )}
          {state.status === 'downloaded' && (
            <p className="update-banner__desc">
              {hasActiveJobs
                ? '当前有视频正在压缩，立即重启会中断进行中的任务'
                : '重启应用即可自动安装并启动新版本'}
            </p>
          )}
          {state.status === 'error' && state.message && (
            <p className="update-banner__desc">{state.message}</p>
          )}
        </div>

        <div className="update-banner__actions">
          {state.status === 'available' && state.canAutoInstall && (
            <>
              <button type="button" className="btn btn--primary btn--mini" onClick={onDownload}>
                <Download size={13} />
                立即更新
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--mini"
                onClick={onOpenDownload}
                title="查看发布说明"
              >
                <ExternalLink size={13} />
                详情
              </button>
            </>
          )}

          {state.status === 'available' && !state.canAutoInstall && (
            <button type="button" className="btn btn--primary btn--mini" onClick={onOpenDownload}>
              <ExternalLink size={13} />
              前往下载
            </button>
          )}

          {state.status === 'downloaded' &&
            (hasActiveJobs ? (
              confirmRestart ? (
                <div className="confirm-inline">
                  <button type="button" className="btn btn--danger btn--mini" onClick={onInstall}>
                    确认中断并重启
                  </button>
                  <button
                    type="button"
                    className="btn btn--subtle btn--mini"
                    onClick={() => setConfirmRestart(false)}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn--primary btn--mini"
                  onClick={() => setConfirmRestart(true)}
                >
                  <RotateCw size={13} />
                  立即重启安装
                </button>
              )
            ) : (
              <button type="button" className="btn btn--primary btn--mini" onClick={onInstall}>
                <RotateCw size={13} />
                立即重启安装
              </button>
            ))}

          {state.status === 'error' && (
            <>
              <button type="button" className="btn btn--mini" onClick={onRetryCheck}>
                重试
              </button>
              <button type="button" className="btn btn--ghost btn--mini" onClick={onOpenDownload}>
                <ExternalLink size={13} />
                前往 GitHub
              </button>
            </>
          )}

          {state.status !== 'downloading' && (
            <button
              type="button"
              className="icon-btn"
              onClick={onDismiss}
              title="暂时收起"
              aria-label="暂时收起更新提示"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {state.status === 'downloading' && (
        <div className="progress-track">
          <div
            className="progress-fill progress-fill--encode"
            style={{ width: `${state.progress ?? 0}%` }}
          />
        </div>
      )}
    </section>
  );
};
