CREATE TABLE IF NOT EXISTS knowledge_enum_options (
  category text NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  stored_value text NOT NULL,
  sort_order integer NOT NULL,
  PRIMARY KEY (category, code)
);

INSERT INTO knowledge_enum_options (category, code, label, stored_value, sort_order) VALUES
  ('unit_type', 'all', '全部', 'all', 0),
  ('unit_type', 'fact', '事实结论', '事实结论', 1),
  ('unit_type', 'mechanism', '因素机理', '因素机理', 2),
  ('unit_type', 'method', '分析方法', '分析方法', 3),
  ('unit_type', 'qa', '问答对', '问答对', 4),
  ('unit_type', 'case', '研判案例', '研判案例', 5),
  ('library_scope', 'all', '全部', 'all', 0),
  ('library_scope', 'pub', '通用库', 'pub', 1),
  ('library_scope', 'mine', '本省库', 'mine', 2),
  ('library_scope', 'other', '他省库', 'other', 3),
  ('quality_level', 'all', '全部', 'all', 0),
  ('quality_level', '0', '草稿', '0', 1),
  ('quality_level', '1', '本单位认可', '1', 2),
  ('quality_level', '2', '专家认证', '2', 3),
  ('quality_level', '3', '后验验证', '3', 4),
  ('unit_source', 'all', '全部', 'all', 0),
  ('unit_source', 'extracted', '文档抽取', '文档抽取', 1),
  ('unit_source', 'manual', '人工录入', '人工录入', 2),
  ('unit_source', 'workflow', '流程沉淀', '流程沉淀', 3)
ON CONFLICT (category, code) DO NOTHING;
