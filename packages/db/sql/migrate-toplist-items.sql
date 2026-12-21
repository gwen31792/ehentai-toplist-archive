-- D1 按实际年份替换 {YEAR}，分段执行。先确认表、复合主键和旧列。
PRAGMA table_info(toplist_items_{YEAR});

-- 仅当上面的结果中没有 points 时执行这一句。保留全部旧记录和 NULL。
ALTER TABLE toplist_items_{YEAR} ADD COLUMN points INTEGER;

CREATE INDEX IF NOT EXISTS list_date_period_rank_idx_{YEAR}
ON toplist_items_{YEAR} (list_date, period_type, rank);

PRAGMA index_info(list_date_period_rank_idx_{YEAR});
EXPLAIN QUERY PLAN SELECT t.gallery_id, t.rank, t.points, g.gallery_name, a.width, a.height
FROM toplist_items_{YEAR} t
LEFT JOIN galleries g ON t.gallery_id = g.gallery_id
LEFT JOIN gallery_preview_assets a ON a.gallery_id = g.gallery_id
    AND a.source_url = g.preview_url AND a.sync_status = 'synced'
WHERE t.list_date = '{YEAR}-12-01' AND t.period_type = 'day' ORDER BY t.rank;

-- 人工核对索引、查询结果和执行计划后，单独执行并复查。
-- DROP INDEX IF EXISTS list_date_idx_{YEAR};
-- 回滚时按此顺序执行，保留 points 和数据。
-- CREATE INDEX IF NOT EXISTS list_date_idx_{YEAR} ON toplist_items_{YEAR} (list_date);
-- DROP INDEX IF EXISTS list_date_period_rank_idx_{YEAR};
