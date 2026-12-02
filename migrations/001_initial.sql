CREATE TABLE IF NOT EXISTS users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('fj', 'qz', 'md', 'cf', 'hq', 'ex')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  -- 数据库只保存 Token 摘要；过期会话不会通过认证。
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_units (
  id text PRIMARY KEY,
  -- 第一版保留前端知识对象的完整字段，后续业务表可按查询与流程需要拆分。
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
