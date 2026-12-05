import { handleJobActionRoutes } from './jobs-actions.js';
import { handleJobCrudRoutes } from './jobs-crud.js';
import { handleJobExportRoutes } from './jobs-export.js';

export async function handleJobRoutes(ctx) {
  if (await handleJobCrudRoutes(ctx)) return true;
  if (await handleJobActionRoutes(ctx)) return true;
  if (await handleJobExportRoutes(ctx)) return true;
  return false;
}
