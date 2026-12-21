-- Migration: Quản lý tương tác Zalo & Tối ưu chống trùng Database (2026-12-18)

CREATE TABLE IF NOT EXISTS "zalo_source_groups" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "group_id" TEXT NOT NULL,
  "name" TEXT,
  "total_members" INTEGER NOT NULL DEFAULT 0,
  "is_community" BOOLEAN NOT NULL DEFAULT false,
  "last_crawled_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_source_groups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_member_profiles" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "zalo_uid" TEXT NOT NULL,
  "global_id" TEXT,
  "display_name" TEXT,
  "zalo_name" TEXT,
  "avatar_url" TEXT,
  "phone" TEXT,
  "first_crawled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_crawled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consent_status" TEXT NOT NULL DEFAULT 'not_consented',
  "consent_updated_at" TIMESTAMP(3),
  "friend_status" TEXT NOT NULL DEFAULT 'not_friend',
  "friend_last_at" TIMESTAMP(3),
  "friend_account_id" TEXT,
  "message_status" TEXT NOT NULL DEFAULT 'not_sent',
  "message_last_at" TIMESTAMP(3),
  "message_account_id" TEXT,
  "last_interacted_account_id" TEXT,
  "last_interacted_at" TIMESTAMP(3),
  "interaction_count" INTEGER NOT NULL DEFAULT 0,
  "last_result" TEXT,
  "last_error_code" TEXT,
  "last_error_message" TEXT,
  "note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_member_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_member_group_memberships" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "member_profile_id" TEXT NOT NULL,
  "source_group_id" TEXT NOT NULL,
  "zalo_uid" TEXT NOT NULL,
  "group_id" TEXT NOT NULL,
  "crawled_by_account_id" TEXT,
  "is_admin" BOOLEAN NOT NULL DEFAULT false,
  "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_member_group_memberships_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_exclusion_entries" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "zalo_uid" TEXT NOT NULL,
  "reason" TEXT,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_exclusion_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_interaction_campaigns" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "action_type" TEXT NOT NULL DEFAULT 'message',
  "source_group_ids" JSONB NOT NULL DEFAULT '[]',
  "account_ids" JSONB NOT NULL DEFAULT '[]',
  "target_filters" JSONB NOT NULL DEFAULT '{}',
  "message_template" TEXT NOT NULL DEFAULT '',
  "max_contacts" INTEGER NOT NULL DEFAULT 50,
  "delay_min_sec" INTEGER NOT NULL DEFAULT 15,
  "delay_max_sec" INTEGER NOT NULL DEFAULT 30,
  "start_time" TEXT,
  "break_windows" JSONB NOT NULL DEFAULT '[]',
  "end_time" TEXT,
  "require_manual_friend_confirm" BOOLEAN NOT NULL DEFAULT true,
  "allow_auto_friend_api" BOOLEAN NOT NULL DEFAULT false,
  "state" TEXT NOT NULL DEFAULT 'draft',
  "total_targets" INTEGER NOT NULL DEFAULT 0,
  "processed_count" INTEGER NOT NULL DEFAULT 0,
  "success_count" INTEGER NOT NULL DEFAULT 0,
  "failed_count" INTEGER NOT NULL DEFAULT 0,
  "skipped_count" INTEGER NOT NULL DEFAULT 0,
  "manual_required_count" INTEGER NOT NULL DEFAULT 0,
  "not_consented_count" INTEGER NOT NULL DEFAULT 0,
  "opt_out_count" INTEGER NOT NULL DEFAULT 0,
  "cursor_index" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "started_at" TIMESTAMP(3),
  "paused_at" TIMESTAMP(3),
  "finished_at" TIMESTAMP(3),
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_interaction_campaigns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_interaction_logs" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "campaign_id" TEXT,
  "member_profile_id" TEXT,
  "zalo_account_id" TEXT,
  "account_name" TEXT,
  "recipient_uid" TEXT NOT NULL,
  "recipient_name" TEXT,
  "source_group_id" TEXT,
  "source_group_name" TEXT,
  "action_type" TEXT NOT NULL,
  "status_before" TEXT,
  "status_after" TEXT,
  "status" TEXT NOT NULL,
  "actual_result" TEXT,
  "error_code" TEXT,
  "error_message" TEXT,
  "duration_ms" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_interaction_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "zalo_crawl_stats" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "group_scan_id" TEXT,
  "zalo_account_id" TEXT,
  "total_read" INTEGER NOT NULL DEFAULT 0,
  "new_members" INTEGER NOT NULL DEFAULT 0,
  "existing_members" INTEGER NOT NULL DEFAULT 0,
  "updated_members" INTEGER NOT NULL DEFAULT 0,
  "new_memberships" INTEGER NOT NULL DEFAULT 0,
  "duplicate_skipped" INTEGER NOT NULL DEFAULT 0,
  "error_records" INTEGER NOT NULL DEFAULT 0,
  "unique_members_total" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_crawl_stats_pkey" PRIMARY KEY ("id")
);

-- Unique Constraints / Unique Indexes
CREATE UNIQUE INDEX IF NOT EXISTS "zalo_source_groups_org_id_group_id_key" ON "zalo_source_groups"("org_id", "group_id");
CREATE UNIQUE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_zalo_uid_key" ON "zalo_member_profiles"("org_id", "zalo_uid");
CREATE UNIQUE INDEX IF NOT EXISTS "zalo_member_group_memberships_org_id_zalo_uid_group_id_key" ON "zalo_member_group_memberships"("org_id", "zalo_uid", "group_id");
CREATE UNIQUE INDEX IF NOT EXISTS "zalo_exclusion_entries_org_id_zalo_uid_key" ON "zalo_exclusion_entries"("org_id", "zalo_uid");

