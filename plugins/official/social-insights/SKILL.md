# social-insights —— 社交洞察与好友提醒插件

> 本插件为官方插件（契约 v1.3），仅通过 `api.*` 表面与核心交互，私有数据持久化于 `plg_social-insights_tasks`。

## 能力

- **`get_dormant_friends`**：汇总 `get_watchlist`、好友收藏分组（`/favorite/groups` + `/favorites`，与 `get_friend_favorite_groups` 同源）、`get_recent_cooplay` 中的重要好友，结合 `get_online_friends`、`get_online_pattern` 与 `get_friend_events` 识别超过 `min_inactive_days`（默认 14 天）未见面或未上线的好友，按历史亲密度排序。子工具不可用或未认证时自动降级。
- **`find_best_meetup_window`**：针对 1–5 位好友调用 `get_online_pattern`，在指定目标时区（`tz_offset_hours`，默认 `8` 即 UTC+8）计算工作日/周末与各小时的联合重叠活跃度，给出最佳碰面时间窗。
- **`upsert_friend_reminder`**：新增或更新好友上下文备忘/提醒（`user_id`、`display_name`、`world_id`、`note`、`priority`、`status`、`expires_at`），存入插件私有表 `tasks`。
- **`get_friend_reminders`**：按 `user_id`、`status`（`pending`/`done`/`all`）查询提醒；传入 `online_only: true` 时调用 `get_online_friends` 过滤并附带好友当前在线与所在世界信息。
- **`delete_friend_reminder`**：按 `id` 删除单条提醒，或传 `clear_completed: true` 清理已完成提醒。声明 `destructive: true`，在 `VRC_MONITOR_SAFE_MODE=true` 下会被自动过滤与拦截。

## 共享服务

- `api.provide("socialInsights.onlineReminders", fn)`：供其他插件/模块直接查询当前在线好友的待处理提醒。
