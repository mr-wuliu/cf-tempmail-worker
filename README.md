# Temp Mail

基于 Cloudflare Workers 的临时邮箱服务。

## 功能

- 随机/自定义前缀生成临时邮箱
- 自动刷新收件箱（5秒轮询）
- 邮件到达浏览器通知
- Collage/Zine 风格界面
- Cloudflare 免费套餐

## 快速部署

```bash
# 1. 安装依赖
npm install

# 2. 配置 wrangler.toml（修改 DOMAIN 和 SECRET_KEY）

# 3. 部署
npm run deploy
```

## 配置 Email Routing

部署后需要在 Cloudflare Dashboard 配置：

1. 访问 **Email → Email Routing**
2. 点击 **Enable Email Routing**
3. 添加路由规则：
   - **Match**: `*@your-subdomain.your-domain.com`
   - **Action**: Send to a Worker
   - **Worker**: `cf-tempmail`

## 环境变量

在 `wrangler.toml` 中配置：

| 变量 | 说明 |
|------|------|
| `DOMAIN` | 邮箱域名 |
| `SECRET_KEY` | 签名密钥（随机字符串） |
| `FORWARD_EMAIL` | 邮件转发地址 |
| `EXPIRE_HOURS` | 邮箱有效期（小时） |

## API

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/alias` | GET | 生成临时邮箱 |
| `/api/emails/{alias}/{signature}` | GET | 获取邮件列表 |
| `/api/delete/{alias}/{signature}` | DELETE | 删除邮箱 |

## 项目结构

```
cf-tempmail/
├── worker.js      # 主程序（含 HTML 模板）
├── wrangler.toml  # Cloudflare 配置
├── package.json   # 依赖
└── deploy.sh      # 部署脚本
```

## License

MIT
