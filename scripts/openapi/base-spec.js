/**
 * OpenAPI 3.1 Base Specification for ClipSmith
 */

export const baseSpec = {
  openapi: '3.1.0',
  info: {
    title: 'ClipSmith API',
    version: '3.5.0',
    description: 'Local clip automation: ingest VODs, transcribe, score, render vertical Shorts, and publish to social accounts.',
    contact: {
      name: 'ClipSmith',
      url: 'https://github.com/debargha2000/clipping-automation-v1'
    },
    license: {
      name: 'MIT',
      url: 'https://opensource.org/licenses/MIT'
    }
  },
  servers: [
    { url: 'http://localhost:3001', description: 'Development server (default)' }
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'X-ClipSmith-Token',
        description: 'API token for mutating endpoints. Set CLIPSMITH_TOKEN in server env.'
      }
    },
    schemas: {},
    parameters: {},
    responses: {}
  },
  security: [{ ApiKeyAuth: [] }],
  paths: {},
  tags: [
    { name: 'jobs', description: 'Job CRUD and pipeline control' },
    { name: 'clips', description: 'Clip management, rendering, triage' },
    { name: 'hermes', description: 'Hermes scoring, calibration, memory' },
    { name: 'social', description: 'Social account connections, templates, publishing' },
    { name: 'publish', description: 'Publish queue, metrics, diagnostics' },
    { name: 'storage', description: 'File upload, media streaming, batch export' },
    { name: 'system', description: 'Health, diagnostics, configuration, webhooks' },
    { name: 'workspaces', description: 'Multi-user workspaces (enterprise)' },
    { name: 'studio', description: 'Brand kits, B-roll, voiceover, overlays' }
  ]
};

export const typeMap = {
  string: { type: 'string' },
  integer: { type: 'integer' },
  number: { type: 'number' },
  boolean: { type: 'boolean' },
  uuid: { type: 'string', format: 'uuid', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' },
  email: { type: 'string', format: 'email' },
  url: { type: 'string', format: 'uri' },
  datetime: { type: 'string', format: 'date-time' },
  enum: (values) => ({ type: 'string', enum: values }),
  array: (items) => ({ type: 'array', items }),
  object: (properties, required = []) => ({ type: 'object', properties, required })
};