---
title: 静态优先交付与性能
description: 了解 VPS 上的静态 HTML 交付，以及编辑预览和未生成页面如何回退。
---

正式站以 2 核 CPU、4 GB 内存的 VPS 为起步配置。公开站从本地发布文件交付已生成的 HTML，编辑预览和产物读取失败可走 SSR。 [VPS 部署指南](/docs/deployment/)

## Node 的发布文件

单机与容器部署通过 `CMS_STATIC_DOCUMENT_URLS` 选择参与发布的公开地址，并用私有、持久化的 `CMS_STATIC_DOCUMENT_DIR` 保存发布文件。同一 Compose 主机上的副本可共享数据卷。命中发布文件的响应带有 `X-Sitenera-Static-Document: FILE`。本地核对中该路径记录了零 SQL、零 Redis 命令。同一首页的 Redis 整页缓存命中执行了 1 条 Redis 命令。[实测报告](/docs/verification/)

## 重复请求同一个公开地址

将地址替换成自己站点的规范 URL。选处于相同地理位置的客户端，用相同 URL 和请求条件连续测量。以下命令使用匿名 GET，记录响应状态、缓存头、TTFB 和完整下载时间。

```sh
url=https://www.example.com/ja-jp/
for run in 1 2 3 4 5; do
  curl -sS --compressed -o /dev/null -D - \
    -w 'status=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s bytes=%{size_download}\n' \
    "$url" | awk '/^(HTTP\/|status=)/ || tolower($0) ~ /^(age|x-sitenera-static-document|cache-control|content-encoding|etag):/'
done
```

- 在源站响应中用 `X-Sitenera-Static-Document: FILE` 确认 Node 返回了发布文件。如果 Nginx 启用了整页缓存，结合网关的缓存状态区分命中与回源。首次执行也可能命中已有缓存。
- 每种语言分别保存一组样本，报告中位数和样本数。curl 的 TTFB 和下载时间不包含浏览器排版与绘制。

## 检查发布后的新内容

在测试页面改一个便于识别的标题，保存后重新访问公开地址并检查正文。记录新内容何时可见，并逐语言复查。对比普通匿名地址、带参数地址、带访客同意选择的请求和编辑器预览时，分别记录结果。若启用了版本化静态交付，还应确认响应版本已切换，再比较更新前后的缓存表现。

## 查版本、回滚和停用静态交付

如果编辑已保存但访客仍看到旧文，先核对 URL 和语言，再检查 VPS 上的 Nginx 响应。用 `FILE` 和正文确认源站已切换到新版。源站正文正确时，再检查 Nginx 整页缓存或浏览器缓存。

### 在 VPS 上核对发布版本

选用与你的部署方式对应的命令。单机命令从项目根目录执行，`.env.standalone` 需使用部署实例的发布目录。Compose 命令在实际部署的 Compose 项目中执行，`web` 是公开站服务。

```sh
node --env-file=.env.standalone ./deploy/standalone/sitenera/server/static-documents.mjs status https://example.test/ja-jp
docker compose exec web node ./dist/server/static-documents.mjs status https://example.test/ja-jp
```

核对输出中的 `url` 和 `release`。`release: null` 表示当前目录中没有该地址的发布指针。确认 URL 和目录后，可将命令中的 `status` 替换为下表中的操作，并在 URL 后加 `--yes`。

| 场景 | 维护者操作 | 操作后检查 |
| --- | --- | --- |
| 本次 HTML 有问题，暂时让读者看到上一版 | 对同一 URL 运行 `rollback`，写操作需加 `--yes` | 验证公开 HTML 已切回；CMS 正文仍保持当前值 |
| 要下架、迁移或限制页面，先退出静态交付 | 运行 `disable`，加 `--yes` | 普通访客走常规路径；随后按[编辑手册](/docs/editorial/)处理内容 |
| 已修复配置，准备恢复静态交付 | 运行 `restore`，加 `--yes` | 确认恢复的版本，或等待下一次预热生成；重新检查公开内容 |

每次改动后先复查源站正文，再复查 访客使用的公开地址和对应语言。当前与上一版本引用的主题资源都应保留到验收结束。

准备上线时，查看[部署方式与验收步骤](/docs/deployment/)。
