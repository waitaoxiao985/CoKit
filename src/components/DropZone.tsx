import React, { useState } from 'react';
import { FolderOpen, Upload, Film } from 'lucide-react';

interface DropZoneProps {
  compact: boolean;
  disabled: boolean;
  onPathsAdded: (paths: string[]) => void;
  onPickFiles: () => void;
  onPickFolder: () => void;
}

export const DropZone: React.FC<DropZoneProps> = ({
  compact,
  disabled,
  onPathsAdded,
  onPickFiles,
  onPickFolder,
}) => {
  const [dragging, setDragging] = useState(false);

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!disabled) setDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;

    const files = Array.from(e.dataTransfer.files);
    const paths: string[] = [];
    for (const file of files) {
      const filePath = window.cokit.getPathForFile(file);
      if (filePath) paths.push(filePath);
    }
    if (paths.length > 0) {
      onPathsAdded(paths);
    }
  };

  return (
    <div
      className={`dropzone ${compact ? 'dropzone--compact' : ''} ${dragging ? 'dropzone--active' : ''} ${disabled ? 'dropzone--disabled' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="dropzone__content">
        <div className="dropzone__icon">
          <Upload size={compact ? 18 : 26} />
        </div>
        <div className="dropzone__text">
          <strong>{compact ? '继续拖入视频或文件夹加入队列' : '将视频文件或文件夹拖到这里'}</strong>
          {!compact && (
            <span>
              自动通过 VMAF 抽样测算最低体积参数，支持 MP4 / MOV / MKV / AVI / WEBM 等常见格式
            </span>
          )}
        </div>
      </div>

      <div className="dropzone__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={disabled}
          onClick={onPickFiles}
        >
          <Film size={15} />
          选择视频
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          disabled={disabled}
          onClick={onPickFolder}
        >
          <FolderOpen size={15} />
          选择文件夹
        </button>
      </div>
    </div>
  );
};
