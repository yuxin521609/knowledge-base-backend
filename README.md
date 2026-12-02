# 知识库后端

独立的 Node.js + TypeScript + Fastify + PostgreSQL 项目，对应 `knowledge-base-platform` 前端。

## 当前接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 检查服务和数据库 |
| POST | `/api/auth/login` | 用户名、密码登录，返回 Bearer Token |
| GET | `/api/knowledge/units` | 知识单元列表，支持 `lib`、`type`、`level`、`source`、`keyword` |
| GET | `/api/knowledge/units/:id` | 知识单元详情 |
| POST | `/api/knowledge/units` | 人工录入知识单元 |

业务接口统一返回 `{ code, data, message }`。知识单元接口使用登录 Token 识别角色，不使用页面传来的 `role`。当前还没有实现文档、待办、问答、审批等接口，因此前端的 `VITE_KB_MOCK` 暂时保持 `true`。

## 本地运行

需要 Node.js 20+ 和 PostgreSQL 16。依赖安装：

```powershell
npx pnpm@10.28.0 install
```

`.env` 已在本机创建，包含数据库连接参数和测试账号密码，不要提交到 Git。云服务器的 PostgreSQL 仅监听本机。先在一个 PowerShell 窗口建立 SSH 隧道，并让这个窗口保持打开：

```powershell
$serverIp = "填入你的服务器公网IP"
ssh -i "$env:USERPROFILE\.ssh\codex_knowledge_server" -L 5433:127.0.0.1:5432 root@$serverIp
```

再在项目目录 `E:\知识库\knowledge-base-backend` 打开第二个终端运行：

```powershell
npx pnpm@10.28.0 migrate
npx pnpm@10.28.0 seed
npx pnpm@10.28.0 dev
```

数据库迁移会记录已执行版本；重复运行种子导入不会覆盖已有知识单元。

新增测试账号时，在 `.env` 中设置至少 12 位的 `KB_USER_PASSWORD`，再运行：

```powershell
npx pnpm@10.28.0 user:create zhangsan fj
```

角色可选 `fj`、`qz`、`md`、`cf`、`hq`、`ex`。测试账号密码只保存在本机 `.env` 中。

## 数据位置

数据库 `knowledge_base` 已创建在华为云服务器的 PostgreSQL 中，应用账号为 `kb_app`。迁移文件在 `migrations/`，初始知识单元在 `seed/units.json`。数据库密码仅存于本机被 Git 忽略的 `.env`。部署服务时应在服务器端单独配置数据库凭据，并让服务监听 `127.0.0.1:3000`，由 Nginx 代理。
