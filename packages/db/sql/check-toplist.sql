-- 只读，按归档日替换 {DATE} 及 {YEAR}，例如 2027-01-01 和 2027。
-- 每日仅一行。sequence 为当前任务，全部处理后为任务总数加一。
SELECT list_date, plan_id, sequence, status, failed_pages, failure,
       datetime(not_before / 1000, 'unixepoch') AS due_utc
FROM toplist_crawl_runs WHERE list_date = '{DATE}';

-- 只取 plan_id 前四项页数，后面的排期参数不参与目标计算。漏抓整页或整榜不会降低目标。
WITH plan AS (
    SELECT CASE j.key WHEN 0 THEN 'day' WHEN 1 THEN 'month' WHEN 2 THEN 'year' WHEN 3 THEN 'all' END AS period_type,
           j.value * 50 AS target
    FROM toplist_crawl_runs r, json_each('[' || r.plan_id || ']') j WHERE r.list_date = '{DATE}' AND j.key < 4
)
SELECT p.*, count(t.rank) AS rows_found, count(DISTINCT t.rank) AS ranks,
       count(DISTINCT t.gallery_id) AS ids, count(t.points) AS points_found,
       min(t.rank) AS first_rank, max(t.rank) AS last_rank,
       sum(t.rank IS NOT NULL AND g.gallery_id IS NULL) AS missing_galleries
FROM plan p
LEFT JOIN toplist_items_{YEAR} t ON t.list_date = '{DATE}' AND t.period_type = p.period_type
LEFT JOIN galleries g ON t.gallery_id = g.gallery_id
GROUP BY p.period_type;

-- 只比较相邻名次，不跨越缺口。积分相同合法。
WITH scores AS (
    SELECT period_type, rank, points,
           lag(rank) OVER w AS previous_rank, lag(points) OVER w AS previous_points
    FROM toplist_items_{YEAR} WHERE list_date = '{DATE}'
    WINDOW w AS (PARTITION BY period_type ORDER BY rank)
)
SELECT * FROM scores
WHERE points < 0 OR (previous_rank = rank - 1 AND previous_points < points);

-- 当天四榜去重。unchecked 仅指上榜且尚未检查的已有画廊，包含无效链接。
SELECT count(DISTINCT t.gallery_id) AS unique_ids,
       count(DISTINCT CASE WHEN g.updated_at IS NULL AND g.gallery_id IS NOT NULL THEN t.gallery_id END) AS unchecked,
       count(DISTINCT CASE WHEN g.gallery_id IS NULL THEN t.gallery_id END) AS missing
FROM toplist_items_{YEAR} t LEFT JOIN galleries g ON t.gallery_id = g.gallery_id
WHERE t.list_date = '{DATE}';

-- 按计划展开原站页，列出需要核对的页与缺失的名次或分数，未到计划时刻也会出现在这里。
WITH RECURSIVE plan AS (
    SELECT CASE j.key WHEN 0 THEN 'day' WHEN 1 THEN 'month' WHEN 2 THEN 'year' WHEN 3 THEN 'all' END AS period_type,
           j.value * 50 AS target
    FROM toplist_crawl_runs r, json_each('[' || r.plan_id || ']') j WHERE r.list_date = '{DATE}' AND j.key < 4
), slots(period_type, rank, target) AS (
    SELECT period_type, 1, target FROM plan
    UNION ALL SELECT period_type, rank + 1, target FROM slots WHERE rank < target
)
SELECT s.period_type, (s.rank - 1) / 50 AS page, s.rank,
       count(t.gallery_id) AS ids, count(t.points) AS scores
FROM slots s LEFT JOIN toplist_items_{YEAR} t
  ON t.list_date = '{DATE}' AND t.period_type = s.period_type AND t.rank = s.rank
GROUP BY s.period_type, s.rank
HAVING count(t.gallery_id) <> 1 OR count(t.points) <> 1
ORDER BY page, s.period_type, s.rank;

-- 首次入库按主键计数。启用 created_at 之前的历史入库日期未知。
SELECT count(*) AS new_galleries FROM galleries WHERE created_at = '{DATE}';

-- 全库当前积压。与 update-gallery.ts 使用相同的链接和月度规则，不套用每轮 100 条的上限。
-- {DATE} 为核对日。核对实时积压时填 UTC 今天，当前资料不能还原历史排队状态。
WITH links AS (
    SELECT updated_at, gallery_url, 'https://e-hentai.org/g/' || gallery_id || '/' AS prefix
    FROM galleries
    WHERE gallery_id BETWEEN 1 AND 9007199254740991
      AND (updated_at IS NULL OR updated_at < date('{DATE}', '-1 month'))
), candidates AS (
    SELECT updated_at, substr(gallery_url, length(prefix) + 1) AS tail
    FROM links WHERE gallery_url GLOB (prefix || '[a-zA-Z0-9]*')
)
SELECT count(*) FILTER (WHERE updated_at IS NULL) AS pending_first_check,
       count(updated_at) AS due_recheck
FROM candidates WHERE tail NOT GLOB '*[^a-zA-Z0-9/]*' AND tail NOT GLOB '*/?*';

-- 首次上榜需要查实际存在的所有历史分区。SQLite 不能动态绑定表名，单独执行返回的只读 SQL。
SELECT 'SELECT count(DISTINCT t.gallery_id) AS first_ranked FROM toplist_items_{YEAR} t WHERE t.list_date=''{DATE}'' '
       || group_concat('AND NOT EXISTS (SELECT 1 FROM ' || name ||
          ' h WHERE h.gallery_id=t.gallery_id AND h.list_date < ''{DATE}'')', ' ') AS first_ranked_sql
FROM sqlite_schema
WHERE type='table' AND name GLOB 'toplist_items_[0-9][0-9][0-9][0-9]' AND name <= 'toplist_items_{YEAR}';
