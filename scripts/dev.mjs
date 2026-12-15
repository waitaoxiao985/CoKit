import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import esbuild from 'esbuild';
import { mkdirSync } from 'node:fs';
import electronPath from 'electron';

mkdirSync('dist-electron', { recursive: true });

const buildElectron = async () => {
  const common = {
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    sourcemap: true,
  };
  await Promise.all([
    esbuild.build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.cjs' }),
    esbuild.build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs' }),
  ]);
};

await buildElectron();

const server = await createServer({
  configFile: 'vite.config.ts',
});
await server.listen();
const address = server.resolvedUrls?.local[0] ?? 'http://localhost:5173';
console.log(`[CoKit] Vite dev server running at ${address}`);

const child = spawn(String(electronPath), ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    COKIT_DEV_URL: address,
  },
});

child.on('close', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
