# 芽芽 · 一起说

默认面向 23 个月幼儿的中英双语启蒙 H5/PWA，填写出生日期后可按 23–36 个月的四个阶段推进课程。孩子可以看物、指物、听短句并自然发声；家长可以看到 AI 英文原文及中文释义、孩子识别原文和今日句卡。项目使用 React 19、TypeScript、Vite，并通过同源服务端接口连接阿里云百炼，前端不保存或直连百炼密钥。

> 未配置百炼时只能使用明确标注的内置演示，不代表真实 AI 已可用。

## 当前架构

### 1. 规划层：今日句卡

- 开始实时学习时，`src/lib/dailyPlan.ts` 先读取本机当日句卡；不存在才请求 `/api/plan`。
- 课程分为 23–25、25–27、27–30、30–36 个月四档，共八个生活主题单元；每天最多五个新句，并按既有曝光安排六天内复习及后续低频复现。未填出生日期时固定按 23 个月，超出 23–36 个月时不启动课程会话。
- 家长最多可填三个本周主题。`src/lib/bookPatterns.ts` 为 12 本内置低幼绘本提供固定句型映射；手写主题仅作为主题词，不虚构书名或句型，空主题回退当前单元。
- `shared/dialogue.mjs` 使用 `PLANNER_MODEL` 在课程和绘本候选池内生成场景、英文句、中文释义和核心词；浏览器与服务端都按稳定 ID、英文和对应中文校验，拒绝池外内容。
- 句卡和每句使用次数保存在当前浏览器 `localStorage`；新的一天会携带最近句卡内容用于复习规划。
- 每轮对话都以句卡为内容边界，避免模型脱离幼儿当前学习材料自由发挥。

### 2. 对话层：下一句决策

- `src/lib/sessionLoop.ts` 驱动 `model → wait → recast/next`：示范后等待 4 秒，第一次无回应重述，连续无回应再换句；孩子转写到达时立即进入 `model`。
- `/api/talk` 接收句卡、短历史、孩子转写和状态，`TALKER_MODEL` 在一次响应中返回 `{ en, zh, state }`。
- `zh` 只作为聊天显示元数据传递：AI 消息显示英文和下方小字中文，孩子消息保持识别原文；不会为翻译再次调用模型。
- 请求失败或结果不合规时回退到现有句卡，不虚构孩子说过话。默认单次学习 8 分钟，家长可选 4、8、12 分钟。
- `/api/talk` 默认每客户端每分钟最多 60 次。HTTP 429 同时返回 `retryAfter` 和标准 `Retry-After`；前端按响应值退避并原样重试一次上一句，未提供时使用 60 秒，重试不会主动结束当前会话。多实例部署仍需平台入口统一限流。

### 3. 语音层：实时听说与识物

- `/api/realtime/offer` 由服务端交换 WebRTC SDP，`REALTIME_MODEL` 提供实时语音链路；句卡对话中只把选定英文注入实时模型朗读。
- 麦克风事件用于孩子语音检测和转写；静音会暂停主动会话循环，完成播放后才恢复等待。
- `/api/identify` 使用 `VISION_MODEL` 异步识别点选取景图片，识物任务与实时对话分离，识别结果再进入朗读和本机物品卡。
- `/api/speak` 使用 `TTS_MODEL` 完成点读等独立语音合成。播放完成只累计 `exposureCount`，不据此判断孩子说对或掌握。

所有模型请求都经过服务端。本机只保存设置、句卡、物品卡、课程、会话汇总和有限性能指标，不主动保存儿童原始音视频或完整对话。

### 家长进度与本机备份

- 家长设置的只读进度视图显示月龄、当前单元、本周句卡曝光、主动发声次数、会话时长和事实型里程碑；曝光只代表接触与参与，不代表说对或掌握。
- 会话记录只保留开始时间、时长、AI 完成回合数和孩子主动发声次数，最多 180 条，不保存原始音频或完整对话。
- “导出备份 / 导入恢复”覆盖设置、物品学习记录、日计划、课程和会话汇总五类 JSON 数据。导入先完整校验再写入，损坏文件不会修改现有数据；备份不包含访问口令、原始媒体或完整对话。
- 浏览器存储不可用、清缓存或隐私模式会影响保存和恢复，不能把本机备份当成云同步。

## 本地运行

要求 Node.js `>=22.12.0` 和 npm。

```bash
npm install
cp .env.example .env
```

Windows 可使用 `copy .env.example .env`。编辑 `.env`，真实 AI 功能至少填写 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_WORKSPACE_ID`，然后运行：

```bash
npm run dev
```

打开 `http://localhost:5173`。开发服务同时提供 Vite 前端和 `/api` 接口；未配置百炼时仅开放演示模式。

