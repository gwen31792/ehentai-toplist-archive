-- 仅在 PRAGMA table_info(galleries) 确认缺列时执行一次。旧记录不能用详情检查日期回填。
ALTER TABLE galleries ADD COLUMN created_at TEXT;
