ALTER TABLE zalo_source_groups
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS group_type INTEGER,
  ADD COLUMN IF NOT EXISTS lock_send_msg INTEGER,
  ADD COLUMN IF NOT EXISTS setting_raw JSONB,
  ADD COLUMN IF NOT EXISTS creator_uid TEXT,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS zalo_account_groups (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  zalo_account_id TEXT NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
  source_group_id TEXT NOT NULL REFERENCES zalo_source_groups(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  message_permission TEXT NOT NULL DEFAULT 'unknown',
  notification_status TEXT NOT NULL DEFAULT 'unknown',
  membership_status TEXT NOT NULL DEFAULT 'active',
  notify_consent TEXT NOT NULL DEFAULT 'not_consented',
  last_synced_at TIMESTAMP(3),
  left_at TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS zalo_account_groups_org_id_zalo_account_id_group_id_key
  ON zalo_account_groups (org_id, zalo_account_id, group_id);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_group_id_idx
  ON zalo_account_groups (org_id, group_id);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_zalo_account_id_idx
  ON zalo_account_groups (org_id, zalo_account_id);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_membership_status_idx
  ON zalo_account_groups (org_id, membership_status);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_message_permission_idx
  ON zalo_account_groups (org_id, message_permission);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_notification_status_idx
  ON zalo_account_groups (org_id, notification_status);
CREATE INDEX IF NOT EXISTS zalo_account_groups_org_id_notify_consent_idx
  ON zalo_account_groups (org_id, notify_consent);

CREATE TABLE IF NOT EXISTS zalo_group_batch_jobs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  target_account_group_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  account_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  state TEXT NOT NULL DEFAULT 'queued',
  total_count INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  cursor_index INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  started_at TIMESTAMP(3),
  paused_at TIMESTAMP(3),
  finished_at TIMESTAMP(3),
  created_by_id TEXT,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS zalo_group_batch_jobs_org_id_created_at_idx
  ON zalo_group_batch_jobs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_batch_jobs_org_id_state_idx
  ON zalo_group_batch_jobs (org_id, state);

CREATE TABLE IF NOT EXISTS zalo_group_action_logs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  batch_job_id TEXT REFERENCES zalo_group_batch_jobs(id) ON DELETE SET NULL,
  zalo_account_id TEXT REFERENCES zalo_accounts(id) ON DELETE SET NULL,
  account_name TEXT,
  source_group_id TEXT REFERENCES zalo_source_groups(id) ON DELETE SET NULL,
  group_id TEXT NOT NULL,
  group_name TEXT,
  action_type TEXT NOT NULL,
  status_before TEXT,
  status_after TEXT,
  result TEXT NOT NULL,
  actual_result TEXT,
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS zalo_group_action_logs_org_id_created_at_idx
  ON zalo_group_action_logs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_action_logs_org_id_zalo_account_id_created_at_idx
  ON zalo_group_action_logs (org_id, zalo_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_action_logs_org_id_group_id_created_at_idx
  ON zalo_group_action_logs (org_id, group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_action_logs_org_id_action_type_result_idx
  ON zalo_group_action_logs (org_id, action_type, result);

CREATE TABLE IF NOT EXISTS zalo_group_broadcast_campaigns (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  account_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_account_group_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  message_template TEXT NOT NULL DEFAULT '',
  image_attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  file_attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  announcement_hash TEXT NOT NULL,
  schedule_mode TEXT NOT NULL DEFAULT 'immediate',
  scheduled_at TIMESTAMP(3),
  delay_min_sec INTEGER NOT NULL DEFAULT 15,
  delay_max_sec INTEGER NOT NULL DEFAULT 30,
  state TEXT NOT NULL DEFAULT 'draft',
  total_selected INTEGER NOT NULL DEFAULT 0,
  eligible_count INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  pending_count INTEGER NOT NULL DEFAULT 0,
  cursor_index INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  started_at TIMESTAMP(3),
  paused_at TIMESTAMP(3),
  finished_at TIMESTAMP(3),
  created_by_id TEXT,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS zalo_group_broadcast_campaigns_org_id_state_idx
  ON zalo_group_broadcast_campaigns (org_id, state);
CREATE INDEX IF NOT EXISTS zalo_group_broadcast_campaigns_org_id_created_at_idx
  ON zalo_group_broadcast_campaigns (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS zalo_group_broadcast_logs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id TEXT REFERENCES zalo_group_broadcast_campaigns(id) ON DELETE SET NULL,
  zalo_account_id TEXT REFERENCES zalo_accounts(id) ON DELETE SET NULL,
  account_name TEXT,
  source_group_id TEXT REFERENCES zalo_source_groups(id) ON DELETE SET NULL,
  group_id TEXT NOT NULL,
  group_name TEXT,
  announcement_hash TEXT NOT NULL,
  message_content TEXT NOT NULL DEFAULT '',
  attachment_summary TEXT,
  status TEXT NOT NULL,
  actual_result TEXT,
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS zalo_group_broadcast_logs_org_id_created_at_idx
  ON zalo_group_broadcast_logs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_broadcast_logs_org_id_campaign_id_created_at_idx
  ON zalo_group_broadcast_logs (org_id, campaign_id, created_at DESC);
CREATE INDEX IF NOT EXISTS zalo_group_broadcast_logs_org_id_group_id_announcement_hash_status_idx
  ON zalo_group_broadcast_logs (org_id, group_id, announcement_hash, status);
CREATE INDEX IF NOT EXISTS zalo_group_broadcast_logs_org_id_zalo_account_id_status_idx
  ON zalo_group_broadcast_logs (org_id, zalo_account_id, status);
