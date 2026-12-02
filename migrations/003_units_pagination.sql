-- 支持知识列表按创建时间和 ID 稳定地分页。
CREATE INDEX IF NOT EXISTS knowledge_units_created_id_idx ON knowledge_units (created_at DESC, id);
