-- Migration: Module Zalo Auto Reply Bot (additive, idempotent)
-- Tables: zalo_bot_configs, zalo_bot_keyword_rules, zalo_bot_knowledge_bases,
--         zalo_bot_knowledge_items, zalo_bot_conversation_states, zalo_bot_activity_logs

CREATE TABLE IF NOT EXISTS "zalo_bot_configs" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "zalo_account_id" TEXT,
  "is_system_default" BOOLEAN NOT NULL DEFAULT false,
  "override_default" BOOLEAN NOT NULL DEFAULT false,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "reply_mode" TEXT NOT NULL DEFAULT 'hybrid',
  "ai_provider" TEXT NOT NULL DEFAULT 'openai',
  "ai_base_url" TEXT,
  "ai_api_key_encrypted" TEXT,
  "ai_model" TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  "system_prompt" TEXT NOT NULL DEFAULT 'Bạn là trợ lý CSKH chuyên nghiệp, trả lời ngắn gọn, lịch sự bằng tiếng Việt và chỉ dựa trên thông tin được cung cấp.',
  "max_reply_length" INTEGER NOT NULL DEFAULT 500,
  "max_history_messages" INTEGER NOT NULL DEFAULT 10,
  "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  "greeting_message" TEXT NOT NULL DEFAULT '',
  "off_hours_message" TEXT NOT NULL DEFAULT '',
  "staff_busy_message" TEXT NOT NULL DEFAULT '',
  "fallback_message" TEXT NOT NULL DEFAULT '',
  "handoff_message" TEXT NOT NULL DEFAULT 'Em xin phép chuyển thông tin sang nhân viên hỗ trợ mình ngay ạ.',
  "working_hours_enabled" BOOLEAN NOT NULL DEFAULT false,
  "working_hours_json" JSONB NOT NULL DEFAULT '{"timezone":"+07:00","days":[1,2,3,4,5,6],"start":"08:00","end":"18:00"}'::jsonb,
  "staff_busy_mode" BOOLEAN NOT NULL DEFAULT false,
  "reply_private_messages" BOOLEAN NOT NULL DEFAULT true,
  "reply_group_messages" BOOLEAN NOT NULL DEFAULT false,
  "allowed_group_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "group_require_mention_or_command" BOOLEAN NOT NULL DEFAULT true,
  "group_trigger_keywords" JSONB NOT NULL DEFAULT '["/bot","@bot"]'::jsonb,
  "excluded_user_uids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "excluded_group_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "use_shared_knowledge" BOOLEAN NOT NULL DEFAULT true,
  "knowledge_base_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "strict_knowledge_only" BOOLEAN NOT NULL DEFAULT true,
  "handoff_auto_pause_minutes" INTEGER NOT NULL DEFAULT 60,
  "log_retention_days" INTEGER NOT NULL DEFAULT 90,
  "reply_cooldown_sec" INTEGER NOT NULL DEFAULT 3,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_configs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_configs_zalo_account_id_fkey" FOREIGN KEY ("zalo_account_id") REFERENCES "zalo_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "zalo_bot_configs_zalo_account_id_key" ON "zalo_bot_configs"("zalo_account_id");
