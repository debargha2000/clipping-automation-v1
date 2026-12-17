import { blueskyConnector } from './bluesky.js';
import { linkedinConnector } from './linkedin.js';
import { facebookConnector } from './meta-facebook.js';
import { instagramConnector } from './meta-instagram.js';
import { threadsConnector } from './threads.js';
import { tiktokConnector } from './tiktok.js';
import { xConnector } from './x.js';
import { youtubeConnector } from './youtube.js';

const REGISTRY = {
  youtube: youtubeConnector,
  instagram: instagramConnector,
  facebook: facebookConnector,
  tiktok: tiktokConnector,
  linkedin: linkedinConnector,
  threads: threadsConnector,
  bluesky: blueskyConnector,
  x: xConnector,
};

export function getConnector(platform) {
  const conn = REGISTRY[platform];
  if (!conn) throw new Error(`No social connector registered for platform "${platform}".`);
  return conn;
}
