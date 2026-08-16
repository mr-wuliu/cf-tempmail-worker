const rateLimits = {};
function checkRateLimit(ip) {
  const now = Date.now();
  if (!rateLimits[ip] || now - rateLimits[ip].ts > 60000) {
    rateLimits[ip] = { ts: now, count: 1 };
    return true;
  }
  rateLimits[ip].count++;
  return rateLimits[ip].count <= 10;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 首页 - 返回HTML
    if (path === '/' || path === '/index.html') {
      return new Response(HTML_TEMPLATE, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    // API: 生成邮箱
    if (path === '/api/alias' && request.method === 'GET') {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      if (!checkRateLimit(ip)) {
        return new Response(JSON.stringify({ error: '请求过于频繁，请稍后再试' }), { status: 429, headers: { 'Content-Type': 'application/json' } });
      }
      return handleGenerateAlias(request, env);
    }

    // API: 获取邮件列表
    if (path.match(/^\/api\/emails\/[^/]+\/[^/]+$/) && request.method === 'GET') {
      const match = path.match(/^\/api\/emails\/([^/]+)\/([^/]+)$/);
      return handleGetEmails(match[1], match[2], env);
    }

    // API: 删除邮箱
    if (path.match(/^\/api\/delete\/[^/]+\/[^/]+$/) && request.method === 'DELETE') {
      const match = path.match(/^\/api\/delete\/([^/]+)\/([^/]+)$/);
      return handleDeleteAlias(match[1], match[2], env);
    }

    // API: 接收邮件 (Email Routing webhook)
    if (path === '/api/ingest' && request.method === 'POST') {
      const token = request.headers.get('Authorization')?.replace('Bearer ', '');
      if (token !== env.INGEST_SECRET) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return handleIngestEmail(request, env);
    }

    // OG Image 重定向
    if (path === '/og-image.png') {
      return Response.redirect('https://mrwuliu.top/images/images/ffca1fef-9475-4eb5-a43e-4f10ebc1ca7b.png', 301);
    }

    // SEO: robots.txt
    if (path === '/robots.txt') {
      const domain = env.SITE_DOMAIN || 'tempemail.mrwuliu.top';
      return new Response(
        `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://${domain}/sitemap.xml\n`,
        { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      );
    }

    // SEO: sitemap.xml
    if (path === '/sitemap.xml') {
      const domain = env.SITE_DOMAIN || 'tempemail.mrwuliu.top';
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://${domain}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>`,
        { headers: { 'Content-Type': 'application/xml; charset=utf-8' } }
      );
    }

    // SEO: manifest.json (PWA)
    if (path === '/manifest.json') {
      const domain = env.SITE_DOMAIN || 'tempemail.mrwuliu.top';
      return new Response(JSON.stringify({
        name: "临时邮箱 Temp Mail",
        short_name: "TempMail",
        description: "免费临时邮箱，一键生成一次性邮箱地址",
        start_url: "/",
        display: "standalone",
        background_color: "#e8e4d9",
        theme_color: "#000000",
        icons: [{
          src: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='45' fill='%23f8bbd0'/><g fill='%23f48fb1'><ellipse cx='35' cy='38' rx='12' ry='18' transform='rotate(-30 35 38)'/><ellipse cx='65' cy='38' rx='12' ry='18' transform='rotate(30 65 38)'/></g><circle cx='50' cy='50' r='10' fill='%23fff59d'/></svg>",
          sizes: "any",
          type: "image/svg+xml"
        }]
      }), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    }

    return new Response('Not Found', { status: 404 });
  },

  async email(message, env, ctx) {
    const to = message.to;
    const [alias] = to.split('@');
    
    let body = '';
    let rawHeaders = '';
    
    // 读取原始邮件
    if (message.raw && message.raw.getReader) {
      try {
        const reader = message.raw.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          body += decoder.decode(value, { stream: true });
        }
        // 分离 headers 和 body
        const headerEnd = body.indexOf('\r\n\r\n');
        if (headerEnd > 0) {
          rawHeaders = body.substring(0, headerEnd);
        }
      } catch (readError) {
        console.error('Failed to read raw email:', readError);
      }
    }
    
    // 解码 RFC 2047 encoded word（=?charset?B/Q?...?=，支持 utf-8/gb2312/gbk/big5 等任意字符集）
    const decodeEncodedWords = (str) => {
      if (!str) return '';
      // RFC 2047：相邻 encoded word 之间的空白解码后应删除
      let out = str.replace(/(\?=)[ \t\r\n]+(=\?)/g, '$1$2');
      return out.replace(/=\?([^?\s]+)\?([bBqQ])\?([^? ]*)\?=/g, (_, charset, encoding, text) => {
        try {
          const bytes = [];
          if (encoding.toUpperCase() === 'B') {
            const bin = atob(text);
            for (let i = 0; i < bin.length; i++) bytes.push(bin.charCodeAt(i));
          } else {
            // Q 编码：_ 代表空格，=XX 代表一个原始字节
            for (let i = 0; i < text.length; i++) {
              const ch = text[i];
              if (ch === '_') {
                bytes.push(0x20);
              } else if (ch === '=' && /^[0-9A-F]{2}$/i.test(text.substr(i + 1, 2) || '')) {
                bytes.push(parseInt(text.substr(i + 1, 2), 16));
                i += 2;
              } else {
                bytes.push(ch.charCodeAt(0) & 0xff);
              }
            }
          }
          // 编码内容是字节序列，必须按声明的字符集解码（去掉 RFC 2231 语言标签如 utf-8*zh-CN）
          const label = charset.split('*')[0];
          try {
            return new TextDecoder(label).decode(new Uint8Array(bytes));
          } catch {
            return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
          }
        } catch {
          return text; // base64 非法等场景保留原文
        }
      });
    };

    // 从 From header 提取显示名
    let from = message.from;
    const fromMatch = rawHeaders.match(/^From:[ \t]*((?:[^\r\n]|\r?\n[ \t]+)*)/im);
    if (fromMatch) {
      // 展开折叠的续行（续行以空格/Tab 开头）
      const fromHeader = fromMatch[1].replace(/\r?\n[ \t]+/g, ' ').trim();
      // 匹配 "Name" <email> / Name <email> / <email> / 裸地址
      const namedMatch = fromHeader.match(/^\s*"?(.*?)"?\s*<([^<>]+)>/);
      if (namedMatch) {
        const name = decodeEncodedWords(namedMatch[1]).trim();
        from = name || namedMatch[2];
      } else {
        from = decodeEncodedWords(fromHeader);
      }
    }
    
    // 主题头可能是折叠多行 + RFC 2047 编码，同样需要解码
    const subject = decodeEncodedWords(
      (message.headers.get('subject') || '').replace(/\r?\n[ \t]+/g, ' ')
    ).trim() || '(无主题)';
    
    // quoted-printable 解码函数（支持 UTF-8）
    const decodeQP = (str) => {
      // 先合并软换行
      let decoded = str.replace(/=\r?\n/g, '');
      // 解码 quoted-printable 为 bytes
      const bytes = [];
      let i = 0;
      while (i < decoded.length) {
        if (decoded[i] === '=' && i + 2 < decoded.length) {
          const hex = decoded.substr(i + 1, 2);
          if (/^[0-9A-F]{2}$/i.test(hex)) {
            bytes.push(parseInt(hex, 16));
            i += 3;
            continue;
          }
        }
        bytes.push(decoded.charCodeAt(i));
        i++;
      }
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    };
    
    // 优先提取 HTML 内容（格式更好）
    let textContent = '';
    const htmlMatch = body.match(/Content-Type:\s*text\/html[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--_?|\r?\n--$|$)/i);
    if (htmlMatch && htmlMatch[1]) {
      let html = htmlMatch[1];
      // 检查是否有 quoted-printable 编码
      if (body.match(/Content-Transfer-Encoding:\s*quoted-printable/i)) {
        html = decodeQP(html);
      }
      textContent = html
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&[a-z]+;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    
    // 如果 HTML 内容太少，尝试纯文本
    if (!textContent || textContent.length < 50) {
      const textMatch = body.match(/Content-Type:\s*text\/plain[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--_?|\r?\n--$|$)/i);
      if (textMatch && textMatch[1]) {
        let text = textMatch[1];
        if (body.match(/Content-Transfer-Encoding:\s*quoted-printable/i)) {
          text = decodeQP(text);
        }
        textContent = text.trim();
      }
    }

    const emailData = {
      id: crypto.randomUUID(),
      from: from,
      to: to,
      subject: subject,
      body: textContent || body.substring(0, 2000) || '(邮件内容为空)',
      receivedAt: Date.now()
    };

    await env.ALIAS_CACHE.put(
      `email:${alias}:${emailData.id}`,
      JSON.stringify(emailData),
      { expirationTtl: parseInt(env.EXPIRE_MINUTES || '10') * 60 }
    );
    
    // 追加邮件 ID 到索引列表（避免使用 list()）
    const ttl = parseInt(env.EXPIRE_MINUTES || '10') * 60;
    const existingIds = await env.ALIAS_CACHE.get(`email_ids:${alias}`);
    const ids = existingIds ? JSON.parse(existingIds) : [];
    if (ids.length >= 100) {
      const removeIds = ids.splice(0, ids.length - 99);
      await Promise.all(removeIds.map(id => env.ALIAS_CACHE.delete(`email:${alias}:${id}`)));
    }
    ids.push(emailData.id);
    await env.ALIAS_CACHE.put(`email_ids:${alias}`, JSON.stringify(ids), { expirationTtl: ttl });
  }
};

// 生成随机别名
function generateRandomAlias(length = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

async function createAliasSignature(alias, secret, expireMinutes) {
  const expireAt = Date.now() + expireMinutes * 60 * 1000;
  const data = `${alias}:${expireAt}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${data}:${hex}`;
}

async function verifyAliasSignature(alias, signature, secret) {
  try {
    const idx = signature.lastIndexOf(':');
    if (idx === -1) return false;
    const data = signature.substring(0, idx);
    const hex = signature.substring(idx + 1);
    const firstColon = data.indexOf(':');
    if (firstColon === -1) return false;
    const storedAlias = data.substring(0, firstColon);
    const expireAtStr = data.substring(firstColon + 1);
    if (storedAlias !== alias) return false;
    if (Date.now() > parseInt(expireAtStr)) return false;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const sigBytes = new Uint8Array(hex.match(/.{2}/g).map(h => parseInt(h, 16)));
    return await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(data));
  } catch {
    return false;
  }
}

// 处理：生成邮箱
async function handleGenerateAlias(request, env) {
  try {
    const url = new URL(request.url);
    const customPrefix = url.searchParams.get('prefix');
    if (customPrefix) {
      const trimmed = customPrefix.trim();
      if (trimmed.length > 30) return new Response(JSON.stringify({ error: '前缀最长30个字符' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) return new Response(JSON.stringify({ error: '前缀只允许字母、数字、.、_、-' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    const alias = customPrefix ? customPrefix.trim() : generateRandomAlias();
    const expireMinutes = parseInt(env.EXPIRE_MINUTES || '10');
    const signature = await createAliasSignature(alias, env.SECRET_KEY, expireMinutes);

    return new Response(JSON.stringify({
      email: `${alias}@${env.DOMAIN}`,
      alias,
      signature,
      expiresAt: Date.now() + expireMinutes * 60 * 1000
    }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { 
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理：获取邮件
async function handleGetEmails(alias, signature, env) {
  try {
    // 验证签名
    if (!verifyAliasSignature(alias, signature, env.SECRET_KEY)) {
      return new Response(JSON.stringify({ error: 'Invalid or expired signature' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 从索引列表获取邮件 ID（避免 list()）
    const idsJson = await env.ALIAS_CACHE.get(`email_ids:${alias}`);
    if (!idsJson) {
      return new Response(JSON.stringify({ emails: [], count: 0 }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    const ids = JSON.parse(idsJson);
    const emails = await Promise.all(
      ids.map(async (id) => {
        const data = await env.ALIAS_CACHE.get(`email:${alias}:${id}`);
        return data ? JSON.parse(data) : null;
      })
    );

    const validEmails = emails.filter(e => e !== null).sort((a, b) => b.receivedAt - a.receivedAt);

    return new Response(JSON.stringify({
      emails: validEmails,
      count: validEmails.length
    }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理：删除邮箱
async function handleDeleteAlias(alias, signature, env) {
  try {
    if (!verifyAliasSignature(alias, signature, env.SECRET_KEY)) {
      return new Response(JSON.stringify({ error: 'Invalid signature' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 从索引列表获取邮件 ID 并删除（避免 list()）
    const idsJson = await env.ALIAS_CACHE.get(`email_ids:${alias}`);
    if (idsJson) {
      const ids = JSON.parse(idsJson);
      await Promise.all(ids.map(id => env.ALIAS_CACHE.delete(`email:${alias}:${id}`)));
    }
    await env.ALIAS_CACHE.delete(`email_ids:${alias}`);

    return new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理：接收邮件
async function handleIngestEmail(request, env) {
  try {
    const formData = await request.formData();
    const to = formData.get('to');
    const from = formData.get('from');
    const subject = formData.get('subject') || '(无主题)';
    const text = formData.get('text') || '';
    const html = formData.get('html') || '';
    
    // 提取别名
    const [alias] = to.split('@');
    
    // 创建邮件对象
    const email = {
      id: crypto.randomUUID(),
      from,
      subject,
      body: text || html,
      receivedAt: Date.now()
    };

    // 保存到 KV
    const ttl = parseInt(env.EXPIRE_MINUTES || '10') * 60;
    await env.ALIAS_CACHE.put(
      `email:${alias}:${email.id}`,
      JSON.stringify(email),
      { expirationTtl: ttl }
    );
    
    // 追加邮件 ID 到索引列表（避免使用 list()）
    const existingIds = await env.ALIAS_CACHE.get(`email_ids:${alias}`);
    const ids = existingIds ? JSON.parse(existingIds) : [];
    if (ids.length >= 100) {
      const removeIds = ids.splice(0, ids.length - 99);
      await Promise.all(removeIds.map(id => env.ALIAS_CACHE.delete(`email:${alias}:${id}`)));
    }
    ids.push(email.id);
    await env.ALIAS_CACHE.put(`email_ids:${alias}`, JSON.stringify(ids), { expirationTtl: ttl });

    return new Response(JSON.stringify({ success: true, emailId: email.id }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// HTML 模板
const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>临时邮箱 - 免费一次性临时邮件服务 | Temp Mail</title>
  <meta name="description" content="免费临时邮箱服务，一键生成一次性邮箱地址。无需注册，阅后即焚，保护隐私。支持自定义前缀，自动接收验证码邮件，适用于网站注册、测试等场景。">
  <meta name="keywords" content="临时邮箱,一次性邮箱,临时邮件,免费临时邮箱,temp mail,disposable email,temporary email,验证码接收,隐私保护,匿名邮箱,临时Email">
  <meta name="robots" content="index, follow">
  <meta name="author" content="mrwuliu">
  <meta name="theme-color" content="#000000">
  <link rel="canonical" href="https://tempemail.mrwuliu.top/">
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='45' fill='%23f8bbd0'/><g fill='%23f48fb1'><ellipse cx='35' cy='38' rx='12' ry='18' transform='rotate(-30 35 38)'/><ellipse cx='65' cy='38' rx='12' ry='18' transform='rotate(30 65 38)'/><ellipse cx='30' cy='58' rx='12' ry='18' transform='rotate(-15 30 58)'/><ellipse cx='70' cy='58' rx='12' ry='18' transform='rotate(15 70 58)'/><ellipse cx='50' cy='70' rx='12' ry='18' transform='rotate(0 50 70)'/></g><circle cx='50' cy='50' r='10' fill='%23fff59d'/><circle cx='48' cy='47' r='2' fill='%23ffcc02'/><circle cx='53' cy='49' r='2' fill='%23ffcc02'/><circle cx='50' cy='54' r='1.5' fill='%23ffcc02'/></svg>" type="image/svg+xml">

  <!-- Open Graph -->
  <meta property="og:type" content="website">
  <meta property="og:title" content="临时邮箱 - 免费一次性临时邮件服务">
  <meta property="og:description" content="免费临时邮箱，一键生成一次性邮箱地址。无需注册，阅后即焚，保护隐私安全。">
  <meta property="og:url" content="https://tempemail.mrwuliu.top/">
  <meta property="og:site_name" content="Temp Mail">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:image" content="https://mrwuliu.top/images/images/ffca1fef-9475-4eb5-a43e-4f10ebc1ca7b.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">

  <!-- Twitter Card -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="临时邮箱 - 免费一次性临时邮件服务">
  <meta name="twitter:description" content="免费临时邮箱，一键生成一次性邮箱地址。无需注册，阅后即焚，保护隐私安全。">
  <meta name="twitter:image" content="https://mrwuliu.top/images/images/ffca1fef-9475-4eb5-a43e-4f10ebc1ca7b.png">

  <!-- JSON-LD Structured Data -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    "name": "临时邮箱 Temp Mail",
    "url": "https://tempemail.mrwuliu.top/",
    "description": "免费临时邮箱服务，一键生成一次性邮箱地址，无需注册，阅后即焚，保护隐私。",
    "applicationCategory": "UtilitiesApplication",
    "operatingSystem": "Web",
    "offers": {
      "@type": "Offer",
      "price": "0",
      "priceCurrency": "CNY"
    },
    "featureList": ["一键生成临时邮箱", "自动接收验证码", "阅后即焚", "自定义邮箱前缀", "无需注册"]
  }
  </script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {
        "@type": "Question",
        "name": "什么是临时邮箱？",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "临时邮箱是一种一次性使用的邮箱服务，生成后可正常接收邮件，过期后自动销毁，无需注册，保护您的真实邮箱不被泄露。"
        }
      },
      {
        "@type": "Question",
        "name": "临时邮箱安全吗？",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "临时邮箱通过 HMAC 签名认证保护您的邮件内容，只有持有签名的人才能查看邮件。邮件到期后自动从服务器删除，不留任何痕迹。"
        }
      },
      {
        "@type": "Question",
        "name": "临时邮箱能用来做什么？",
        "acceptedAnswer": {
          "@type": "Answer",
          "text": "临时邮箱适用于网站注册验证、接收验证码、测试邮件功能、防止垃圾邮件骚扰等场景。不适用于重要账号绑定和长期通信。"
        }
      }
    ]
  }
  </script>

  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="manifest" href="/manifest.json">
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;700;900&display=swap');
    body { font-family: 'Noto Serif SC', Georgia, serif; }
    .no-scrollbar::-webkit-scrollbar { display: none; }
    .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
    .paper-texture { background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noise'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%' height='100%' filter='url(%23noise)' opacity='0.05'/%3E%3C/svg%3E"); }
  </style>
</head>
<body class="bg-[#e8e4d9] text-black min-h-screen paper-texture">
  <div class="p-4 md:p-8 lg:p-12 max-w-6xl mx-auto">
    <header class="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
      <div>
        <h1 class="text-4xl md:text-5xl font-black tracking-tight mb-2">Temp Mail</h1>
        <p class="opacity-60 text-lg">临时邮箱，阅后即焚</p>
      </div>
      <div id="statusBadge" class="hidden px-4 py-2 bg-white border-2 border-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] -rotate-1">
        <span class="text-sm font-bold">自动刷新中</span>
      </div>
    </header>

    <div class="grid md:grid-cols-[380px_1fr] gap-6">
      <!-- 左侧：邮箱生成 -->
      <section class="bg-white border-2 border-black p-6 shadow-[6px_6px_0_0_rgba(0,0,0,1)] rotate-[0.5deg]">
        <div class="mb-6">
          <label class="block text-xs font-black uppercase tracking-widest mb-3 opacity-70">自定义前缀</label>
          <div class="relative">
            <input type="text" id="prefixInput" placeholder="留空随机生成" 
              class="w-full pl-4 pr-28 py-3 border-2 border-black font-mono text-lg focus:outline-none focus:shadow-[3px_3px_0_0_rgba(0,0,0,1)] transition-shadow">
            <span class="absolute right-4 top-1/2 -translate-y-1/2 font-bold opacity-50">@<span id="domainDisplay">loading...</span></span>
          </div>
        </div>

        <button id="generateBtn" class="w-full py-4 bg-black text-white font-black text-lg uppercase tracking-wide border-2 border-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] hover:shadow-[2px_2px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all">
          生成邮箱
        </button>

        <div id="emailDisplay" class="hidden mt-6 p-4 bg-[#fff9c4] border-2 border-black -rotate-1">
          <div class="text-xs font-black uppercase tracking-widest mb-2 opacity-70">你的临时邮箱</div>
          <div id="emailAddress" class="text-xl font-bold font-mono break-all mb-2"></div>
          <div id="emailInfo" class="text-sm opacity-60"></div>
        </div>

        <div id="actionButtons" class="hidden mt-4 flex gap-3">
          <button id="copyBtn" class="flex-1 py-3 bg-white border-2 border-black font-bold shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all">复制</button>
          <button id="deleteBtn" class="flex-1 py-3 bg-[#ffcdd2] border-2 border-black font-bold shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all">删除</button>
        </div>
      </section>

      <!-- 右侧：收件箱 -->
      <section class="bg-white border-2 border-black p-6 shadow-[6px_6px_0_0_rgba(0,0,0,1)] -rotate-[0.5deg]">
        <div class="flex items-center justify-between mb-6">
          <h2 class="text-2xl font-black">收件箱</h2>
          <div id="emailCount" class="px-3 py-1 bg-black text-white text-sm font-bold">0</div>
        </div>
        
        <div id="emailList" class="space-y-4 max-h-[500px] overflow-y-auto no-scrollbar">
          <div class="text-center py-12 opacity-50">
            <div class="text-6xl mb-4">✉️</div>
            <p>点击「生成邮箱」开始使用</p>
          </div>
        </div>
      </section>
    </div>

    <!-- 邮件详情弹窗 -->
    <div id="emailModal" class="hidden fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div class="bg-[#e8e4d9] border-2 border-black w-full max-w-2xl max-h-[80vh] overflow-y-auto shadow-[8px_8px_0_0_rgba(0,0,0,1)]">
        <div class="sticky top-0 bg-black text-white p-4 flex justify-between items-center">
          <span class="font-black text-lg">邮件详情</span>
          <button id="modalClose" class="px-4 py-2 bg-white text-black font-bold border-2 border-white hover:bg-gray-100">关闭</button>
        </div>
        <div class="p-6 space-y-4">
          <div class="grid grid-cols-[80px_1fr] gap-2 items-baseline">
            <span class="text-xs font-black uppercase opacity-50">发件人</span>
            <span id="detailFrom" class="font-bold break-all"></span>
          </div>
          <div class="grid grid-cols-[80px_1fr] gap-2 items-baseline">
            <span class="text-xs font-black uppercase opacity-50">收件人</span>
            <span id="detailTo" class="font-mono text-sm break-all"></span>
          </div>
          <div class="grid grid-cols-[80px_1fr] gap-2 items-baseline">
            <span class="text-xs font-black uppercase opacity-50">主题</span>
            <span id="detailSubject" class="font-bold"></span>
          </div>
          <div class="grid grid-cols-[80px_1fr] gap-2 items-baseline">
            <span class="text-xs font-black uppercase opacity-50">时间</span>
            <span id="detailTime" class="opacity-70"></span>
          </div>
          <hr class="border-black">
          <div>
            <div class="text-xs font-black uppercase opacity-50 mb-2">内容</div>
            <div id="detailContent" class="bg-white border-2 border-black p-4 whitespace-pre-wrap font-mono text-sm max-h-[300px] overflow-y-auto"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- SEO: Features + FAQ Section -->
    <section class="mt-12 grid md:grid-cols-3 gap-4">
    <div class="bg-white border-2 border-black p-5 shadow-[4px_4px_0_0_rgba(0,0,0,1)]">
      <div class="text-3xl mb-3">⚡</div>
      <h3 class="font-black text-lg mb-2">一键生成</h3>
      <p class="text-sm opacity-70">无需注册，点击即可获得一个临时邮箱地址。支持自定义前缀，满足个性化需求。</p>
    </div>
    <div class="bg-white border-2 border-black p-5 shadow-[4px_4px_0_0_rgba(0,0,0,1)] rotate-[0.5deg]">
      <div class="text-3xl mb-3">🔒</div>
      <h3 class="font-black text-lg mb-2">隐私保护</h3>
      <p class="text-sm opacity-70">使用临时邮箱注册网站，真实邮箱永不泄露。邮件到期自动销毁，阅后即焚。</p>
    </div>
    <div class="bg-white border-2 border-black p-5 shadow-[4px_4px_0_0_rgba(0,0,0,1)] -rotate-[0.5deg]">
      <div class="text-3xl mb-3">🆓</div>
      <h3 class="font-black text-lg mb-2">完全免费</h3>
      <p class="text-sm opacity-70">基于 Cloudflare Workers 构建，零成本运营。无广告、无限制、无需注册，即开即用。</p>
    </div>
  </section>

  <section class="mt-8 bg-white border-2 border-black p-6 shadow-[6px_6px_0_0_rgba(0,0,0,1)]">
    <h2 class="text-2xl font-black mb-6">常见问题</h2>
    <div class="space-y-4">
      <details class="border-2 border-black p-4">
        <summary class="font-bold cursor-pointer">什么是临时邮箱？</summary>
        <p class="mt-3 text-sm opacity-70">临时邮箱（Temp Mail）是一种一次性使用的邮箱服务。您可以生成一个临时的邮箱地址来接收邮件，用于网站注册、接收验证码等场景。邮件过期后自动销毁，保护您的真实邮箱不被垃圾邮件骚扰。</p>
      </details>
      <details class="border-2 border-black p-4">
        <summary class="font-bold cursor-pointer">临时邮箱安全吗？</summary>
        <p class="mt-3 text-sm opacity-70">安全。我们使用 HMAC 签名认证保护您的邮件，只有持有签名的人才能查看邮件内容。邮件到期后自动从服务器删除，不留痕迹。所有数据传输均使用 HTTPS 加密。</p>
      </details>
      <details class="border-2 border-black p-4">
        <summary class="font-bold cursor-pointer">临时邮箱能用来做什么？</summary>
        <p class="mt-3 text-sm opacity-70">适用于：网站注册验证、接收短信验证码替代方案、测试邮件功能、防止营销邮件骚扰、保护个人隐私等。不建议用于重要账号绑定或长期通信。</p>
      </details>
      <details class="border-2 border-black p-4">
        <summary class="font-bold cursor-pointer">临时邮箱地址有效期多久？</summary>
        <p class="mt-3 text-sm opacity-70">默认有效期为 10 分钟，邮件到期后自动从服务器删除。您可以在有效期内随时查看收到的邮件。</p>
      </details>
      <details class="border-2 border-black p-4">
        <summary class="font-bold cursor-pointer">支持自定义邮箱前缀吗？</summary>
        <p class="mt-3 text-sm opacity-70">支持！您可以在输入框中填写自定义前缀（如 yourname），生成 yourname@temp.mrwuliu.top 的临时邮箱地址。支持字母、数字、点、下划线和连字符。</p>
      </details>
    </div>
  </section>

  <!-- Share Buttons -->
  <section class="mt-8 bg-white border-2 border-black p-6 shadow-[4px_4px_0_0_rgba(0,0,0,1)]">
    <h2 class="text-lg font-black mb-4">分享给朋友</h2>
    <div class="flex flex-wrap gap-3">
      <button onclick="shareToTwitter()" class="px-5 py-3 bg-black text-white font-bold border-2 border-black shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all text-sm">𝕏 分享到 Twitter</button>
      <button onclick="shareToWeibo()" class="px-5 py-3 bg-[#e6162d] text-white font-bold border-2 border-black shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all text-sm">📱 分享到微博</button>
      <button onclick="copyShareLink()" class="px-5 py-3 bg-white font-bold border-2 border-black shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all text-sm">📋 复制链接</button>
    </div>
  </section>

  <footer class="mt-12 text-center opacity-40 text-sm pb-8">
    <p>临时邮箱 Temp Mail — 免费一次性临时邮件服务 | Powered by Cloudflare Workers</p>
    <p class="mt-1">开源项目：<a href="https://github.com/cf-tempmail/cf-tempmail-cli" class="underline" target="_blank" rel="noopener">GitHub</a></p>
  </footer>

  </div>

  <script>
    let currentAlias = null;
    let currentSignature = null;
    let currentEmail = null;
    let emailsData = [];
    let refreshInterval = null;
    let lastEmailCount = 0;

    const $ = id => document.getElementById(id);
$('domainDisplay').textContent = location.hostname === 'localhost' ? location.host : 'temp.mrwuliu.top';

    $('generateBtn').addEventListener('click', async () => {
      try {
        const prefix = $('prefixInput').value.trim();
        const url = prefix ? '/api/alias?prefix=' + encodeURIComponent(prefix) : '/api/alias';
        const res = await fetch(url);
        if (!res.ok) throw new Error('生成失败');
        const data = await res.json();
        
        currentAlias = data.alias;
        currentSignature = data.signature;
        currentEmail = data.email;
        
        const domain = data.email.split('@')[1];
        if (domain) $('domainDisplay').textContent = domain;
        
        $('emailAddress').textContent = data.email;
        $('emailInfo').textContent = '过期: ' + new Date(data.expiresAt).toLocaleString('zh-CN');
        $('emailDisplay').classList.remove('hidden');
        $('actionButtons').classList.remove('hidden');
        $('generateBtn').textContent = '重新生成';
        
        emailsData = [];
        lastEmailCount = 0;
        renderEmails();
        startAutoRefresh();
      } catch (e) {
        alert('生成失败: ' + e.message);
      }
    });

    $('copyBtn').addEventListener('click', () => {
      if (currentEmail) {
        navigator.clipboard.writeText(currentEmail).then(() => {
          $('copyBtn').textContent = '已复制!';
          setTimeout(() => $('copyBtn').textContent = '复制', 1500);
        });
      }
    });

    $('deleteBtn').addEventListener('click', async () => {
      if (!confirm('确定删除？')) return;
      try {
        await fetch('/api/delete/' + currentAlias + '/' + currentSignature, { method: 'DELETE' });
        stopAutoRefresh();
        currentAlias = null;
        currentSignature = null;
        currentEmail = null;
        emailsData = [];
        $('emailDisplay').classList.add('hidden');
        $('actionButtons').classList.add('hidden');
        $('generateBtn').textContent = '生成邮箱';
        $('prefixInput').value = '';
        renderEmails();
      } catch (e) {
        alert('删除失败');
      }
    });

    async function loadEmails() {
      if (!currentAlias || !currentSignature) return;
      try {
        const res = await fetch('/api/emails/' + currentAlias + '/' + currentSignature);
        if (!res.ok) return;
        const data = await res.json();
        const newEmails = data.emails || [];
        
        if (newEmails.length > lastEmailCount) {
          if (lastEmailCount > 0 && Notification.permission === 'granted') {
            new Notification('新邮件到达!');
          }
        }
        lastEmailCount = newEmails.length;
        emailsData = newEmails;
        renderEmails();
      } catch (e) {}
    }

    function renderEmails() {
      $('emailCount').textContent = emailsData.length;
      
      if (emailsData.length === 0) {
        $('emailList').innerHTML = '<div class="text-center py-12 opacity-50"><div class="text-6xl mb-4">📭</div><p>暂无邮件，等待中...</p></div>';
        return;
      }

      $('emailList').innerHTML = emailsData.map((email, i) => {
        const preview = (email.body || '').substring(0, 80);
        return '<div class="p-4 border-2 border-black bg-white shadow-[3px_3px_0_0_rgba(0,0,0,1)] hover:shadow-[1px_1px_0_0_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer" data-idx="' + i + '" style="transform: rotate(' + (i % 2 ? 0.5 : -0.5) + 'deg)">' +
          '<div class="flex justify-between items-start mb-2">' +
            '<span class="font-bold truncate flex-1">' + esc(email.from) + '</span>' +
            '<span class="text-xs opacity-50 ml-2">' + new Date(email.receivedAt).toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'}) + '</span>' +
          '</div>' +
          '<div class="font-black text-lg mb-1">' + esc(email.subject || '(无主题)') + '</div>' +
          '<div class="text-sm opacity-60 truncate">' + esc(preview) + '</div>' +
        '</div>';
      }).join('');

      $('emailList').querySelectorAll('[data-idx]').forEach(el => {
        el.addEventListener('click', () => showDetail(emailsData[+el.dataset.idx]));
      });
    }

    function showDetail(email) {
      if (!email) return;
      $('detailFrom').textContent = email.from || '';
      $('detailTo').textContent = currentEmail || '';
      $('detailSubject').textContent = email.subject || '(无主题)';
      $('detailTime').textContent = new Date(email.receivedAt).toLocaleString('zh-CN');
      $('detailContent').textContent = email.body || '';
      $('emailModal').classList.remove('hidden');
    }

    $('modalClose').addEventListener('click', () => $('emailModal').classList.add('hidden'));
    $('emailModal').addEventListener('click', e => { if (e.target === $('emailModal')) $('emailModal').classList.add('hidden'); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') $('emailModal').classList.add('hidden'); });

    function startAutoRefresh() {
      stopAutoRefresh();
      $('statusBadge').classList.remove('hidden');
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
      }
      refreshInterval = setInterval(loadEmails, 5000);
      loadEmails();
    }

    function stopAutoRefresh() {
      if (refreshInterval) {
        clearInterval(refreshInterval);
        refreshInterval = null;
      }
      $('statusBadge').classList.add('hidden');
    }

    function esc(t) {
      if (!t) return '';
      const d = document.createElement('div');
      d.textContent = t;
      return d.innerHTML;
    }

    function shareToTwitter() {
      const text = '推荐一个超好用的免费临时邮箱服务！一键生成，阅后即焚，保护隐私 🌸';
      const url = 'https://tempemail.mrwuliu.top/';
      window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(url), '_blank');
    }

    function shareToWeibo() {
      const title = '推荐一个免费临时邮箱服务！';
      const url = 'https://tempemail.mrwuliu.top/';
      window.open('https://service.weibo.com/share/share.php?title=' + encodeURIComponent(title) + '&url=' + encodeURIComponent(url), '_blank');
    }

    function copyShareLink() {
      navigator.clipboard.writeText('https://tempemail.mrwuliu.top/').then(() => {
        const btn = event.target.closest('button');
        const original = btn.textContent;
        btn.textContent = '已复制！';
        setTimeout(() => btn.textContent = original, 1500);
      });
    }
  </script>
</body>
</html>`;
