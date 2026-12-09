import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDataDirs, resolveBinaries } from '../server/paths.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const children = [];
let stopping = false;

function checkPortFree(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

async function findAvailablePort(startPort) {
  for (let p = startPort; p < startPort + 25; p++) {
    if (await checkPortFree(p)) return p;
  }
  return 0;
}

function venvHasWhisper(py) {
  try {
    execFileSync(py, ['-c', 'import faster_whisper'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function resolveUvBin() {
  const localBin = process.platform === 'win32'
    ? path.join(process.env.USERPROFILE || '', '.local', 'bin', 'uv.exe')
    : path.join(process.env.HOME || '', '.local', 'bin', 'uv');
  return fs.existsSync(localBin) ? localBin : 'uv';
}

function pipInstallRequirements(venvPy) {
  const uvBin = resolveUvBin();
  const reqFile = path.join(root, 'requirements.txt');
  if (fs.existsSync(reqFile)) {
    execFileSync(uvBin, ['pip', 'install', '--python', venvPy, '-r', reqFile], { cwd: root, stdio: 'inherit' });
  } else {
    execFileSync(uvBin, ['pip', 'install', '--python', venvPy, 'faster-whisper'], { cwd: root, stdio: 'inherit' });
  }
}

function ensureNvidiaCudaWheels(venvPy) {
  if (process.platform !== 'win32' || process.env.WHISPER_DEVICE === 'cpu' || process.env.CLIPSMITH_SKIP_CUDA_SETUP === '1') return;
  const nvidiaDir = path.join(root, '.venv', 'Lib', 'site-packages', 'nvidia');
  if (fs.existsSync(path.join(nvidiaDir, 'cublas', 'bin')) && fs.existsSync(path.join(nvidiaDir, 'cudnn', 'bin'))) return;
  try {
    execFileSync('nvidia-smi', ['-L'], { stdio: 'ignore', timeout: 2500 });
  } catch {
    return;
  }
  try {
    console.log('[clipsmith] NVIDIA GPU detected — installing CUDA 12 libraries for faster-whisper…');
    execFileSync(resolveUvBin(), ['pip', 'install', '--python', venvPy, 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12'], { cwd: root, stdio: 'inherit' });
  } catch (err) {
    console.warn(`[clipsmith] CUDA wheel install skipped (will use CPU int8): ${err?.message || err}`);
  }
}

function ensurePythonVenv(bins) {
  const venvPy = process.platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');

  if (fs.existsSync(venvPy)) {
    if (!venvHasWhisper(venvPy)) {
      console.log('[clipsmith] .venv exists but faster-whisper is missing — installing Python deps…');
      pipInstallRequirements(venvPy);
    }
    ensureNvidiaCudaWheels(venvPy);
    return fs.existsSync(venvPy) ? venvPy : bins.python;
  }

  console.log('[clipsmith] .venv missing — bootstrapping Python 3.12 + faster-whisper via uv...');
  execFileSync(resolveUvBin(), ['venv', '.venv', '--python', '3.12'], { cwd: root, stdio: 'inherit' });
  pipInstallRequirements(venvPy);
  ensureNvidiaCudaWheels(venvPy);
  return fs.existsSync(venvPy) ? venvPy : bins.python;
}

function preflight() {
  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    console.error('[clipsmith] Dependencies missing. Run `npm install` first.');
    process.exit(1);
  }

  const dirs = ensureDataDirs();
  const bins = resolveBinaries();
  const py = ensurePythonVenv(bins);

  const summary = [
    `db=${path.relative(root, dirs.dbPath)}`,
    `ffmpeg=${bins.ffmpeg ? 'ok' : 'MISSING'}`,
    `ffprobe=${bins.ffprobe ? 'ok' : 'MISSING'}`,
    `yt-dlp=${bins.ytdlp ? 'ok' : 'MISSING'}`,
    `whisper-py=${py ? 'ok' : 'MISSING'}`,
    `hermes-cli=${bins.hermes ? 'ok' : 'fallback'}`,
  ].join(' | ');
  console.log(`[clipsmith] preflight: ${summary}`);
}

function killChild(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try { child.kill(); } catch {}
  }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    killChild(c);
  }
  process.exit(code);
}

function launch(name, cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
  });
  child.on('exit', code => {
    if (stopping) return;
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
    shutdown(code || 0);
  });
  children.push(child);
  return child;
}

async function waitForBackendHealth(port, serverProc) {
  const url = `http://127.0.0.1:${port}/api/health`;
  while (!stopping) {
    if (serverProc.exitCode !== null) {
      throw new Error(`Backend server exited early with code ${serverProc.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep polling until server binds
    }
    await new Promise(r => setTimeout(r, 150));
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));

async function main() {
  preflight();

  const desiredApiPort = Number(process.env.PORT || 3001);
  const apiPort = await findAvailablePort(desiredApiPort);
  if (!apiPort) {
    throw new Error(`No free local port found near ${desiredApiPort}`);
  }
  if (apiPort !== desiredApiPort) {
    console.log(`[clipsmith] port ${desiredApiPort} busy; using API port ${apiPort}`);
  }

  const runtimeToken = String(process.env.CLIPSMITH_TOKEN || '').trim() || crypto.randomBytes(24).toString('hex');
  const envPatch = { PORT: String(apiPort), CLIPSMITH_TOKEN: runtimeToken, VITE_CLIPSMITH_TOKEN: runtimeToken };
  const serverProc = launch('server', process.execPath, [path.join(root, 'server', 'index.js')], envPatch);
  await waitForBackendHealth(apiPort, serverProc);

  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteArgs = [viteBin, ...process.argv.slice(2)];
  launch('vite', process.execPath, viteArgs, envPatch);
}

main().catch(err => {
  console.error('[clipsmith] dev startup failed:', err.message);
  shutdown(1);
});
