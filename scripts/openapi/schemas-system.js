/**
 * System/Utility API Schemas for ClipSmith
 */

export const systemSchemas = {
  UploadResponse: {
    type: 'object',
    properties: {
      file_path: { type: 'string' },
      file_name: { type: 'string' },
      file_size: { type: 'integer' },
      mime_type: { type: 'string' }
    }
  },

  HealthResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['healthy', 'degraded', 'unhealthy'] },
      timestamp: { type: 'string', format: 'date-time' },
      checks: {
        type: 'object',
        properties: {
          db: { type: 'object', properties: { ok: { type: 'boolean' }, latencyMs: { type: 'integer' } } },
          fs: { type: 'object', properties: { ok: { type: 'boolean' }, freeBytes: { type: 'integer' }, dataDir: { type: 'string' } } },
          hermes: { type: 'object', properties: { ok: { type: 'boolean' }, version: { type: 'string' }, model: { type: 'string' }, error: { type: 'string' } } },
          ffmpeg: { type: 'object', properties: { ok: { type: 'boolean' }, version: { type: 'string' }, encoders: { type: 'array', items: { type: 'string' } } } },
          whisper: { type: 'object', properties: { ok: { type: 'boolean' }, model: { type: 'string' }, cuda: { type: 'boolean' } } },
          socialVault: { type: 'object', properties: { ok: { type: 'boolean' }, keySource: { type: 'string', enum: ['env', 'file', 'auto'] } } }
        }
      }
    }
  },

  DiagnosticsResponse: {
    type: 'object',
    properties: {
      generatedAt: { type: 'string', format: 'date-time' },
      version: { type: 'string' },
      config: { type: 'object' },
      system: { type: 'object' },
      database: { type: 'object' },
      jobs: { type: 'object' },
      social: { type: 'object' },
      hermes: { type: 'object' }
    }
  },

  ErrorResponse: {
    type: 'object',
    properties: {
      error: { type: 'string' },
      code: { type: 'string' },
      statusCode: { type: 'integer' },
      details: { type: 'object', nullable: true }
    }
  },

  Webhook: {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string' },
      url: { type: 'string', format: 'uri' },
      events: { type: 'array', items: { type: 'string' } },
      active: { type: 'boolean' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' }
    }
  },

  PaginationParams: {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      offset: { type: 'integer', minimum: 0, default: 0 }
    }
  }
};