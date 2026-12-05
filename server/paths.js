import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(PROJECT_ROOT, '.env.local'));
loadEnvFile(path.join(PROJECT_ROOT, '.env'));

export function getDataDirs() {
  const dataDir = path.resolve(process.env.CLIPSMITH_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  const jobsDir = path.join(dataDir, 'jobs');
  const uploadsDir = path.join(dataDir, 'uploads');
  const dbPath = path.join(dataDir, 'clipsmith.db');
  return { dataDir, jobsDir, uploadsDir, dbPath };
}

export function ensureDataDirs() {
  const dirs = getDataDirs();
  fs.mkdirSync(dirs.dataDir, { recursive: true });
  fs.mkdirSync(dirs.jobsDir, { recursive: true });
  fs.mkdirSync(dirs.uploadsDir, { recursive: true });
  return dirs;
}

function whichBinary(name) {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function resolveCandidate(envName, commandNames, extraPaths = []) {
  const envVal = process.env[envName]?.trim();
  if (envVal) {
    if (/^(none|off|disabled)$/i.test(envVal)) return null;
    const resolved = path.isAbsolute(envVal) ? envVal : path.resolve(PROJECT_ROOT, envVal);
    if (fs.existsSync(resolved)) return resolved;
    const onPath = whichBinary(envVal);
    if (onPath) return onPath;
  }
  for (const p of extraPaths) {
    if (p && fs.existsSync(p)) return p;
  }
  for (const name of commandNames) {
    const found = whichBinary(name);
    if (found) return found;
  }
  return null;
}

let _binaryCache = null;
let _binaryCacheKey = null;

export function clearBinaryCache() {
  _binaryCache = null;
  _binaryCacheKey = null;
}

export function resolveBinaries() {
  const cacheKey = [
    process.env.HERMES_BIN, process.env.PYTHON_BIN, process.env.FFMPEG_BIN,
    process.env.FFPROBE_BIN, process.env.YTDLP_BIN, process.env.LOCALAPPDATA,
    process.env.USERPROFILE, process.env.HOME, process.env.PATH,
  ].join('|');
  if (_binaryCache && _binaryCacheKey === cacheKey) return _binaryCache;

  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || process.env.HOME || '';

  const result = {
    hermes: resolveCandidate('HERMES_BIN', ['hermes', 'hermes.exe'], [
      path.join(localAppData, 'hermes', 'bin', 'hermes.exe'),
      path.join(userProfile, '.local', 'bin', 'hermes'),
      path.join(userProfile, '.hermes', 'bin', 'hermes.exe'),
      path.join(userProfile, '.hermes', 'bin', 'hermes'),
    ]),
    python: resolveCandidate('PYTHON_BIN', ['python', 'python3'], [
      path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe'),
      path.join(PROJECT_ROOT, '.venv', 'bin', 'python'),
    ]),
    ffmpeg: resolveCandidate('FFMPEG_BIN', ['ffmpeg', 'ffmpeg.exe'], [
      path.join(userProfile, '.local', 'bin', 'ffmpeg.exe'),
    ]),
    ffprobe: resolveCandidate('FFPROBE_BIN', ['ffprobe', 'ffprobe.exe'], [
      path.join(userProfile, '.local', 'bin', 'ffprobe.exe'),
    ]),
    ytdlp: resolveCandidate('YTDLP_BIN', ['yt-dlp', 'yt-dlp.exe'], [
      path.join(localAppData, 'Python', 'pythoncore-3.15-64', 'Scripts', 'yt-dlp.exe'),
      path.join(userProfile, '.local', 'bin', 'yt-dlp.exe'),
    ]),
  };
  _binaryCache = result;
  _binaryCacheKey = cacheKey;
  return result;
}
