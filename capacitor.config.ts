import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.waitaoxiao.cokit',
  appName: 'CoKit',
  // 与 vite.config.ts 的 build.outDir 一致；vite base 已是 './'，
  // Electron loadFile 与 Capacitor WebView 均可相对路径加载。
  webDir: 'dist',
  android: {
    backgroundColor: '#0d1117',
  },
};

export default config;
