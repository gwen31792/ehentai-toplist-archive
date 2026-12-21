-- 每个 UTC 归档日一行。plan_id 按日、月、年、总榜顺序编码四个页数。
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
