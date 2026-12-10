INSERT INTO knowledge_enum_options (category, code, label, stored_value, sort_order)
VALUES ('unit_type', 'process', '流程知识', '流程知识', 6)
ON CONFLICT (category, code) DO NOTHING;
