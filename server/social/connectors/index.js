import { facebookConnector } from './meta-facebook.js';
import { instagramConnector } from './meta-instagram.js';
import { tiktokConnector } from './tiktok.js';
import { youtubeConnector } from './youtube.js';

const REGISTRY = {
  youtube: youtubeConnector,
  instagram: instagramConnector,
  facebook: facebookConnector,
  tiktok: tiktokConnector,
};

export function getConnector(platform) {
  const conn = REGISTRY[platform];
  if (!conn) throw new Error(`No social connector registered for platform "${platform}".`);
  return conn;
}
