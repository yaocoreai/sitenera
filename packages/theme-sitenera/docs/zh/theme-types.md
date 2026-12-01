---
title: 主题自定义类型与资源引用
description: 沿询盘表单的真实接入路径检查类型注册、后台选择、公开数据和主题渲染。
---

**多个区块要使用同一份业务资源时，把资源注册成可选择的类型，区块保存引用。** 现有询盘表单展示了这条路径：Service 解析公开数据，Admin 选择资源，Theme 渲染表单。

## 先选数据契约

如果运营人员每次要填写的是标题、正文或图片，先用已有字段类型。如果要从多个区块引用同一个业务资源，例如让首页和联系页共用一份询盘表单，就将资源与区块实例分开。区块保存资源引用，表单问题由表单资源自己维护。

## 对照询盘表单的三个接入点

| 层级 | 要检查的入口 | 询盘表单如何接入 |
| --- | --- | --- |
| Service | `packages/service/features/survey/cms-type.ts` 和 `packages/service/app/cms.ts` | `defineCmsType` 组合值、资源和公开解析器，并由应用注册 |
| Admin | `apps/admin/src/features/survey/cms-type.ts` 和 `apps/admin/src/config/form.ts` | `defineAppFormRegistration` 提供选择控件、值映射和列表呈现 |
| Theme | `packages/theme/sections/contact1/` | 在 `setting.ts` 声明 `survey` 设置，从 `section.value("survey")` 取值，再用页面 Payload 解析并渲染 |

主题可通过 `@platform/theme/refs.ts` 的 `findSurvey(payload, value)` 查找已经解析的公开表单。现有询盘区块也会处理找不到表单、没有可显示问题的情况。新资源的公开解析器应只返回访客渲染需要的数据；内部状态、管理字段和提交记录留在业务侧。

`survey` 的注册声明使用 `manifest: false`。它可以用于已接入的主题设置。固定站点、模块与条目字段需遵循 manifest 的字段类型契约。建资讯栏目时，参见[内容建模](/docs/modeling/)。

## 按数据流验收

1. 在后台打开区块，确认资源选择器能找到预期的资源，保存后重新打开，检查引用仍在。
2. 在渲染组件验证正常、空值和不可公开解析的引用。后一种情况给页面保留可用布局。
3. 在两个布局不同的区块选择同一个已发布表单，核对两处展示的表单问题，再用测试环境分别走一次提交流程。
4. 修改资源的公开内容，检查预览和重新发布后的公开页面，确认两处都读取新版本。

从主题本地开发开始时，可以先按[区块开发实战](/docs/theme-development/)做 mock；验证真实资源解析时，再接测试环境的 Service 和后台。
