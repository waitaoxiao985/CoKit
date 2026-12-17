import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { CoKitApi, CompressionJob, CompressionSettings, UpdateState } from '../shared/types';

const api: CoKitApi = {
  getCapabilities: (customFfmpegPath?: string) =>
    ipcRenderer.invoke('cokit:get-capabilities', customFfmpegPath),
  getSettings: () => ipcRenderer.invoke('cokit:get-settings'),
  saveSettings: (settings: CompressionSettings) =>
    ipcRenderer.invoke('cokit:save-settings', settings),
  pickFiles: () => ipcRenderer.invoke('cokit:pick-files'),
  pickFolder: () => ipcRenderer.invoke('cokit:pick-folder'),
  pickFfmpegBinary: () => ipcRenderer.invoke('cokit:pick-ffmpeg'),
  enqueuePaths: (paths: string[], settings: CompressionSettings) =>
    ipcRenderer.invoke('cokit:enqueue-paths', paths, settings),
  getJobs: () => ipcRenderer.invoke('cokit:get-jobs'),
  cancelJob: (jobId: string) => ipcRenderer.invoke('cokit:cancel-job', jobId),
  removeJob: (jobId: string) => ipcRenderer.invoke('cokit:remove-job', jobId),
  clearFinished: () => ipcRenderer.invoke('cokit:clear-finished'),
  openFile: (filePath: string) => ipcRenderer.invoke('cokit:open-file', filePath),
  showInFolder: (filePath: string) => ipcRenderer.invoke('cokit:show-in-folder', filePath),
  replaceOriginal: (jobId: string) => ipcRenderer.invoke('cokit:replace-original', jobId),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onJobsUpdated: (callback: (jobs: CompressionJob[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, jobs: CompressionJob[]) => {
      callback(jobs);
    };
    ipcRenderer.on('cokit:jobs-updated', listener);
    return () => {
      ipcRenderer.removeListener('cokit:jobs-updated', listener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke('cokit:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('cokit:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('cokit:download-update'),
  installUpdate: () => ipcRenderer.invoke('cokit:install-update'),
  openUpdateDownload: () => ipcRenderer.invoke('cokit:open-update-download'),
  onUpdateStateChanged: (callback: (state: UpdateState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => {
      callback(state);
    };
    ipcRenderer.on('cokit:update-state', listener);
    return () => {
      ipcRenderer.removeListener('cokit:update-state', listener);
    };
  },
};

contextBridge.exposeInMainWorld('cokit', api);
