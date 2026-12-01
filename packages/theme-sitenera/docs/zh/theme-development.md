---
title: 主题开发实战 · 写一个可编辑公告区块
description: 从 Lite 演示的主题副本出发，定义字段、渲染公告并验证首页和区块工作台。
---

**本例已跑通。** 将下方三段示例原样放进 Lite 主题副本后，静态首页渲染了实例标题 **Open day in May** 和实例正文；区块工作台的默认场景显示 **What’s new** 和默认正文。两处共用同一个渲染组件，区别来自页面实例是否为字段提供了值。

你已经能在后台改页面。现在换一个角度：工作室希望客户能自己改一条公告，你需要交付一个只有标题和正文两个字段的区块。这个练习会让你同时看到代码默认值、页面实例值和最终 HTML。

## 复制一个可以运行的起点

在仓库根目录安装依赖后，复制 Lite 主题到一个还未存在的目录。这里使用 `theme-lab`。演示只加载这个副本和本地 mock。

```sh
cp -R packages/theme-lite packages/theme-lab
THEME_DIR=theme-lab npm run dev:demo
```

打开 [localhost:4321](http://localhost:4321)，确认看到 Lite 首页。保持开发服务运行，再添加以下文件。

## 定义后台字段

在副本中创建 `sections/announcement/setting.ts`。目录名 `announcement` 是区块键。这里把区块归到 `page` 组，因为 Lite 的 `page.main` 槽位接收这个组。

```ts
import { defineSection } from "@platform/theme/define.ts";

export default defineSection({
  label: "Announcement",
  groups: ["page"],
  settings: [
    { type: "text", id: "title", label: "Heading", locale: true, default: "What’s new" },
    { type: "textarea", id: "body", label: "Message", locale: true, default: "Add a short announcement." },
  ],
  messages: [],
});
```

字段 ID 是渲染代码读到的键。需要按语言管理文案时，给字段声明 `locale: true`。保存过内容后，改字段 ID 会让旧实例的值对不上，需要同步处理已有配置。

## 把字段渲染成页面

在同一目录创建 `render.astro`。用主题契约的 `useSection` 读实例值，保留实例的片段标记，供编辑预览定位和刷新区块。标题使用二级标题，页面仍保留自己的一级标题。

```astro
---
import { useSection, type SectionProps } from "@platform/theme/use.ts";

const section = useSection(Astro.props as SectionProps);
const title = section.text("title");
const body = section.text("body");
---
<section class="lite-panel" data-cms-fragment={section.id}>
  {title && <h2>{title}</h2>}
  {body && <p>{body}</p>}
</section>
```

## 用一条公告验证实例数据

打开副本的 `mocks/pages/home.ts`，把下面一项加入 `slots["page.main"]` 的数组末尾。该文件已导入 `defineMockSection`。

```ts
defineMockSection({
  key: "announcement",
  settings: {
    title: "Open day in May",
    body: "Visit the studio to meet the people behind the website.",
  },
}),
```

刷新首页，应该看到 **Open day in May**。再打开[区块工作台](http://localhost:4321/_demo)，选择 **Announcement**。默认场景应显示 **What’s new**。首页与工作台显示不同标题，说明默认值与实例内容确实分别生效。

要验证静态导出，运行下面的命令。它会将当前演示构建输出到 `deploy/demo/`。

```sh
THEME_DIR=theme-lab npm run build:demo
```

## 出现问题时从哪里查

| 现象 | 检查点 |
| --- | --- |
| 工作台没有 Announcement | 区块目录是否属于选中的 `theme-lab`，两个文件名是否正确 |
| 工作台能看见，首页没有 | mock 的区块键、`page.main` 槽位和 `page` 分组是否对应 |
| 首页显示错误文案 | 检查实例设置中的 `title`、`body` 与渲染中读取的键 |
| 演示可用，但正式编辑器需要真实内容 | 在正式应用选择自己的主题后，从后台创建区块实例并发布；演示数据只由工作台和静态演示使用 |

下一步可以查看[主题与模板](/docs/themes/)和[请求与发布技术参考](/docs/reference/)。
