/**
 * Clips API Routes for ClipSmith
 */

export const clipsRoutes = [
  {
    method: 'patch',
    path: '/api/clips/{id}',
    tags: ['clips'],
    summary: 'Update clip (status, trim, framing, metadata)',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ClipUpdateRequest' } } } },
    responses: {
      '200': { description: 'Clip updated', content: { 'application/json': { schema: { $ref: '#/components/schemas/Clip' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Clip not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/clips/{id}/rerender',
    tags: ['clips'],
    summary: 'Re-render clip with optional draft settings',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reframe_mode: { type: 'string' }, subtitle_style: { type: 'string' }, framing_x: { type: 'number' } } } } } },
    responses: {
      '200': { description: 'Re-render queued', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Clip not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/clips/manual',
    tags: ['clips'],
    summary: 'Create manual clip from time window',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ManualClipRequest' } } } },
    responses: {
      '201': { description: 'Manual clip created', content: { 'application/json': { schema: { $ref: '#/components/schemas/Clip' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'post',
    path: '/api/jobs/{id}/clips/more',
    tags: ['clips'],
    summary: 'Generate more clips (next batch)',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/MoreClipsRequest' } } } },
    responses: {
      '200': { description: 'More clips generated', content: { 'application/json': { schema: { type: 'object', properties: { clips: { type: 'array', items: { $ref: '#/components/schemas/Clip' } } } } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Job not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },

  // Clip Preview / Media
  {
    method: 'get',
    path: '/api/media/{jobId}/{clipId}',
    tags: ['clips'],
    summary: 'Stream clip MP4 (supports Range requests)',
    parameters: [
      { name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'clipId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }
    ],
    responses: {
      '200': { description: 'Video stream', content: { 'video/mp4': {} } },
      '206': { description: 'Partial content (Range request)', content: { 'video/mp4': {} } },
      '404': { description: 'Clip not found or not rendered', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },
  {
    method: 'get',
    path: '/api/jobs/{id}/clips/{clipId}/subtitle',
    tags: ['clips'],
    summary: 'Download clip subtitle (ASS/SRT)',
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'clipId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'format', in: 'query', schema: { type: 'string', enum: ['ass', 'srt'] }, default: 'ass' }
    ],
    responses: {
      '200': { description: 'Subtitle file', content: { 'text/plain': {} } },
      '404': { description: 'Clip or subtitle not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  },

  // Transcript editing
  {
    method: 'patch',
    path: '/api/jobs/{id}/transcript/{segmentId}',
    tags: ['jobs'],
    summary: 'Edit transcript segment text',
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'segmentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }
    ],
    requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } } } },
    responses: {
      '200': { description: 'Segment updated', content: { 'application/json': { schema: { $ref: '#/components/schemas/TranscriptSegment' } } } },
      '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
      '404': { description: 'Job or segment not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
    }
  }
];