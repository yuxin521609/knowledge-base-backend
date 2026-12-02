-- 小团队试用阶段，将 Mock 流程状态作为一个事务快照保存，避免跨请求丢失待办和审批状态。
CREATE TABLE IF NOT EXISTS knowledge_state (
  id integer PRIMARY KEY CHECK (id = 1),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS document_files (
  document_id text PRIMARY KEY,
  filename text NOT NULL,
  media_type text NOT NULL,
  contents bytea NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