```bash
npm run dev:https
```

该命令可在本机生成开发用自签名 HTTPS 证书。iPhone/iPad 正式使用摄像头和麦克风时，应配置受信任证书或使用 HTTPS 托管平台，不能用自签名证书代替真机验收。

## 环境变量

`.env` 仅供本机服务端读取，不得提交真实密钥，也不要把密钥写入 `src/`、前端 `VITE_*` 变量或聊天记录。Netlify/Cloudflare 应在平台的环境变量或 Secrets 中配置同名项。

| 变量 | 必需性 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DASHSCOPE_API_KEY` | 真实 AI 必需 | 无 | 百炼 API Key，仅服务端使用。 |
| `DASHSCOPE_WORKSPACE_ID` | 真实 AI 必需 | 无 | 百炼业务空间 ID，也用于构造百炼服务地址。 |
| `DASHSCOPE_REGION` | 可选 | `cn-beijing` | 百炼地域；只支持 `cn-beijing`、`ap-southeast-1`。 |
| `PLANNER_MODEL` | 可选 | `qwen4-max` | 覆盖规划层模型，对应 `shared/models.mjs` 的 `PLANNER_MODEL`。 |
| `TALKER_MODEL` | 可选 | `qwen3.8-omni-flash` | 覆盖对话决策模型，对应 `TALKER_MODEL`；默认取 `VISION_MODEL`。 |
| `APP_PASSPHRASE` | 可选 | 无 | 家庭接口访问口令，去除首尾空白后须为 12–256 个字符；配置后除 `/config`、`/admin` 外的接口要求 `X-App-Passphrase`。 |
| `ADMIN_PASSWORD` | 使用 `/admin` 时必需 | 无 | 调试后台密码，至少 12 位；不要复用百炼密钥。 |
| `PORT` | 可选 | `5173` | Express 监听端口，范围为 1–65535。 |
| `NODE_ENV` | 可选 | 无 | 设为 `production` 时让 Express 提供 `dist` 静态文件；`npm start` 已通过参数启用生产模式。 |
| `TRUST_PROXY` | 可选 | 无 | 仅 Express 位于一个可信反向代理之后时设为 `1`，用于正确识别客户端 IP；多副本仍需平台入口统一限流。 |
| `HTTPS_KEY_FILE` | 可选 | 无 | 受信任 HTTPS 私钥文件路径，必须与 `HTTPS_CERT_FILE` 成对设置。 |
| `HTTPS_CERT_FILE` | 可选 | 无 | 受信任 HTTPS 证书链文件路径，必须与 `HTTPS_KEY_FILE` 成对设置。 |

`APP_PASSPHRASE` 应是独立于百炼密钥和后台密码的长口令。`/config` 只返回是否启用，不回传口令；儿童端把家长输入的口令保存在当前浏览器并随接口请求发送，401 时要求重新输入。它只能减少陌生人随手调用，不是强认证：能访问该设备或页面的人仍可能读取口令，不能替代 HTTPS、平台访问控制和限流，也不会包含在学习备份中。

`PLAYWRIGHT` 测试还识别可选的 `CHROME_PATH`，用于指定本机 Chromium/Edge 可执行文件；它不是应用运行配置。

## 模型清单与用途

主链路的唯一默认值来源是 [`shared/models.mjs`](shared/models.mjs)。上线前仍需在百炼控制台确认账号、地域实际可用的模型 ID 和快照版本。

| 常量 | 当前模型名 | 用途 |
| --- | --- | --- |
| `PLANNER_MODEL` | `qwen4-max` | 生成今日场景、复习句卡、新句和核心词。 |
| `TALKER_MODEL` | `qwen3.8-omni-flash` | 根据句卡和会话状态下一句决策，同次返回英文、中文和状态。 |
| `VISION_MODEL` | `qwen3.8-omni-flash` | 图片识物，也用于家长后台的声音方案分析。 |
| `REALTIME_MODEL` | `qwen3.8-omni-flash-realtime` | WebRTC 实时语音、语音检测、转写和英文朗读；由 `${VISION_MODEL}-realtime` 派生。 |
| `TTS_MODEL` | `qwen3-tts-flash` | `/api/speak` 独立点读语音合成。 |

家长后台声音实验功能在 `functions/voice.mjs` 另列出 `qwen-audio-3.1-tts-plus`（高音质优先）和 `qwen-audio-3.1-tts-flash`（低延迟优先），支持声音设计、声音登记和合成；`qwen3-tts-flash` 仅保留现有点读链路，不支持该后台的设计或克隆。声音登记接口使用 `voice-enrollment` 标识，不是另一套对话模型。这些实验能力不等于已在所有账号和地域完成真实验收。

## 部署

三种方式共用前端源码和函数业务逻辑。`sites` 构建模式把 API 基础路径从 `/api` 切换为 `/functions/v1/app`。

### Node.js Server

```bash
npm run build
npm start
```

`server/index.mjs --production` 同源提供 `dist` 静态文件和 `/api`。在进程环境中配置上述变量，并通过受信任 HTTPS 证书或反向代理提供 TLS。只有在代理拓扑明确时才设置 `TRUST_PROXY=1`。

### Netlify

`netlify.toml` 已配置：

- 构建命令：`npm run build:netlify`
- 静态目录：`dist`
- Functions 目录：`netlify/functions`
- `/admin` SPA 回退、安全响应头及函数路由

在 Netlify 站点环境变量中配置百炼和后台变量，可通过 Git 集成或已登录、已关联站点的 CLI 发布：

```bash
npx netlify deploy --prod
```

实时、识物、规划、对话、点读、后台登录共 6 条独立限流规则；部署套餐必须支持至少 6 条规则。部署后检查 post-processing 日志，无效限流规则不会让部署自动失败。

### Cloudflare Workers

```bash
npm run build:cloudflare
npx wrangler deploy
```

`wrangler.jsonc` 使用 `functions/worker.mjs` 提供 `/functions/v1/app` 接口并托管 `dist`。通过 Workers Secrets/Variables 配置同名环境变量，密钥类值不要写入仓库。配置中的 6 个原生 `ratelimits` 绑定必须可用，否则对应接口会按失败关闭策略返回错误；其计数按地点近似生效，不是全球严格限额。

### 两个后端入口必须同步修改

**任何后端接口改动，必须同时检查并修改 `server/index.mjs` 和 `functions/handler.mjs`，保持行为一致。** 前者服务 Node.js Server，后者由 Netlify 与 Cloudflare 共用；不能只改一个入口后宣称所有部署目标都已支持。

- 路由、输入校验、响应结构、回退、错误语义和安全策略应一致。
- 可复用的模型常量、规划/对话和识物校验优先放入 `shared/`，两个入口共同引用。
- `server/validation.mjs` 与 `functions/validation.mjs` 当前都只是 `shared/validation.mjs` 的转发层，不应各自漂移。
- 修改后同时运行 Node 测试和生产构建；部署后分别验收实际入口，不能把单入口测试当成两种目标都已验证。

## 测试与构建

```bash
# Node 单元及接口测试
npm test

