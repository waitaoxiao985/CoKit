import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Cpu, Zap, SlidersHorizontal, FolderSearch } from 'lucide-react';
import {
  PRESET_VMAF_MAP,
  type CompressionSettings,
  type FpsCap,
  type HardwareCapabilities,
  type QualityPreset,
  type ResolutionCap,
  type SpeedPreset,
  type VideoCodec,
} from '../../shared/types';
import type { PlatformKind } from '../platform';

interface PresetBarProps {
  platformKind: PlatformKind;
  settings: CompressionSettings;
  capabilities: HardwareCapabilities | null;
  onChange: (next: CompressionSettings) => void;
  onPickFfmpeg: () => void;
}

const PRESETS: Array<{ id: QualityPreset; label: string; desc: string; vmaf: number }> = [
  { id: 'lossless', label: '视觉无损', desc: 'VMAF ≥ 95', vmaf: 95 },
  { id: 'balanced', label: '高清均衡', desc: 'VMAF ≥ 93', vmaf: 93 },
  { id: 'compact', label: '高压缩比', desc: 'VMAF ≥ 90', vmaf: 90 },
];

const CODECS: Array<{ id: VideoCodec; label: string; hint: string }> = [
  { id: 'h265', label: 'H.265', hint: '体积与兼容兼顾' },
  { id: 'h264', label: 'H.264', hint: '老设备/微信极限兼容' },
  { id: 'av1', label: 'AV1', hint: '本地极致归档' },
];

