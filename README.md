# SkyChat AI翻译

翻译 WhatsApp 网页版聊天的 Chrome 扩展（Manifest V3）。用户填写自己的 API key，请求直接发给所选的翻译服务，没有后端。

非官方插件，与 WhatsApp、Meta 没有关联。

## 功能

- 聊天里的外语消息：点击翻译，或打开自动翻译（只翻译屏幕上看得到的消息）
- 自动翻译发出的内容：第一次按 Enter 换成译文，检查后再按一次发送
- 手动翻译草稿：写好草稿，点“翻译草稿”或按 Alt+T，检查后自己发送；可恢复原文
- 在设置里添加常用语言，聊天中只列出这些；每个聊天记住自己的发送语言；群聊默认关闭，可单独打开
- 翻译服务：OpenAI 兼容接口（OpenAI、DeepSeek、通义千问、OpenRouter、自定义）、Claude、DeepL
- 译文缓存在本机，最多 5000 条，保留 30 天
- 界面：中文、英文（英文界面下名称显示为 SkyChat AI Translator）

已知限制：草稿里的 @提及翻译后会变成普通文字；语音和图片不翻译；同名的两个聊天共用一份设置。

## 安装

1. 打开 `chrome://extensions`，开启“开发者模式”
2. 点“加载已解压的扩展程序”，选择 `extension` 文件夹
3. 在自动打开的设置页填写 key，同意数据说明，点“保存并测试”
4. 刷新 WhatsApp 网页版

## 代码结构

| 路径 | 作用 |
|---|---|
| `extension/content/whatsapp-dom.js` | 所有依赖 WhatsApp 页面结构的代码。WhatsApp 改版后插件失效，先改这里 |
| `extension/content/content.js` | 消息下方的译文、输入框上方的工具条 |
| `extension/background/service-worker.js` | 读取设置、检查同意和权限、发起翻译 |
| `extension/lib/engines.js` | 各翻译服务的请求、提示词和错误处理 |
| `extension/options/` | 设置页 |
| `extension/_locales/` | 界面文字 |

API key 只有后台和设置页能读取，注入 WhatsApp 页面的脚本读不到。

## 测试和打包

```bash
npm install
npm test          # 翻译服务、设置、语言文件
npm run test:e2e  # 在 Chromium 中运行插件，需要另外安装 Playwright
npm run zip       # 生成 dist/skychat.zip，用于上传商店
```

浏览器测试使用模拟的 WhatsApp 页面（`tests/fixture.html`），输入框是真实的 Lexical 编辑器。它不能发现 WhatsApp 的改版，发布前需要在真实页面上检查。

上架文案、权限说明和图片见 [store/LISTING.md](store/LISTING.md)。
