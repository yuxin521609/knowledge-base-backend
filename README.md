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

本机 `.env` 配置 `DATABASE_URL`、`KB_USER_PASSWORD` 等参数，文件已被 Git 忽略。首次登录用户名为 `admin`，密码查看本机 `.env` 的 `KB_USER_PASSWORD`。创建账号时从环境变量读取新密码，并指定账号角色与组织编码；现有六类角色继续可用。

地区归属保存在 `organizations` 表，账号通过 `users.organization_code` 绑定组织。同一省或地市可创建多个账号。新增地区时先运行 `pnpm org:create <省代码> <省名> province`，再运行 `pnpm org:create <市代码> <市名> city <省代码>`；代码使用稳定大写标识，例如 `GD`、`GD-GZ`。随后运行 `pnpm user:create <用户名> province <省代码>` 或 `pnpm user:create <用户名> city <市代码>`。旧六类角色及账号保留，迁移会自动为其绑定原有地区。知识和文档记录保存 `provinceCode`，地市知识和新上传文档另存 `cityCode`；列表和审核以登录账号的组织编码判断，不能由前端传参改变。新地区在数据库中创建后即可注册账号，无须新增一张省份业务表。

当前数据库的六个登录账号对应如下；角色调整后，`admin01`～`admin05` 需要重新登录，原密码不变。

| 账号 | 身份 | 角色代码 |
| --- | --- | --- |
| `admin` | 国网总部知识运营组 | `hq` |
| `admin01` | 福建泉州市公司分析专责 | `qz` |
| `admin02` | 福建省公司分析专责 | `fj` |
| `admin03` | 蒙东赤峰市公司分析专责 | `cf` |
| `admin04` | 蒙东省公司分析专责 | `md` |
| `admin05` | 柔性专家 | `ex` |

生产构建使用 `npx pnpm@10.28.0 build` 和 `npx pnpm@10.28.0 start`。部署时需连同 `seed/full.json` 一起保留；服务默认监听 `127.0.0.1:3000`，可由 Nginx 代理。

## 接口

除 `GET /health` 和 `POST /api/auth/login` 外，所有接口都需要 `Authorization: Bearer <token>`。业务接口统一以 `/api/knowledge` 开头。

| 业务 | 路径 |
| --- | --- |
| 概览和样例 | `GET /overview`、`POST /libraries/list-page`、`POST /questions/samples/list-page`、`POST /documents/sample-files/list-page`、`POST /factors/list-page` |
| 知识单元 | `GET /units/filter-options`、`POST /units/list-page`、`POST /units/:id/detail`、`POST /units/add`、`POST /units/:id/actions` |
| 文档 | `POST /documents/list-page`、`POST /documents/:id/detail`、`POST /documents/upload`、`POST /documents/:id/file/download`、`POST /documents/:id/access-requests`、`POST /documents/:id/access-requests/:requester/decision`、`POST /documents/sync-published` |
| 文档抽取 | `POST /documents/:id/extractions`、`POST /documents/:documentId/candidates/:candidateId`、`POST /documents/:id/complete` |
| 问答 | `POST /qa/ask`、`POST /qa/actions`、`POST /qa/supplements/:id/complete`、`POST /qa/supplements/:id/confirm` |
| 分类 | `GET /taxonomy`、`GET /taxonomy/document-templates`、`POST /taxonomy/actions`、`POST /taxonomy/tags/:name/decision` |
| 待办与运营 | `POST /todos/list-page`、`POST /todos/expert-mention`、`POST /access-requests/:key/decision`、`GET /operations`、`POST /operations/:list/list-page`、`POST /operations/tasks/:id/run` |

所有记录列表都通过 POST 请求体传入筛选条件及 `page/pageSize`，从第 1 页开始，默认每页 10 条，最多 50 条。`POST /units/list-page`、`/documents/list-page`、`/todos/list-page`、`/libraries/list-page`、`/questions/samples/list-page`、`/documents/sample-files/list-page`、`/factors/list-page` 和 `/operations/:list/list-page` 返回 `data.items`、`total`、`page`、`pageSize`、`hasMore`；知识列表还返回分类 `counts`。运营列表的 `:list` 可为 `rank`、`tasks`、`extensions`、`taxonomyVersions`、`typeRequests`、`reminders`、`rules`。知识、文档和规则列表在 PostgreSQL 内筛选分页；待办及运营流程记录仍由业务状态快照生成，在服务端分页。`GET /overview` 和 `GET /operations` 只返回统计与分类配置，分类字典及模板保持完整配置对象。

运营概览与 Java 后端保持相同接口：`GET /operations` 返回 `home`（角色标题、文档、可见知识及规则数量），KPI 和贡献排行由业务数据统计；库房列表返回 `mine/permission`。`POST /operations/reminders/list-page` 返回当前身份的待办、共享申请和运营任务入口；`POST /operations/rules/list-page` 返回规则说明、公式、参数、范围及版本。`007_operations_rules.sql` 在现有数据库中创建 `knowledge_rules` 表，导入原型的 26 条规则；迁移可重复执行，不覆盖已有规则，不新建数据库。治理任务仍保留原有任务及持久化处理状态。