export const PresetBar: React.FC<PresetBarProps> = ({
  platformKind,
  settings,
  capabilities,
  onChange,
  onPickFfmpeg,
}) => {
  const [expanded, setExpanded] = useState(false);

  const isMobile = platformKind === 'mobile';
  const hasGpuForCodec = Boolean(capabilities?.encoders.gpu[settings.codec]);

  const update = (patch: Partial<CompressionSettings>) => {
    onChange({ ...settings, ...patch });
  };

  return (
    <section className="panel preset-panel">
      <div className="preset-row">
        <div className="control-group">
          <span className="control-label">画质锚定</span>
          <div className="segmented">
            {PRESETS.map((p) => {
              const active =
                settings.preset === p.id &&
                (settings.skipVmafSearch || settings.targetVmaf === p.vmaf);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-btn ${active ? 'seg-btn--active' : ''}`}
                  onClick={() => update({ preset: p.id, targetVmaf: PRESET_VMAF_MAP[p.id] })}
                  title={isMobile ? `${p.label}（BPP 码率策略）` : p.desc}
                >
                  <span>{p.label}</span>
                  {!isMobile && <small>{p.vmaf}</small>}
                </button>
              );
            })}
          </div>
        </div>

        <div className="control-group">
          <span className="control-label">编码格式</span>
          <div className="segmented">
            {CODECS.filter((c) => !isMobile || c.id !== 'av1').map((c) => (
              <button
                key={c.id}
                type="button"
                className={`seg-btn ${settings.codec === c.id ? 'seg-btn--active' : ''}`}
                onClick={() => {
                  const gpuSupported = Boolean(capabilities?.encoders.gpu[c.id]);
                  update({
                    codec: c.id,
                    encodeMode:
                      capabilities && settings.encodeMode === 'gpu' && !gpuSupported
                        ? 'cpu'
                        : settings.encodeMode,
                  });
                }}
                title={c.hint}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {!isMobile && (
        <div className="control-group">
          <span className="control-label">引擎</span>
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${settings.encodeMode === 'cpu' ? 'seg-btn--active' : ''}`}
              onClick={() => update({ encodeMode: 'cpu' })}
              title="CPU 软编：同 VMAF 下体积最小"
            >
              <Cpu size={13} />
              体积优先
            </button>
            <button
              type="button"
              className={`seg-btn ${settings.encodeMode === 'gpu' ? 'seg-btn--active' : ''}`}
              disabled={!hasGpuForCodec}
              onClick={() => update({ encodeMode: 'gpu' })}
              title={
                hasGpuForCodec
                  ? `GPU 硬件加速 (${capabilities?.encoders.gpu[settings.codec]})`
                  : `当前设备不支持 ${settings.codec.toUpperCase()} 硬件编码`
              }
            >
              <Zap size={13} />
              GPU 极速
            </button>
          </div>
        </div>

        )}

        <button
          type="button"
          className="btn btn--subtle advanced-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          <SlidersHorizontal size={14} />
          高级
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {expanded && (
        <div className="advanced-grid">
          {!isMobile && (
          <label className={`adv-item ${settings.skipVmafSearch ? 'adv-item--muted' : ''}`}>
            <div className="adv-head">
              <span>VMAF 目标底线</span>
              <strong>
                {settings.skipVmafSearch ? '已跳过抽样' : `${settings.targetVmaf} 分`}
              </strong>
            </div>
            <input
              type="range"
              min={85}
              max={98}
              step={1}
              disabled={settings.skipVmafSearch}
              value={settings.targetVmaf}
              onChange={(e) => update({ targetVmaf: Number(e.target.value) })}
            />
          </label>

          )}

          <label className="adv-item">
            <div className="adv-head">
              <span>防负优化跳过阈值</span>
              <strong>省不足 {settings.minSavingsPercent}% 跳过</strong>
            </div>
            <input
              type="range"
              min={0}
              max={40}
              step={5}
              value={settings.minSavingsPercent}
              onChange={(e) => update({ minSavingsPercent: Number(e.target.value) })}
            />
          </label>

          <div className="adv-selects-row adv-item--full">
            {!isMobile && (
            <label className="adv-item">
              <div className="adv-head">
                <span>编码速度</span>
              </div>
              <select
                value={settings.speedPreset}
                onChange={(e) => update({ speedPreset: e.target.value as SpeedPreset })}
              >
                <option value="fast">极速优先</option>
                <option value="balanced">均衡</option>
                <option value="thorough">极致体积</option>
              </select>
            </label>

            )}

            <label className="adv-item">
              <div className="adv-head">
                <span>分辨率封顶</span>
              </div>
              <select
                value={settings.resolutionCap}
                onChange={(e) => update({ resolutionCap: e.target.value as ResolutionCap })}
              >
                <option value="none">保持原分辨率</option>
                <option value="2160p">最高 4K (2160p)</option>
                <option value="1080p">最高 1080p</option>
                <option value="720p">最高 720p</option>
              </select>
            </label>

            <label className="adv-item">
              <div className="adv-head">
                <span>帧率封顶</span>
              </div>
              <select
                value={String(settings.fpsCap)}
                onChange={(e) => {
                  const v = e.target.value;
                  update({ fpsCap: v === 'none' ? 'none' : (Number(v) as FpsCap) });
                }}
              >
                <option value="none">保持原帧率</option>
                <option value="60">最高 60 fps</option>
                <option value="30">最高 30 fps</option>
              </select>
            </label>
          </div>

          {!isMobile && (
            <>
          <label className="adv-check adv-item--full">
            <input
              type="checkbox"
              checked={settings.skipVmafSearch}
              onChange={(e) => update({ skipVmafSearch: e.target.checked })}
            />
            <span>跳过 VMAF 抽样（快速直压，适合批量同规格视频）</span>
          </label>

          <label className="adv-check">
            <input
              type="checkbox"
              checked={settings.smartAudio}
              onChange={(e) => update({ smartAudio: e.target.checked })}
            />
            <span>智能音频瘦身（高码率转 AAC，低码率无损直通）</span>
          </label>

          <label className="adv-check">
            <input
              type="checkbox"
              checked={settings.keepMetadata}
              onChange={(e) => update({ keepMetadata: e.target.checked })}
            />
            <span>保留拍摄时间与元数据（默认输出 _compressed.mp4）</span>
          </label>

          <div className="adv-item adv-item--full">
            <div className="adv-head">
              <span>自定义 FFmpeg 路径（留空则自动探测内置或系统 PATH）</span>
            </div>
            <div className="path-picker">
              <input
                type="text"
                placeholder={capabilities?.ffmpegPath ?? '自动检测系统 FFmpeg'}
                value={settings.customFfmpegPath}
                onChange={(e) => update({ customFfmpegPath: e.target.value })}
              />
              <button type="button" className="btn btn--ghost" onClick={onPickFfmpeg}>
                <FolderSearch size={14} />
                浏览
              </button>
              {settings.customFfmpegPath && (
                <button
                  type="button"
                  className="btn btn--subtle"
                  onClick={() => update({ customFfmpegPath: '' })}
                >
                  重置
                </button>
              )}
            </div>
          </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