# TypeScript 严格检查 + Vite 生产构建
npm run build

# Playwright 模拟浏览器测试（需要本机 Chromium/Edge）
npm run test:ui

# 单独运行主动会话回归
npx playwright test tests/sessionLoop.spec.ts
```

`npm run build` 实际执行 `tsc --noEmit && vite build`。Playwright 使用模拟媒体、WebRTC 和接口响应，适合验证状态机及界面回归，不证明真实百炼、麦克风权限、音频播放或 iPhone/iPad 真机行为。

## 已知限制

- 当前课程覆盖 23–36 个月的四个阶段，缺省按 23 个月；不支持超出该范围的课程，旧年龄段设置字段仅为兼容保留。单元推进和里程碑只来自本机事实记录，不代表发展评估。
- 幼儿语音转写可能为空或不准确；4 秒等待、重述和换句只是交互节奏，不代表系统理解孩子是否听懂、愿意或掌握。
- `practiceCount`、`successCount` 只用于读取旧数据，不再据此评价孩子是否正确；`exposureCount` 仅表示完整播放接触量。
- TALKER 与句卡结果提供中英双字段；本地欢迎语、演示内容和识物口播有各自既有格式，不应把它们都视为经过 TALKER 的双语分行结果。
- 识物、实时音频和语音合成会把相应媒体或文字发送给阿里云百炼处理；本应用不主动保存原始媒体到自有数据库，但第三方处理与留存以其政策为准。
- 学习记录仅存在当前浏览器，清缓存、隐私模式或禁用存储会影响保留；没有账号同步、跨设备同步或云端学习档案。
- 本地性能指标只代表当前设备采样，不是云端多实例全局 P50/P95，也不能据此宣称真实性能改善。
- 真实模型可用性、网络延迟、声音实验能力、iOS Safari 媒体行为和托管限流仍需在对应账号、部署入口和真机上分别验收。
