INSERT INTO knowledge_enum_options (category, code, label, stored_value, sort_order) VALUES
  ('unit_stage', 'c0', '地市待确认', 'c0', 1),
  ('unit_stage', 'c1', '省级审核中', 'c1', 2),
  ('unit_stage', 'p', '省级库', 'p', 3),
  ('unit_stage', 's', '总部审核中', 's', 4),
  ('unit_stage', 'g', '通用库', 'g', 5)
ON CONFLICT (category, code) DO NOTHING;
