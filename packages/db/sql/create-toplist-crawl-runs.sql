-- 每个 UTC 归档日一行。plan_id 前四项为日、月、年、总榜页数。
-- 旧计划只有四项（01:05 起每 15 分钟），新计划追加 UTC 起始分钟和间隔分钟，例如 20,20,20,20,67,5。
-- sequence 为当前任务序号，not_before 为最早可执行的 UTC 毫秒时间戳。
CREATE TABLE IF NOT EXISTS toplist_crawl_runs (
    list_date TEXT PRIMARY KEY NOT NULL,
    plan_id TEXT NOT NULL,
    sequence INTEGER NOT NULL DEFAULT 1,
    not_before INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    dispatch_id TEXT,
    claim_id TEXT,
    failed_pages INTEGER NOT NULL DEFAULT 0,
    failure TEXT
);
