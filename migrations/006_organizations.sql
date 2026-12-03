-- 账号绑定行政区域；同一地区可有多个用户，知识和文档继续共用业务表。
CREATE TABLE IF NOT EXISTS organizations (
  code text PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('headquarters', 'province', 'city', 'expert')),
  parent_code text REFERENCES organizations(code)
);

INSERT INTO organizations (code, name, kind, parent_code) VALUES
  ('HQ', '国网总部', 'headquarters', NULL),
  ('FJ', '福建', 'province', NULL),
  ('MD', '蒙东', 'province', NULL),
  ('JS', '江苏', 'province', NULL),
  ('FJ-QZ', '泉州', 'city', 'FJ'),
  ('MD-CF', '赤峰', 'city', 'MD'),
  ('EX', '专家', 'expert', NULL)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE users ADD COLUMN IF NOT EXISTS organization_code text REFERENCES organizations(code);
UPDATE users SET organization_code = CASE role
  WHEN 'hq' THEN 'HQ' WHEN 'fj' THEN 'FJ' WHEN 'qz' THEN 'FJ-QZ'
  WHEN 'md' THEN 'MD' WHEN 'cf' THEN 'MD-CF' WHEN 'ex' THEN 'EX'
END WHERE organization_code IS NULL;
ALTER TABLE users ALTER COLUMN organization_code SET NOT NULL;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('fj', 'qz', 'md', 'cf', 'hq', 'ex', 'province', 'city'));

UPDATE knowledge_units SET data = data || jsonb_build_object(
  'provinceCode', CASE data->>'lib' WHEN '福建' THEN 'FJ' WHEN '蒙东' THEN 'MD' WHEN '江苏' THEN 'JS' WHEN '通用库' THEN 'HQ' END,
  'cityCode', CASE WHEN data->>'lib' = '福建' AND data->>'city' = '泉州' THEN 'FJ-QZ'
                   WHEN data->>'lib' = '蒙东' AND data->>'city' = '赤峰' THEN 'MD-CF' ELSE NULL END
) WHERE NOT data ? 'provinceCode';
CREATE INDEX IF NOT EXISTS knowledge_units_region_idx ON knowledge_units ((data->>'provinceCode'), (data->>'cityCode'), created_at DESC);
UPDATE knowledge_state SET payload = jsonb_set(payload, '{documents}',
  (SELECT jsonb_agg(doc || jsonb_build_object('provinceCode',
    CASE doc->>'lib' WHEN '福建' THEN 'FJ' WHEN '蒙东' THEN 'MD' WHEN '江苏' THEN 'JS' WHEN '通用库' THEN 'HQ' END) ORDER BY position)
   FROM jsonb_array_elements(coalesce(payload->'documents', '[]'::jsonb)) WITH ORDINALITY AS item(doc, position)))
WHERE id = 1 AND jsonb_array_length(coalesce(payload->'documents', '[]'::jsonb)) > 0;
