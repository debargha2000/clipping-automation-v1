/**
 * Social API Schemas for ClipSmith
 */

export const socialSchemas = {
  SocialAccountConnect: {
    type: 'object',
    required: ['platform'],
    properties: {
      platform: { type: 'string', enum: ['youtube', 'instagram', 'facebook', 'tiktok', 'linkedin', 'threads', 'bluesky', 'x'] },
      account_name: { type: 'string' },
      credentials: { type: 'object' }
    }
  },

  PublishTargetRequest: {
    type: 'object',
    required: ['clip_id', 'account_id'],
    properties: {
      clip_id: { type: 'string', format: 'uuid' },
      account_id: { type: 'string', format: 'uuid' },
      scheduled_at: { type: 'string', format: 'date-time', nullable: true },
      options: { type: 'object', nullable: true },
      template_override: { type: 'object', nullable: true }
    }
  }
};