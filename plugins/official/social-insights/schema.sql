-- social-insights 插件私有表（裸别名 tasks，loader 自动重写为 "plg_social-insights_tasks"）
-- 持久化好友上下文备忘与上线提醒，不存储任何凭据。
CREATE TABLE IF NOT EXISTS tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  world_id     TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL,
  priority     INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'pending',
  expires_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_social_insights_tasks_user_status ON tasks (user_id, status);
CREATE INDEX IF NOT EXISTS idx_social_insights_tasks_status_prio ON tasks (status, priority DESC, updated_at DESC);