扩展标签新增需非空名称和已有场景或因素分类，同省禁止重名。`POST /taxonomy/actions` 支持地市新增、省级确认、申请纳入统一体系及总部审批；总部处理跨省同名标签需传 `province`，其他用户只能处理本省标签。`POST /taxonomy/tags/:name/decision` 支持省级 `confirm` 或 `merge`（需本省已有标签 `target`）；合并保存 `mergedInto`、累计使用数并更新本省文档标签和知识适用范围。标签及审批保存在已有 `knowledge_state.payload`，知识引用保存在 `knowledge_units.data`。

知识筛选选项和流转阶段保存在 `knowledge_enum_options` 表，由 `GET /units/filter-options` 返回 `code`、中文 `label` 和历史数据值 `storedValue`，前端显示以接口返回的 `label` 为准。流转阶段 `c0`、`c1`、`p`、`s`、`g` 分别表示地市待确认、省级审核中、省级库、总部审核中、通用库。`POST /units/list-page` 的 `type` 使用 `fact`、`mechanism`、`method`、`qa`、`case`，`source` 使用 `extracted`、`manual`、`workflow`；`lib` 使用 `pub`、`mine`、`other`，`level` 使用 `0`～`3`。筛选项均可传 `all`，返回的 `counts` 也以知识类型代码为键。`POST /units/add` 的 `type` 使用知识类型代码。后端按表中的 `stored_value` 查询已有中文数据，不需要迁移历史知识记录。

上传文档使用 `multipart/form-data`，包含 `file`、`type`、`scene` 和可重复的 `tags` 字段。支持含可提取文字的 PDF、DOCX、XLS、XLSX，单文件上限 20 MB；旧版 `.doc` 请先转成 DOCX。文件内容存入 PostgreSQL 的 `document_files` 表，文档流程和知识单元分别保存在 `knowledge_state` 与 `knowledge_units`。数据库位于华为云服务器，服务器上的 PostgreSQL 只监听本机地址；本地开发通过 SSH 隧道连接。

跨库文档授权申请会进入文档所属库的待办，不再自动通过。所属库的省级账号调用审批接口，`:requester` 填申请人的角色代码，请求体填 `{ "granted": true }`；拒绝时填 `{ "granted": false, "reason": "原因" }`。批准后申请方才能查看详情和下载文件。新建知识、上传文档和操作记录使用实际登录用户名。

配置 `AI_API_KEY` 后，`POST /documents/:id/extractions` 会从数据库读取原文件，在后端提取文字并调用 OpenAI 兼容的 `/chat/completions` 接口生成候选；可选配置 `AI_BASE_URL`（默认 `https://api.openai.com/v1`）、`AI_MODEL`（默认 `gpt-4o-mini`）和 `AI_TIMEOUT_MS`（默认 120000）。文档文字最多发送前 120000 个字符给模型，请确认所选服务允许处理该文档。模型返回的候选仅进入待校核状态，人工确认并调用完成入库接口后才生成知识单元。扫描版 PDF 如无可提取文字会报错，解析和 AI 请求失败也会返回错误，不会生成伪造候选。

未配置 `AI_API_KEY` 时，抽取仍使用原型模板，返回 `extractionMode: "template"`，前端明确标注“演示候选”；真实模型结果返回 `extractionMode: "ai"`。种子文档只有目录元数据，在 AI 模式下须先上传原文件才能抽取。问答匹配仍沿用原型规则及样例。前端开发环境通过 `VITE_BASE_URL` 调用本服务，离线演示时可启用前端 Mock。文档列表的 `hasFile` 表示数据库中是否保存了原文件。

## 云服务器部署

服务器从 Git 仓库拉取源代码，在 `/opt/knowledge-base-backend` 安装依赖并构建；`systemd` 以 `kbapp` 用户运行 Node 服务。数据库连接配置单独保存在服务器的 `/etc/knowledge-base-backend.env`，不进入 Git。Nginx 将公网 HTTPS 请求代理到本机 `127.0.0.1:3000`，接口地址为 `https://120.46.206.202/api/`。

更新后端代码时，在服务器上运行：

```bash
cd /opt/knowledge-base-backend
git pull --ff-only
npx --yes pnpm@10.28.0 install --frozen-lockfile
npx --yes pnpm@10.28.0 migrate
npx --yes pnpm@10.28.0 build
npx --yes pnpm@10.28.0 test
sudo systemctl restart knowledge-base-backend
```

服务器使用 Let's Encrypt 的 IP 证书，有效期约 6 天。系统的 `certbot.timer` 使用新版 Certbot 自动续期，并在续期后重载 Nginx。可用 `systemctl status knowledge-base-backend` 查看服务状态，用 `curl https://120.46.206.202/health` 检查公网接口。本地前端开发环境的 `VITE_BASE_URL` 指向上述 HTTPS 接口；修改该环境变量后需重启前端开发服务。
