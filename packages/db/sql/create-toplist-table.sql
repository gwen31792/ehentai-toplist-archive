-- 在副本中将 {YEAR} 替换为目标年份。先核对已有表和索引，按需执行下面的语句。
-- 年份映射、生产维护窗口、按需部署和跨年验收见 docs/toplist-year-rollover.md。

CREATE TABLE IF NOT EXISTS toplist_items_{YEAR} (
    gallery_id INTEGER,
    rank INTEGER,
    list_date TEXT,
    period_type TEXT,
    points INTEGER,
    PRIMARY KEY (gallery_id, rank, list_date, period_type)
);

CREATE INDEX IF NOT EXISTS list_date_period_rank_idx_{YEAR}
ON toplist_items_{YEAR} (list_date, period_type, rank);
