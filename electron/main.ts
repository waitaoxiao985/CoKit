import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  type CompressionJob,
  type CompressionSettings,
  type HardwareCapabilities,
  type UpdateState,
} from '../shared/types';
import { probeHardwareCapabilities } from './core/hardwareProbe';
import { QueueManager } from './core/queueManager';
import { AppUpdateManager } from './core/updater';

let mainWindow: BrowserWindow | null = null;
let cachedCapabilities: { key: string; caps: HardwareCapabilities } | null = null;

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'cokit-settings.json');
}

async function loadSettings(): Promise<CompressionSettings> {
  const settingsPath = getSettingsPath();
  if (existsSync(settingsPath)) {
    try {
      const raw = await readFile(settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CompressionSettings>;
      return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      // Fall through to first-run defaults if settings file cannot be parsed
    }
  }
  try {
    const caps = await resolveCapabilities();
    if (caps.gpuVendor !== 'none' && caps.encoders.gpu[DEFAULT_SETTINGS.codec]) {
      return { ...DEFAULT_SETTINGS, encodeMode: 'gpu' };
    }
  } catch {
    // Ignore probe errors and fall back to defaults
  }
  return { ...DEFAULT_SETTINGS };
}

async function saveSettings(settings: CompressionSettings): Promise<CompressionSettings> {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  await writeFile(getSettingsPath(), JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

async function resolveCapabilities(customFfmpegPath?: string): Promise<HardwareCapabilities> {
  const key = customFfmpegPath?.trim() ?? '';
  if (cachedCapabilities && cachedCapabilities.key === key) {
    return cachedCapabilities.caps;
  }
  const caps = await probeHardwareCapabilities({
    customFfmpegPath: key || undefined,
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    appRoot: app.isPackaged ? undefined : app.getAppPath(),
  });
  cachedCapabilities = { key, caps };
  return caps;
}

const queue = new QueueManager({
  getCapabilities: resolveCapabilities,
  trashFile: async (filePath) => {
    await shell.trashItem(filePath);
  },
  onUpdate: (jobs: CompressionJob[]) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cokit:jobs-updated', jobs);
    }
  },
});

const updater = new AppUpdateManager({
  onChange: (state: UpdateState) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cokit:update-state', state);
    }
  },
});

function createWindow(): void {
  const iconCandidate = path.join(app.getAppPath(), 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 920,
    height: 740,
    minWidth: 740,
    minHeight: 580,
    title: 'CoKit',
    backgroundColor: '#0e1116',
    autoHideMenuBar: true,
    icon: existsSync(iconCandidate) ? iconCandidate : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.COKIT_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('cokit:get-capabilities', async (_event, customPath?: string) => {
    cachedCapabilities = null;
    return resolveCapabilities(customPath);
  });

  ipcMain.handle('cokit:get-settings', async () => loadSettings());

  ipcMain.handle('cokit:save-settings', async (_event, settings: CompressionSettings) => {
    cachedCapabilities = null;
    return saveSettings(settings);
  });

  ipcMain.handle('cokit:pick-files', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择视频文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '视频文件',
          extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'flv', 'ts', 'mts', 'wmv'],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('cokit:pick-folder', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择包含视频的文件夹',
      properties: ['openDirectory', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('cokit:pick-ffmpeg', async () => {
    const res = await dialog.showOpenDialog({
      title: '选择 ffmpeg 可执行文件',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'FFmpeg 可执行文件', extensions: ['exe'] }]
          : [{ name: '所有文件', extensions: ['*'] }],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle(
    'cokit:enqueue-paths',
    async (_event, paths: string[], settings: CompressionSettings) => {
      await saveSettings(settings);
      return queue.enqueuePaths(paths, settings);
    },
  );

  ipcMain.handle('cokit:get-jobs', async () => queue.getJobs());

  ipcMain.handle('cokit:cancel-job', async (_event, jobId: string) => {
    queue.cancelJob(jobId);
  });

  ipcMain.handle('cokit:remove-job', async (_event, jobId: string) => {
    queue.removeJob(jobId);
  });

  ipcMain.handle('cokit:clear-finished', async () => {
    queue.clearFinished();
  });

  ipcMain.handle('cokit:open-file', async (_event, filePath: string) => {
    await shell.openPath(filePath);
  });

  ipcMain.handle('cokit:show-in-folder', async (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('cokit:replace-original', async (_event, jobId: string) =>
    queue.replaceOriginal(jobId),
  );

  ipcMain.handle('cokit:get-update-state', async () => updater.getState());
  ipcMain.handle('cokit:check-updates', async () => updater.checkForUpdates({ silent: false }));
  ipcMain.handle('cokit:download-update', async () => updater.downloadUpdate());
  ipcMain.handle('cokit:install-update', async () => updater.installUpdate());
  ipcMain.handle('cokit:open-update-download', async () => updater.openDownloadPage());
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();
  updater.scheduleStartupCheck();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  updater.dispose();
  queue.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