CREATE UNIQUE INDEX IF NOT EXISTS "zalo_bot_configs_org_id_zalo_account_id_key" ON "zalo_bot_configs"("org_id", "zalo_account_id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_zalo_bot_configs_org_default" ON "zalo_bot_configs"("org_id") WHERE "zalo_account_id" IS NULL;
CREATE INDEX IF NOT EXISTS "zalo_bot_configs_org_id_enabled_idx" ON "zalo_bot_configs"("org_id", "enabled");
CREATE INDEX IF NOT EXISTS "zalo_bot_configs_org_id_is_system_default_idx" ON "zalo_bot_configs"("org_id", "is_system_default");

CREATE TABLE IF NOT EXISTS "zalo_bot_keyword_rules" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "bot_config_id" TEXT,
  "name" TEXT NOT NULL,
  "keywords" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "match_type" TEXT NOT NULL DEFAULT 'contains',
  "reply_content" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_keyword_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_keyword_rules_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_keyword_rules_bot_config_id_fkey" FOREIGN KEY ("bot_config_id") REFERENCES "zalo_bot_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "zalo_bot_keyword_rules_org_id_enabled_priority_idx" ON "zalo_bot_keyword_rules"("org_id", "enabled", "priority");
CREATE INDEX IF NOT EXISTS "zalo_bot_keyword_rules_org_id_bot_config_id_idx" ON "zalo_bot_keyword_rules"("org_id", "bot_config_id");

CREATE TABLE IF NOT EXISTS "zalo_bot_knowledge_bases" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "bot_config_id" TEXT,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'general',
  "description" TEXT,
  "is_shared" BOOLEAN NOT NULL DEFAULT true,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_knowledge_bases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_knowledge_bases_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_knowledge_bases_bot_config_id_fkey" FOREIGN KEY ("bot_config_id") REFERENCES "zalo_bot_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "zalo_bot_knowledge_bases_org_id_is_shared_enabled_idx" ON "zalo_bot_knowledge_bases"("org_id", "is_shared", "enabled");
CREATE INDEX IF NOT EXISTS "zalo_bot_knowledge_bases_org_id_bot_config_id_idx" ON "zalo_bot_knowledge_bases"("org_id", "bot_config_id");

CREATE TABLE IF NOT EXISTS "zalo_bot_knowledge_items" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "knowledge_base_id" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'faq',
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "keywords" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "source_file" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_knowledge_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_knowledge_items_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_knowledge_items_knowledge_base_id_fkey" FOREIGN KEY ("knowledge_base_id") REFERENCES "zalo_bot_knowledge_bases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "zalo_bot_knowledge_items_org_id_knowledge_base_id_enabled_idx" ON "zalo_bot_knowledge_items"("org_id", "knowledge_base_id", "enabled");
CREATE INDEX IF NOT EXISTS "zalo_bot_knowledge_items_org_id_category_idx" ON "zalo_bot_knowledge_items"("org_id", "category");

CREATE TABLE IF NOT EXISTS "zalo_bot_conversation_states" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "zalo_account_id" TEXT NOT NULL,
  "bot_enabled" BOOLEAN NOT NULL DEFAULT true,
  "needs_human" BOOLEAN NOT NULL DEFAULT false,
  "needs_human_reason" TEXT,
  "human_takeover_at" TIMESTAMP(3),
  "human_takeover_by_user_id" TEXT,
  "bot_paused_until" TIMESTAMP(3),
  "last_bot_reply_at" TIMESTAMP(3),
  "last_bot_status" TEXT,
  "last_inbound_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_conversation_states_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_conversation_states_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_conversation_states_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_conversation_states_zalo_account_id_fkey" FOREIGN KEY ("zalo_account_id") REFERENCES "zalo_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "zalo_bot_conversation_states_conversation_id_key" ON "zalo_bot_conversation_states"("conversation_id");
CREATE INDEX IF NOT EXISTS "zalo_bot_conversation_states_org_id_zalo_account_id_idx" ON "zalo_bot_conversation_states"("org_id", "zalo_account_id");
CREATE INDEX IF NOT EXISTS "zalo_bot_conversation_states_org_id_needs_human_idx" ON "zalo_bot_conversation_states"("org_id", "needs_human");
CREATE INDEX IF NOT EXISTS "zalo_bot_conversation_states_org_id_bot_paused_until_idx" ON "zalo_bot_conversation_states"("org_id", "bot_paused_until");

CREATE TABLE IF NOT EXISTS "zalo_bot_activity_logs" (
  "id" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "bot_config_id" TEXT,
  "zalo_account_id" TEXT NOT NULL,
  "account_name" TEXT,
  "conversation_id" TEXT,
  "external_thread_id" TEXT,
  "thread_type" TEXT NOT NULL DEFAULT 'user',
  "sender_uid" TEXT,
  "sender_name" TEXT,
  "inbound_message_id" TEXT,
  "outbound_message_id" TEXT,
  "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "inbound_content" TEXT NOT NULL DEFAULT '',
  "reply_content" TEXT,
  "reply_mode" TEXT NOT NULL,
  "ai_provider" TEXT,
  "ai_model" TEXT,
  "processing_ms" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL,
  "error_code" TEXT,
  "error_message" TEXT,
  "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
  "completion_tokens" INTEGER NOT NULL DEFAULT 0,
  "total_tokens" INTEGER NOT NULL DEFAULT 0,
  "estimated_cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "is_simulation" BOOLEAN NOT NULL DEFAULT false,
  "expires_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "zalo_bot_activity_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "zalo_bot_activity_logs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_activity_logs_bot_config_id_fkey" FOREIGN KEY ("bot_config_id") REFERENCES "zalo_bot_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_activity_logs_zalo_account_id_fkey" FOREIGN KEY ("zalo_account_id") REFERENCES "zalo_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zalo_bot_activity_logs_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "zalo_bot_activity_logs_org_id_zalo_account_id_inbound_message_id_key" ON "zalo_bot_activity_logs"("org_id", "zalo_account_id", "inbound_message_id");
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_org_id_created_at_idx" ON "zalo_bot_activity_logs"("org_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_org_id_zalo_account_id_created_at_idx" ON "zalo_bot_activity_logs"("org_id", "zalo_account_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_org_id_conversation_id_created_at_idx" ON "zalo_bot_activity_logs"("org_id", "conversation_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_org_id_status_idx" ON "zalo_bot_activity_logs"("org_id", "status");
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_outbound_message_id_idx" ON "zalo_bot_activity_logs"("outbound_message_id");
CREATE INDEX IF NOT EXISTS "zalo_bot_activity_logs_expires_at_idx" ON "zalo_bot_activity_logs"("expires_at");
