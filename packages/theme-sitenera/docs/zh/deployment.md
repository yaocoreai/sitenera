---
title: 部署与上线演练
description: 以 2 核 4 GB VPS 为起步配置，在测试域名走通发布，再切到正式域名。
---

**正式站以 2 核 CPU、4 GB 内存的 VPS 为起步配置。** 访客通过 Nginx 的 HTTPS 入口访问公开站，Admin 通过独立域名接入。公开站可用 Node.js 单机或容器运行。

把数据库、Redis 和持久化发布目录放在同一台机器或同一机房。按 SSR 峰值、后台任务和数据库实际用量扩容。

## 先选适合团队的环境

| 环境 | 适合谁 | 需要准备什么 |
| --- | --- | --- |
| VPS 上的 Node 单机 | 希望用进程管理器监督公开站与后台 | Nginx、Node、数据库、媒体存储和 HTTPS |
| VPS 上的容器 | 使用 Compose 管理服务与发布 | Nginx、容器运行环境、数据库、Redis、对象存储和部署配置 |

如果只是评估功能，[本地教程](/docs/quickstart/)就可以完成第一次发布。下面的步骤用于准备自己的测试或正式环境。

## 配置 VPS 的域名与 HTTPS

1. 将公开站和后台的 DNS 记录指向 VPS，为两个域名配置有效的 HTTPS 证书。
2. 在 Nginx 为公开站和后台分别配置虚拟主机与上游，保留原请求主机名和 HTTPS 协议。应用端口通过本机或容器网络访问。
3. 启用 Nginx 整页缓存时，仅缓存可共享的匿名公开响应。验证语言、Cookie、查询参数以及更新和下架后的失效行为。

### 启用 VPS 静态 HTML 发布

```dotenv
CMS_STATIC_DOCUMENT_URLS=https://site-staging.example.com/*
CMS_STATIC_DOCUMENT_DIR=/srv/sitenera/static-documents
```

使用站点的规范 HTTPS 来源，`/*` 覆盖该来源中符合条件的路由。也可填写逗号分隔的具体 URL。单机使用进程可写的私有持久目录；仓库的 Compose 配置已在公开站容器内挂载 `/app/static-documents`。同机副本应使用同一目录，并保留一个负责消费任务与渲染的 `SERVICE_ROLE=all` 实例。保存测试页后，先确认源站正文为新版并返回 `X-Sitenera-Static-Document: FILE`，再核对访客使用的公开地址。 [版本查询与回滚](/docs/delivery/#在-vps-上核对发布版本)

## 先确认后台要连到哪里

Sitenera 分别构建公开站和后台。后台的 API 地址取自 `SERVICE_ORIGINS` 的第一项。演练时可以使用 `https://site-staging.example.com` 和 `https://admin-staging.example.com`：公开站地址放第一项，并允许后台来源访问公开站接口。

连接数据库及媒体存储后，确认迁移操作的目标环境和当前迁移状态。首次上线前设置应用和主题所需的密钥。更新已有站点时，先记录当前构建版本并备份数据库与媒体，确认团队知道怎样恢复。

## Node 单机

用 `.env.standalone` 配置公开站和后台地址、数据库、存储与密钥。确认目标数据库后再执行迁移。

```sh
npm run build:standalone
npm run build:standalone --prefix apps/admin
npm run migrate -- direct:standalone
```

在目标环境分别启动公开站和后台。生产环境通常由进程管理器监督这两个进程。

```sh
npm start
npm run start:standalone --prefix apps/admin
```

在公开站能打开、后台也能显示正确站点之后，继续做发布验收。

## 容器

构建机运行 `npm run pack:container` 生成发布包。在目标环境配置数据库、Redis、对象存储和密钥，再运行 `npm run deploy:container`。发布后分别访问公开站与后台，检查目标数据库的迁移状态。默认 Compose 部署运行两个 Web 副本，两个都处理 HTTP 和后台任务。发布时，Nginx 先把流量切离要更新的副本，等更新后的副本通过健康检查再恢复接流量。从旧的三副本配置升级时，首次发布成功后会停止退役的第三个容器。

滚动发布会更新 Nginx 的 `sitenera_web` 上游。多个 Web 副本在线时，Nginx 在 worker 之间共享失败记录，并在一次失败后暂避该副本 1 秒。Docker 按 Compose 的重启策略恢复已退出的容器。

在公开站使用 `proxy_pass http://sitenera_web` 的位置，通过绝对路径引入部署目录下的 `deploy/container/nginx/web-failover.conf`。替换该位置已有的同名指令，再运行 `nginx -t` 并重载。该片段将连接超时设为 350 毫秒，在 2 秒的重试窗口内最多尝试 3 个上游。保持 `non_idempotent` 关闭，避免 Nginx 重发已经转给应用的 POST。响应读取超时仍由站点现有配置决定。

## 配置速查：出问题时改哪一处

测试环境的公开站与后台地址可以这样写：

```dotenv
SERVICE_ORIGINS=https://site-staging.example.com,https://admin-staging.example.com
```

Origin 只包含协议、主机和可选端口。后台构建会读取第一项作为 API 基地址。更换公开站地址后，核对公开站运行配置，并用新的地址重新构建后台。

| 配置 | 用在什么地方 | 什么时候查 |
| --- | --- | --- |
| `SERVICE_ORIGINS` | 公开站允许的来源，以及后台构建时的 API 地址 | 后台连错站点、登录请求被拒绝 |
| `SITE_HOSTS` | Node 公开站构建使用的允许主机列表，包含仍需服务的别名域 | 新域名已解析但 Node 拒绝访问；更新列表后重新构建 |
| `THEME_DIR` | 公开站构建选择的主题目录，目录在 `packages/` 下并包含 `manifest.ts` | 页面使用了错误的模板，或安装读取不到预期主题 |
| `THEME_KEY` | 公开站运行时的主题票据密钥，至少 32 个字符 | 安装向导或编辑器无法读取主题 |
| `APP_KEY` | 公开站的加密、会话摘要及存储签名根密钥 | 部署更新后会话或签名失效；已有站点应保留与数据匹配的密钥 |
| `DATABASE_DRIVER` 与 `DATABASE_FILE` 或 `DATABASE_URL` | Node 选择并连接数据库 | 迁移连错库、后台看不到预期数据 |

地址与主机名可以进入环境配置。应用密钥、主题密钥和实际资源凭证使用目标环境的私有配置或 Secret。发布前确认公开站和后台使用的是同一组预期地址。

## 用一条测试新闻完成验收

1. 在测试域打开公开首页，再登录后台。新站按照[初始化步骤](/docs/quickstart/#初始化站点)完成安装。
2. 保存一条带标记的新内容，从访客地址核对标题、封面和链接。再打开其他语言，检查译文、语言切换与 SEO 输出。
3. 验证公开站媒体、站点地图和一个旧地址的跳转。企业官网有询盘入口时，再送出一条标记过的测试留言并在后台找到它。
4. 内容更新且使用 SSG 的地址，记录新产物何时公开可见。切换正式域名前，保存本轮验收结果及恢复步骤。

| 遇到的现象 | 先检查 |
| --- | --- |
| 后台能打开但无法登录或读取列表 | `SERVICE_ORIGINS` 第一项是否为公开 API，后台来源是否被允许 |
| 页面打开了，但图片上传或预览失败 | 存储配置、签名上传地址，以及存储服务允许的后台来源 |
| 后台已保存，访客仍看到旧内容 | 先查 VPS 源站正文及发布版本，再查 Nginx 与浏览器缓存 |

准备换域时，继续阅读[站点、域名与换域](/docs/domains/)。