-- Search & Filter Indexes
CREATE INDEX IF NOT EXISTS "zalo_source_groups_org_id_name_idx" ON "zalo_source_groups"("org_id", "name");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_consent_status_idx" ON "zalo_member_profiles"("org_id", "consent_status");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_friend_status_idx" ON "zalo_member_profiles"("org_id", "friend_status");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_message_status_idx" ON "zalo_member_profiles"("org_id", "message_status");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_last_result_idx" ON "zalo_member_profiles"("org_id", "last_result");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_last_interacted_account_id_idx" ON "zalo_member_profiles"("org_id", "last_interacted_account_id");
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_last_interacted_at_idx" ON "zalo_member_profiles"("org_id", "last_interacted_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_last_crawled_at_idx" ON "zalo_member_profiles"("org_id", "last_crawled_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_member_profiles_org_id_display_name_idx" ON "zalo_member_profiles"("org_id", "display_name");
CREATE INDEX IF NOT EXISTS "zalo_member_group_memberships_member_profile_id_idx" ON "zalo_member_group_memberships"("member_profile_id");
CREATE INDEX IF NOT EXISTS "zalo_member_group_memberships_source_group_id_idx" ON "zalo_member_group_memberships"("source_group_id");
CREATE INDEX IF NOT EXISTS "zalo_member_group_memberships_org_id_group_id_idx" ON "zalo_member_group_memberships"("org_id", "group_id");
CREATE INDEX IF NOT EXISTS "zalo_exclusion_entries_org_id_created_at_idx" ON "zalo_exclusion_entries"("org_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_interaction_campaigns_org_id_state_idx" ON "zalo_interaction_campaigns"("org_id", "state");
CREATE INDEX IF NOT EXISTS "zalo_interaction_campaigns_org_id_created_at_idx" ON "zalo_interaction_campaigns"("org_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_interaction_logs_org_id_created_at_idx" ON "zalo_interaction_logs"("org_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_interaction_logs_org_id_campaign_id_created_at_idx" ON "zalo_interaction_logs"("org_id", "campaign_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_interaction_logs_org_id_recipient_uid_action_type_stat_idx" ON "zalo_interaction_logs"("org_id", "recipient_uid", "action_type", "status");
CREATE INDEX IF NOT EXISTS "zalo_interaction_logs_org_id_zalo_account_id_status_idx" ON "zalo_interaction_logs"("org_id", "zalo_account_id", "status");
CREATE INDEX IF NOT EXISTS "zalo_interaction_logs_org_id_status_idx" ON "zalo_interaction_logs"("org_id", "status");
CREATE INDEX IF NOT EXISTS "zalo_crawl_stats_org_id_created_at_idx" ON "zalo_crawl_stats"("org_id", "created_at" DESC);

-- Foreign Keys
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_source_groups_org_id_fkey') THEN
    ALTER TABLE "zalo_source_groups" ADD CONSTRAINT "zalo_source_groups_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_member_profiles_org_id_fkey') THEN
    ALTER TABLE "zalo_member_profiles" ADD CONSTRAINT "zalo_member_profiles_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_member_group_memberships_org_id_fkey') THEN
    ALTER TABLE "zalo_member_group_memberships" ADD CONSTRAINT "zalo_member_group_memberships_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_member_group_memberships_member_profile_id_fkey') THEN
    ALTER TABLE "zalo_member_group_memberships" ADD CONSTRAINT "zalo_member_group_memberships_member_profile_id_fkey"
      FOREIGN KEY ("member_profile_id") REFERENCES "zalo_member_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_member_group_memberships_source_group_id_fkey') THEN
    ALTER TABLE "zalo_member_group_memberships" ADD CONSTRAINT "zalo_member_group_memberships_source_group_id_fkey"
      FOREIGN KEY ("source_group_id") REFERENCES "zalo_source_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_exclusion_entries_org_id_fkey') THEN
    ALTER TABLE "zalo_exclusion_entries" ADD CONSTRAINT "zalo_exclusion_entries_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_interaction_campaigns_org_id_fkey') THEN
    ALTER TABLE "zalo_interaction_campaigns" ADD CONSTRAINT "zalo_interaction_campaigns_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_interaction_logs_org_id_fkey') THEN
    ALTER TABLE "zalo_interaction_logs" ADD CONSTRAINT "zalo_interaction_logs_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_interaction_logs_campaign_id_fkey') THEN
    ALTER TABLE "zalo_interaction_logs" ADD CONSTRAINT "zalo_interaction_logs_campaign_id_fkey"
      FOREIGN KEY ("campaign_id") REFERENCES "zalo_interaction_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_interaction_logs_member_profile_id_fkey') THEN
    ALTER TABLE "zalo_interaction_logs" ADD CONSTRAINT "zalo_interaction_logs_member_profile_id_fkey"
      FOREIGN KEY ("member_profile_id") REFERENCES "zalo_member_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_interaction_logs_zalo_account_id_fkey') THEN
    ALTER TABLE "zalo_interaction_logs" ADD CONSTRAINT "zalo_interaction_logs_zalo_account_id_fkey"
      FOREIGN KEY ("zalo_account_id") REFERENCES "zalo_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'zalo_crawl_stats_org_id_fkey') THEN
    ALTER TABLE "zalo_crawl_stats" ADD CONSTRAINT "zalo_crawl_stats_org_id_fkey"
      FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
