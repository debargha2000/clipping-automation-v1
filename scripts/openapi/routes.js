/**
 * OpenAPI Routes Barrel - Combines all route modules
 */

import { jobsRoutes } from './routes-jobs.js';
import { clipsRoutes } from './routes-clips.js';
import { hermesRoutes } from './routes-hermes.js';
import { socialRoutes } from './routes-social.js';
import { storageRoutes } from './routes-storage.js';
import { systemRoutes } from './routes-system.js';
import { studioRoutes } from './routes-studio.js';
import { workspacesRoutes } from './routes-workspaces.js';
import { growthRoutes } from './routes-growth.js';

export const routeDefinitions = [
  ...jobsRoutes,
  ...clipsRoutes,
  ...hermesRoutes,
  ...socialRoutes,
  ...storageRoutes,
  ...systemRoutes,
  ...studioRoutes,
  ...workspacesRoutes,
  ...growthRoutes
];