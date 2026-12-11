ALTER TABLE users ADD COLUMN IF NOT EXISTS permission_status text NOT NULL DEFAULT '生效';
ALTER TABLE users ADD COLUMN IF NOT EXISTS permission_until date;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_permission_status_check;
ALTER TABLE users ADD CONSTRAINT users_permission_status_check CHECK (permission_status IN ('生效', '停用'));
