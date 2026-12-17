import { PIPELINE_STAGE_DEFS, VALID_REASONINGS } from '../db/constants.js';

export const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
  '.avi': 'video/x-msvideo',
  '.srt': 'text/plain; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ALLOWED_UPLOAD_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.ts', '.mts', '.m2ts']);
export const VALID_PRESETS = new Set(['gaming', 'irl', 'podcast', 'reaction', 'sports']);
export const VALID_REFRAMES = new Set(['dynamic_crop', 'blur_fit', 'center_crop', 'split_screen', 'speaker_aware', 'passthrough']);
export const VALID_DISCOVERY_MODES = new Set(['fixed', 'all_best', 'episodic']);
export const VALID_RENDER_POLICIES = new Set(['top_n', 'on_demand', 'all']);
export { VALID_REASONINGS };
export const VALID_SOURCE_QUALITIES = new Set(['360', '480', '720', '1080']);
export const VALID_SUBTITLE_STYLES = new Set(['karaoke', 'bold', 'clean', 'pop', 'glow', 'box', 'highlight', 'animated']);
export const VALID_CLIP_STATUSES = new Set(['pending', 'approved', 'rejected']);
export const STAGE_KEYS = PIPELINE_STAGE_DEFS.map(s => s.key);
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
