# DeepSeek Chat Demo — 改版前端 + Android 安装包

基于 DeepSeek 官方开源的 [chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）改造：
修了手机端回车分段、复制失效，给流式渲染和长会话做了减负，并打包成可直接安装的 APK。

- 上游版本：`chat-demo` v0.1.4（commit `cdf9617`）
- 本仓产物：`dist/`（静态站点，可直接打开 `dist/index.html`）+ `deepseek-chat-demo.apk`
- APK：`versionCode 19` / `versionName 2.5`，包名 `io.github.huotian.dschat`
- Windows 版：`desktop/`（Electron 壳 + 本地聚合搜索 + 对话记录搜索 + 上下文压缩/长期记忆 + 多模型），发布在 [Releases](https://github.com/huotian420-cyber/chat-demo-android/releases)（`win-v1.10`，解压运行 `DeepSeekChat.exe`）
- 首次使用：打开后在「设置」里填 DeepSeek API Key。数据（会话、附件、设置）只存在本机。

## 升级不会丢聊天记录

聊天记录存在 WebView 本地的 IndexedDB（库名 `chat-demo`，当前 schema 版本 11），
键是 **origin + IndexedDB 库名**：

- `applicationId` 一直是 `io.github.huotian.dschat`，`androidScheme` 一直是 `https`
  → origin 恒为 `https://localhost`，升级安装不会换 origin
- 签名证书固定为同一把（SHA-256 `fc0832e3…eefaee`），所以是**覆盖升级**而不是并行装两个
- IndexedDB 的 `upgrade` 回调只增补缺失的 object store / 索引，不动已有记录
- 想多一层保险：设置 → 数据管理 → 导出历史（ZIP），升级后导入即可

> 唯一会丢数据的情况是卸载重装（Android 会清掉应用数据），或者换了签名密钥。

## 改了什么

### 1. 手机端回车＝换行，不再是发送

原版 `<textarea>` 的 `Enter` 直接调用发送，手机上又没有 Shift 键，想在一条消息里换行根本做不到。

| 场景 | 回车 |
| --- | --- |
| 手机 / 平板（< 768px） | 插入换行，光标跟到下一行；发送只走右侧按钮 |
| 桌面 | Enter 发送，Shift+Enter 换行 |
| 输入法组字中 | 交给输入法，不拦截 |

换行是显式插入到光标位置的（`insertNewline` in `src/components/chatInput/ChatInput.tsx`），
不是靠 `preventDefault` 后赌浏览器补的那一下，所以光标位置、撤销栈都正常。

### 2. 复制

APK 里 `navigator.clipboard` 在 WebView 中经常被安全策略挡住，失败后 `execCommand` 也不再算用户手势 —— 表现就是「点了复制没反应」。

现在三级降级（`src/utils/clipboard.ts`）：

1. 原生壳里走 `@capacitor/clipboard` 原生剪贴板（`src/services/nativeBridge.ts` 挂桥）
2. 浏览器里走 `navigator.clipboard.writeText`
3. 最后退到 textarea + `execCommand('copy')`，并保存/恢复用户原有选中范围

### 3. 导出历史

和复制同因：WebView 里 `<a download>` 对 `blob:` URL 基本不生效，且没有下载管理器接管 —— 点了没反应。

现在（`src/utils/saveFile.ts` + 自写原生插件 `ExportFilePlugin`）：

- **APK 里**：走系统 SAF「保存到…」对话框，用户自己选目录。**不需要任何存储权限** ——
  这也正是它能在 Android 10+ 分区存储、11+ 收紧 `/sdcard` 写权限之后仍然可用的原因。
  写入分段（768KB）走原生 `OutputStream`，不经 base64 整块跨桥，避免低端机 OOM。
- **浏览器里**：仍是原来的 `<a download>`

APK 的权限清单只有 `INTERNET`（见 `aapt dump permissions`），没有任何存储权限。

### 4. 流畅度

| 改动 | 位置 | 原因 |
| --- | --- | --- |
| 流式增量最多 100ms 提交一次 | `store.ts` `scheduleFlush` | 原来每个 SSE 事件都触发一次整篇 Markdown 重解析 |
| 流式 Markdown 节流上限 2000ms → 700ms | `useThrottleMarkdownRender.ts` | 原值在慢机上等于「半分钟才动一下」 |
| 内容明显变短时立即渲染 | 同上 | 切分支 / 重新生成不必再等节流窗口 |
| 代码块流式期间不再跑 Prism 高亮 | `CodeBlock.tsx` | 大代码块每帧重新高亮是流式卡顿的主要来源 |
| 长会话窗口化：默认只渲染最近 30 条，上滚自动展开 | `MessageList.tsx` | 几百条消息全量渲染是首屏和滚动卡顿的根因 |
| 手机端关掉 shimmer 文字渐变、输入框投影 | `global.css` | 低端机每帧重绘整块区域 |
| `prefers-reduced-motion` 下关闭动画/过渡 | 同上 | 省电模式下的合成压力 |

### 5. 上下文压缩 + 长期记忆（v1.5）

官方 Messages API 的窗口是 **1,000,000 token**，但长对话必然撞线，所以加了本地压缩：

- **用量条**：会话顶部显示「上下文 约 12.4k / 1.00M」，≥60% 变黄、≥85% 变红；点开可看明细
- **自动压缩**：达到窗口 **60%** 时，把较早轮次交给模型压成结构化摘要（保留用户目标、已确认事实、未完成任务、关键名称/路径/数字），
  保留最近 **45%** 原文，摘要写进 `session.compaction`。之后请求只发「摘要 + 最近轮次」，
  摘要放在 system prompt 里（Messages API 只接受一条顶层 system，不能塞进 messages）
- **手动压缩**：「立即压缩」按钮，保留最近 25% 原文；「展开完整历史」清除压缩状态
- **长期记忆**：每次压缩后，再从摘要里提取稳定的跨对话信息（偏好、长期目标、已确认决策），
  存成记忆条目（最多 200 条），拼进每次请求的 system prompt。**压缩掉原文也不会丢关键上下文**
- **设置**：新增「上下文与记忆」分组——窗口大小（中转站可调小）、自动压缩开关、记忆列表（可单条删除/清空）

token 估算偏保守（CJK 按 1 字 1 token、英文 4 字符 1 token），宁可早压缩也不撞上限。

### 6. 安卓也能用本地聚合搜索（v1.8）

同一份搜索插件内核（`src/websearch/lib`，来自修复后的 `@240xu/dsh-websearch`）现在也打进 APK：

- **内核一样**：Exa / Parallel / DuckDuckGo / SearXNG 免 Key 可用，Brave / Tavily / Serper / Mojeek / Perplexity / DeepSeek 搜索 API 填 Key 即用
- **传输层不同**：WebView 里走 `fetch`，被 CORS 拦下时自动改走 CapacitorHttp 原生请求（原生请求不受 CORS 限制）
- **设置**：「API 与搜索」里可开关后端、填 Key / Base URL；搜索方式可切「本地聚合 / 官方联网搜索」
- **智能搜索不再每条都搜**（v2.2）：只有明确要求搜索/联网，或问题依赖时效信息（天气、新闻、价格、比分…）才搜；角色扮演/续写/闲聊不搜。本地聚合搜索用提炼后的短查询（天气带日期，最近的城市）
- **长期记忆存成 Markdown**（v2.2）：桌面端 `userData/memories.md`，启动自动读、外部改动自动刷新（fs.watch）、界面改动自动写回；安卓在设置里挑一个 .md 文件（SAF 持久授权），之后自动读写
- **模型列表按厂商筛选**（v2.3）：中转站的模型列表现在会合并 `/models`、`/anthropic/v1/models`、`/v1/models` 多个候选（跳过回退成网页 HTML 的路径），DeepSeek 模型排最前；设置里多了「全部 / DeepSeek / Claude / GPT / Gemini / 其它」筛选标签
- **记忆文件创建**（v2.3）：安卓设置「上下文与记忆 → 长期记忆」里可直接「新建记忆文件（.md）」（SAF 新建，写进当前记忆后绑定）；桌面端仍是自动创建的 userData/memories.md
- **自动压缩写进 md**（v2.3）：自动/手动压缩生成的会话摘要会写进 memories.md 的「## 对话摘要」区（按会话分### 标题），设置页可展开查看；清压缩状态/删会话会同步删掉该摘要，摘要只作业档、不注入 system prompt
- **中转站搜索修复**（v2.4，用真实测试 Key 验证）：实测 InitAPI 会把 `deepseek_web_search` 当作**客户端工具**返回 `tool_use`（input 为空），它并不在服务端执行——之前把 DeepSeek 家族模型送到中转走「官方搜索」会卡在思考里不出结果。现在只有官方地址才发官方搜索工具；中转地址（哪怕模型名是 deepseek-*）一律自动改用本地聚合搜索，实测能拿到 8 个网页并给出带日期的北京天气
- **搜索读正文**（v2.5）：本地聚合搜索原来只把每条结果的 320 字摘要（snippet）交给模型，回答容易「只看了部分报道」。现在搜完会并行抓取前 4 条结果页的正文（单页上限 6000 字，HTML 去脚本/导航/样式后提取文本），以【网页正文】附在搜索结果里一起给模型；桌面端由主进程抓（不受 CORS 限制），安卓/浏览器走 fetch + CapacitorHttp 兜底。Tavily 只是返回摘要的搜索 API，不提供正文；正文由客户端自己抓，所以 key 有没有都能读
- **识图**（v2.5）：输入框功能行新增「识图」开关（默认关）。开启后带图片提问会把图片以 `image_url`（data URL）发给识图模型（默认 `deepseek-flash`，设置里可改），拿到的文字描述挂到该条用户消息的 `visionText` 上，再交给当前聊天模型回答——不依赖 Files API，中转站也能用；图片不再上传（附件 serverId 用本地占位）。官方文档：deepseek-flash 支持图像理解，OpenAI 兼容 `/chat/completions` 的 `image_url` 是官方推荐的传图方式之一
- **安卓默认走「官方联网搜索」**（v2.1 起）：声明 `deepseek_web_search` 交给 DeepSeek 原生搜索执行；安卓的中转 DeepSeek 模型也会带这个工具，中转不支持时会自动改用本地聚合搜索，不再静默变哑。桌面端默认仍是本地聚合

### 7. 多模型切换（v1.9，两端都有）

中转站一个 API Key 往往能调用很多模型（Claude、GPT、Gemini、各种国产模型），所以模型不再写死：

- **输入框下方模型选择器**：直接切换当前聊天模型
- **设置 → API 与搜索 → 当前模型**：从 `GET /models` 拉取这个 Key 可用的全部模型（不产生费用），直接选；接口没列出时可手动输入模型名
- **协议分流**：只有「官方 DeepSeek 模型 + 官方地址」才发 DeepSeek 扩展字段（`safety_check` / `deepseek_web_search` / `title` / `latest_reminder` / `thinking`）；中转站里的其它模型按标准 Anthropic 协议发送（只带 `model` / `system` / `messages` / `max_tokens`）
- **摘要与长期记忆也跟着当前模型走**：模型列表改变后，压缩摘要、记忆提取都用当前会话所用的模型
- **手机端布局**：模型选择器在窄屏单独占一行，不挤占语音、文件、发送按钮（v1.9.1 修）

### 8. 打包
- Capacitor 7 壳，前端静态资源进 APK，离线也能开界面（对话仍需联网）
- `appId`：`io.github.huotian.dschat`，`minSdk 23` / `targetSdk 35`
- Android 工程在 `android/`，已锁定 `buildToolsVersion 35.0.0`

## 自己构建

前端：

```sh
pnpm install
pnpm build          # macOS / Linux
# Windows 等价：node node_modules/@rspack/cli/bin/rspack.js build -c rspack.config.ts
```

> 注：Windows 上 `pnpm build` 里的 `rm -rf dist` 跑不起来，直接调 rspack 即可。
> 另外本仓 `pnpm-workspace.yaml` 固定了 `nodeLinker: hoisted`，否则 `@rspack/binding` 在 Windows 下解析不到。

APK：

```sh
npx cap sync android
cd android
./gradlew assembleRelease
```

签名通过环境变量提供（不把密钥写进仓库）：

```sh
DSCHAT_KEYSTORE=/path/release.jks \
DSCHAT_KEYSTORE_PASSWORD=*** \
DSCHAT_KEY_ALIAS=dschat \
DSCHAT_KEY_PASSWORD=*** \
./gradlew assembleRelease
```

产物：`android/app/build/outputs/apk/release/app-release.apk`

## Windows 版（desktop/）
Electron 壳，复用同一套前端源码，多了两块：

- **本地聚合搜索**：把修复后的 `@240xu/dsh-websearch`（2.45.10 + trust.js 的 503 判定补丁）搬进主进程，
  16 个后端（Exa/Parallel/DuckDuckGo/SearXNG 免 Key，Brave/Tavily/Serper/Mojeek/Perplexity/DeepSeek 等可配 Key）。
  前端「智能搜索」在桌面端默认走它，结果注入 system prompt 并合成搜索步骤块，复用现有来源/引用渲染。
  可在 设置 → API 与搜索 切回官方联网搜索，或改后端 Key / Base URL。
- **对话记录搜索**：侧边栏「搜索对话记录」，标题 + 消息正文全文匹配（空格分隔多关键词，全部命中），
  点结果跳到对应会话并定位高亮消息。
- **上下文压缩 + 长期记忆**：和安卓同一套（`src/services/chat/context.ts`、`src/services/memory.ts`），
  会话顶部用量条、超 60% 自动压缩、手动/本地压缩、设置里的「上下文与记忆」分组都在。
- **多模型切换**：与安卓同一套，模型列表来自中转站 `/models`，可在输入框下方或设置里切换；
  官方模型走扩展协议，其它模型走标准 Anthropic 协议。
- **自定义 API 地址**：与安卓同一套（设置 → API 与搜索），支持中转站或 Anthropic 兼容服务。
- **设置跨启动持久化（v1.2）**：设置写到 `%APPDATA%\deepseek-chat-desktop\settings.json`，
  API Key 用系统安全存储加密；老版本存在 localStorage 的设置启动时自动迁移。
  API Key 校验失败（中转站没有 `/models` 等）也会先保存并提示，不再丢。
- **外观（v1.2 / v2.0）**：自定义 logo（侧边栏 / 欢迎页 / 窗口图标 / 应用图标 / favicon）+ 深蓝玻璃拟态界面，
  背景用 `src/assets/background.jpg`；桌面端与安卓统一深蓝配色（原先的蓝紫已全部换掉），网页版保持原样式。

构建：`pwsh desktop/build-desktop.ps1 -Zip`（需要 `toolchain/electron33` 与 `@electron/asar`）。
发布：GitHub Releases `win-v1.10` → `DeepSeekChat-win-x64.zip`（112MB），解压运行 `DeepSeekChat.exe`。
源码目录：`desktop/app/`（main/preload/search-service/websearch/renderer），`desktop/release/` 不进 git。

## 目录

```text
src/                前端源码（上游结构，改动见上表）
android/            Capacitor Android 工程
  app/src/main/java/io/github/huotian/dschat/
    ExportFilePlugin.java   SAF 保存文件的原生插件（不申请存储权限）
desktop/            Electron Windows 壳 + 本地搜索插件 + 打包脚本
dist/               构建后的静态产物
deepseek-chat-demo.apk  已签名安装包
```

## 许可

上游 MIT，见 `LICENSE`。APK 内也保留了该文件。






