# CF TempMail Worker

基于 Cloudflare Workers 的临时邮箱服务，免费套餐即可运行。

在线体验: [tempemail.mrwuliu.top](https://tempemail.mrwuliu.top/)

## 截图

**首页** — 打开即可生成临时邮箱：

![Homepage](./docs/screenshot.png)

**生成邮箱后** — 获得临时邮箱地址，等待接收邮件：

![Active](./docs/screenshot-active.png)

## 特性

- 零成本运行，Cloudflare 免费套餐即可部署
- 一键生成随机邮箱地址，支持自定义前缀
- 实时查看收件箱，邮件自动过期清理
- 纯 Worker + KV 架构，无需额外服务器或数据库
- 收到的邮件可转发到指定邮箱

## 前置条件

- Cloudflare 账户（免费套餐）
- 一个托管在 Cloudflare 的域名
- Node.js 18+

## 部署步骤

### 1. 创建 KV Namespace

```bash
npx wrangler kv:namespace create ALIAS_CACHE
```

执行后会输出一个 ID，将其填入 `wrangler.toml`：

```toml
[[kv_namespaces]]
binding = "ALIAS_CACHE"
id = "<上面输出的 ID>"
preview_id = "<上面输出的 ID>"
```

### 2. 配置 Secrets

以下变量包含敏感信息，通过 `wrangler secret` 设置（不会上传到 Git）：

```bash
# 邮箱域名（如 mail.example.com）
npx wrangler secret put DOMAIN

# 签名密钥，随机生成一个即可
npx wrangler secret put SECRET_KEY
# 生成方式: openssl rand -hex 32

# 邮件转发地址（接收到的邮件会转发到此邮箱）
npx wrangler secret put FORWARD_EMAIL
```

| Secret | 说明 | 示例 |
|--------|------|------|
| `DOMAIN` | 邮箱域名 | `mail.example.com` |
| `SECRET_KEY` | 签名密钥（随机字符串） | `openssl rand -hex 32` 生成 |
| `FORWARD_EMAIL` | 邮件转发地址 | `you@gmail.com` |

### 3. 配置非敏感变量

在 `wrangler.toml` 的 `[vars]` 中修改：

```toml
[vars]
EXPIRE_HOURS = "24"
```

### 4. 配置 Email Routing

在 Cloudflare Dashboard 中：

1. 选择你的域名 → **Email** → **Email Routing**
2. 启用 Email Routing
3. 添加路由规则：
   - **Match**: `*@your-email-domain.com`
   - **Action**: Send to a Worker
   - **Worker**: `cf-tempmail`

### 5. 部署

```bash
npm install
npm run deploy
```

## API

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/alias` | GET | 生成临时邮箱，支持 `?prefix=xxx` 自定义前缀 |
| `/api/emails/{alias}/{signature}` | GET | 获取邮件列表 |
| `/api/delete/{alias}/{signature}` | DELETE | 删除邮箱 |

## License

MIT
