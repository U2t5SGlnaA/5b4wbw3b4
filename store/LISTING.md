# Chrome 应用商店上架资料

按商店后台的标签页排列，代码块里的内容可以直接复制。

## 提交前要做的事

1. 用准备长期使用的 Google 账号注册[开发者账号](https://chrome.google.com/webstore/devconsole)：付一次性注册费、开启两步验证、验证联系邮箱。**邮箱注册后不能改，联系邮箱可能对用户可见**，建议用专门的邮箱。
2. 确认隐私政策网址能打开（见“隐私权规范”一节）。它指向 `main` 分支，代码合并后才有效。
3. 在后台点“新建项”，上传 `skychat.zip`。

## 一、商品详情（Store listing）

名称和简短说明来自安装包，后台不用填：

| 语言 | 名称 | 简短说明 |
|---|---|---|
| 中文 | SkyChat AI翻译 | 用你自己的 DeepL 或大模型 API key 翻译 WhatsApp 网页版聊天。非官方插件，与 WhatsApp、Meta 无关。 |
| 英文 | SkyChat AI Translator | Translate chats on WhatsApp Web with your own DeepL or AI model API key. Unofficial, not affiliated with WhatsApp or Meta. |

**详细说明 · 中文（简体）**

```text
在 WhatsApp 网页版里直接看懂外语消息，用自己的语言写，发出去是对方的语言。

看消息
• 译文显示在原文下面，原文保留
• 点一下翻译，或打开自动翻译
• 自动翻译只处理屏幕上看得到的消息，译文缓存在本机，减少重复收费

写消息
• 写好后按 Enter，内容换成对方的语言；检查后再按一次才会发送
• 随时可以恢复原文
• 插件不会替你发送消息

语言
• 在设置里添加常用语言，每个对话记住自己的语言
• 也可以自动跟随对方使用的语言
• 群聊默认关闭，需要时单独打开

需要自备 API key
• DeepL API
• OpenAI、DeepSeek、通义千问、OpenRouter 等兼容 OpenAI 接口的服务，或本机运行的模型
• Claude
翻译费用由你选择的服务收取。插件免费，没有账号，也没有广告。

隐私
• 要翻译的文字从浏览器直接发给你选择的服务，开发者没有服务器，收不到你的聊天内容
• 在你同意数据说明之前，不会发送任何内容
• API key、设置和译文只保存在你的浏览器里

这是非官方插件，与 WhatsApp、Meta 没有关联，也未获得其认可。WhatsApp 是其权利人的商标。
```

**详细说明 · English**

```text
Read foreign-language messages on WhatsApp Web in your own language, and reply in theirs.

Reading
• The translation appears under the original, which stays in place
• Translate a message with one click, or turn on automatic translation
• Automatic translation only covers messages on your screen, and translations are cached to avoid paying for the same message again

Writing
• Press Enter to turn your text into your contact's language. Check it, then press Enter again to send
• Restore your original text at any time
• The extension never sends a message for you

Languages
• Add the languages you use in the settings. Each chat remembers its own
• Or follow the language your contact writes in
• Groups are off until you turn them on

You need your own API key
• DeepL API
• OpenAI, DeepSeek, Qwen, OpenRouter and other services with an OpenAI-compatible API, or a model running on your computer
• Claude
The service you choose charges you for translations. The extension is free, with no account and no ads.

Privacy
• Text to translate goes straight from your browser to the service you choose. The developer has no server and never receives your chats
• Nothing is sent before you agree to the data notice
• Your API key, settings and translations stay in your browser

This is an unofficial extension. It is not affiliated with or endorsed by WhatsApp or Meta. WhatsApp is a trademark of its owner.
```

| 字段 | 填写 |
|---|---|
| 类别（Category） | 工具（Tools）；如果有“通讯 / Communication”，选它 |
| 语言 | 主语言选英语，再添加中文（简体） |
| 商店图标 | `extension/icons/icon128.png` |
| 屏幕截图 | 中文上传 `store/images/zh/1–5.png`，英文上传 `store/images/en/1–5.png` |
| 小型宣传图块 | `store/images/promo-small-440x280.png` |
| 顶部宣传图块（可选） | `store/images/promo-marquee-1400x560.png` |
| 支持网址 | `https://github.com/U2t5SGlnaA/5b4wbw3b4/issues` |
| 首页网址（可选） | `https://github.com/U2t5SGlnaA/5b4wbw3b4` |
| 成人内容 | 否 |

截图里的聊天界面是演示页面，人物和消息都是虚构的，工具条和译文是插件真实运行的样子。

## 二、隐私权规范（Privacy practices）

审核员看这一页，用英文填写。

**单一用途（Single purpose）**

```text
Translates chat messages on WhatsApp Web: messages shown in the open chat, and the user's own draft before the user sends it.
```

**权限理由：storage**

```text
Stores the user's settings, their own API key for the translation service, the languages they added, and the language chosen for each chat. This data is kept only in the browser's local storage. The API key is sent only to the service it belongs to.
```

**权限理由：主机权限（Host permission）**

```text
https://web.whatsapp.com/* (required): the extension works only on this site. It reads the text of messages in the open chat to translate them, shows the translation below each message, adds a small toolbar above the message box, and replaces the user's draft with its translation when the user asks for it.

https://*/*, http://localhost/* and http://127.0.0.1/* (optional): not granted at installation. Users bring their own translation service, and many run on addresses we cannot know in advance (OpenAI-compatible services, company gateways, or a model on the user's own computer). When the user saves the settings, the extension requests access to the single host of the service they entered, and Chrome asks them to confirm. The extension runs no scripts on these hosts. It only sends translation requests to them.
```

**远程代码（Remote code）**：选“否，我没有使用远程代码”。如需说明：

```text
All code is included in the package. Responses from the translation service are treated as plain text and are never executed.
```

**数据使用（Data usage）**，勾选：

| 类别 | 原因 |
|---|---|
| Personal communications（个人通讯） | 要翻译的消息和草稿会发给用户选择的服务 |
| Authentication information（身份验证信息） | 用户的 API key 会发给它所属的服务 |
| Website content（网站内容） | 从网页读取消息文字 |

其余类别不勾。下面几条承诺都符合实际情况，可以全部勾选：不出售或转让数据（获准用途除外）、不用于与单一用途无关的目的、不用于判断信用或放贷。

**隐私政策网址**

```text
https://github.com/U2t5SGlnaA/5b4wbw3b4/blob/main/PRIVACY.md
```

## 三、测试说明（Test instructions）

不是必填，但审核员没有 key 就看不到翻译效果，建议填写。**另外申请一个额度很低的临时 key 填进去，审核通过后立刻作废。**不要用你平时的 key。

```text
A WhatsApp account is needed to open https://web.whatsapp.com. The extension itself has no account.

1. After installation the settings page opens. Under "Translation service", choose the provider: [PROVIDER]
2. API key (temporary, for this review only): [TEMPORARY KEY]
   Model: [MODEL NAME]
3. Tick the consent box, click "Save and test", and allow access to the service when Chrome asks.
4. Open or refresh https://web.whatsapp.com and open a one-to-one chat with a message in another language.
5. Click "Translate" under the message, or turn on "Translate chat" in the toolbar above the message box.
6. Choose a language next to "Send in", type a text and click "Translate draft". The draft is replaced. Nothing is sent until you press Enter.

In groups, first turn on "Translate this chat".
```

## 四、分发（Distribution）

| 字段 | 建议 |
|---|---|
| 价格 | 免费 |
| 公开范围 | 先选“不公开（Unlisted）”，用链接试装没问题后再改为“公开” |
| 地区 | 所有地区，或只选你要服务的地区 |
| 交易商身份（Trader，欧盟要求） | 由你按实际情况选择。以经营为目的发布通常算交易商，需要公开联系方式 |

## 可能影响审核的地方

- **审核时间**：官方说多数几天内完成，最长可能几周。新开发者、新插件和较宽的主机权限都会让审核更仔细。
- **可选主机权限 `https://*/*`**：为“自定义接口地址”保留，理由已写在上面。如果因此被拒，可以去掉自定义地址，只列出内置的几家服务。
- **商标**：名称和图标都没有使用 WhatsApp 的名字或标志，说明里只在描述用途时提到。
- **名称**：在商店里没有搜到同名插件，但没有做商标检索。英国 Sky 公司对带 “Sky” 的名字维权很积极，如果要面向欧洲推广，建议先查商标。

## 以后发新版

1. 调高 `extension/manifest.json` 里的 `version`
2. 运行 `npm test`、`npm run test:e2e`、`npm run zip`
3. 在后台上传新的 `dist/skychat.zip` 并提交审核
4. 界面有变化时重新生成截图：`UI_LANG=zh-CN npm run images`、`UI_LANG=en npm run images`
