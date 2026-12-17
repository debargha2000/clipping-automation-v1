/**
 * OpenAPI Schemas Barrel - Combines all schema modules
 */

import { coreSchemas } from './schemas-core.js';
import { socialSchemas } from './schemas-social.js';
import { systemSchemas } from './schemas-system.js';

export const validatorSchemas = {
  ...coreSchemas,
  ...socialSchemas,
  ...systemSchemas
};