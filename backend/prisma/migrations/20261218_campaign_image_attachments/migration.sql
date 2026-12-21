ALTER TABLE zalo_interaction_campaigns
  ADD COLUMN IF NOT EXISTS image_attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
