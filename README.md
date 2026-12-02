# 知识库后端

与 `knowledge-base-platform` 前端对应的 Node.js、TypeScript、Fastify、PostgreSQL 服务。接口沿用前端 Mock 的返回格式：`{ code, data, message }`。业务角色从登录 Token 对应的数据库用户读取。

## 本地启动

需要 Node.js 20+，并确保本机可通过 SSH 隧道连接云服务器的 PostgreSQL。依次运行：

```powershell
npx pnpm@10.28.0 install
npx pnpm@10.28.0 migrate
npx pnpm@10.28.0 seed
npx pnpm@10.28.0 dev
```

本机 `.env` 配置 `DATABASE_URL`、`KB_USER_PASSWORD` 等参数，文件已被 Git 忽略。首次登录用户名为 `admin`，密码查看本机 `.env` 的 `KB_USER_PASSWORD`。新增用户前先设置密码，再运行 `npx pnpm@10.28.0 user:create 用户名 角色`；角色为 `fj`、`qz`、`md`、`cf`、`hq`、`ex`。

生产构建使用 `npx pnpm@10.28.0 build` 和 `npx pnpm@10.28.0 start`。部署时需连同 `seed/full.json` 一起保留；服务默认监听 `127.0.0.1:3000`，可由 Nginx 代理。

## 接口

除 `GET /health` 和 `POST /api/auth/login` 外，所有接口都需要 `Authorization: Bearer <token>`。业务接口统一以 `/api/knowledge` 开头。

| 业务 | 路径 |
| --- | --- |
| 概览和样例 | `GET /overview`、`GET /questions/samples`、`GET /documents/sample-files`、`GET /factors` |
| 知识单元 | `GET /units`、`GET /units/:id`、`POST /units`、`POST /units/:id/actions` |
| 文档 | `GET /documents`、`GET /documents/:id`、`POST /documents`、`GET /documents/:id/file`、`POST /documents/:id/access-requests`、`POST /documents/:id/access-requests/:requester/decision`、`POST /documents/sync-published` |
| 文档抽取 | `POST /documents/:id/extractions`、`PATCH /documents/:documentId/candidates/:candidateId`、`POST /documents/:id/complete` |
| 问答 | `POST /qa/ask`、`POST /qa/actions`、`POST /qa/supplements/:id/complete`、`POST /qa/supplements/:id/confirm` |
| 分类 | `GET /taxonomy`、`GET /taxonomy/document-templates`、`POST /taxonomy/actions`、`POST /taxonomy/tags/:name/decision` |
| 待办与运营 | `GET /todos`、`POST /todos/expert-mention`、`POST /access-requests/:key/decision`、`GET /operations`、`POST /operations/tasks/:id/run` |

知识列表使用 `GET /api/knowledge/units?page=1&pageSize=10` 分页。`page` 从 1 开始，`pageSize` 默认且最多为 10；筛选参数为 `lib`、`type`、`level`、`source`、`keyword`。响应的 `data` 包含 `items`、`total`、各知识类型的 `counts`、`page`、`pageSize` 和 `hasMore`。筛选与分页在数据库完成。

上传文档使用 `multipart/form-data`，包含 `file`、`type`、`scene` 和可重复的 `tags` 字段。支持 PDF、Word、Excel，单文件上限 20 MB。文件内容存入 PostgreSQL 的 `document_files` 表，文档流程和知识单元分别保存在 `knowledge_state` 与 `knowledge_units`。数据库位于华为云服务器，服务器上的 PostgreSQL 只监听本机地址；本地开发通过 SSH 隧道连接。

跨库文档授权申请会进入文档所属库的待办，不再自动通过。所属库的省级账号调用审批接口，`:requester` 填申请人的角色代码，请求体填 `{ "granted": true }`；拒绝时填 `{ "granted": false, "reason": "原因" }`。批准后申请方才能查看详情和下载文件。新建知识、上传文档和操作记录使用实际登录用户名。

当前抽取候选、问答匹配和运营数字沿用原型规则及样例，尚未接入真正的文件解析或 AI 模型。前端开发环境已通过 `/api/` 代理调用本服务，离线演示时可启用前端 Mock。文档列表的 `hasFile` 表示数据库中是否保存了原文件；种子文档只有目录元数据。
