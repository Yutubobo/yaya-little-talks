# 芽芽 · 一起说

默认面向 23 个月幼儿的中英双语启蒙 H5/PWA，填写出生日期后可按 23–36 个月的四个阶段推进课程。孩子可以看物、指物、听短句并自然发声；家长可以看到 AI 英文原文及中文释义、孩子识别原文和今日句卡。项目使用 React 19、TypeScript、Vite，并通过同源服务端接口连接阿里云百炼，前端不保存或直连百炼密钥。

> 未配置百炼时只能使用明确标注的内置演示，不代表真实 AI 已可用。

> `rag/` 目录与 `functions/guideBridge.mjs` 默认不启用，仅离线工具：线上默认是纯 JS 关键词检索，只有配置了 `RAG_SERVICE_URL` / `RAG_PYTHON` 或本机存在 `.venv` 时才会加载它们。

## 当前架构

### 1. 规划层：今日句卡

- 开始实时学习时，`src/lib/dailyPlan.ts` 先读取本机当日句卡；不存在才请求 `/api/plan`。
- 课程分为 23–25、25–27、27–30、30–36 个月四档，共八个生活主题单元；每天最多五个新句，其余由 `ts-fsrs`（MIT）间隔重复排程的到期复习句和低频池补齐，总数不超过 20 句，连续两句不重复。单元完成条件是全部核心句进入 FSRS 复习态且复习次数不少于 3 次。未填出生日期时固定按 23 个月，超出 23–36 个月时不启动课程会话。
- 排程参数固定为 `enable_fuzz: true`、`enable_short_term: false`，不做个体化参数优化。实时对话里每完整播放一句句卡固定记为 Good；家长可在设置里开启"参与信号"——播放结束 4 秒内孩子有发声时记为 Easy，只把这次播放的复习间隔排得更长，表示孩子有出声，不代表说得对或掌握。该项默认关闭，关闭时所有完整播放的节奏完全一致；静音、无回应和家长手动重播都不改变评级。旧记录按累计曝光次数迁移（≥6 视为已学、1–5 视为学习中、0 视为新卡），迁移可重复执行且结果不变。
- 家长最多可填三个本周主题。`src/lib/bookPatterns.ts` 为 12 本内置低幼绘本提供固定句型映射；手写主题仅作为主题词，不虚构书名或句型，空主题回退当前单元。
- `shared/dialogue.mjs` 使用 `PLANNER_MODEL` 在课程和绘本候选池内生成场景、英文句、中文释义和核心词；浏览器与服务端都按稳定 ID、英文和对应中文校验，拒绝池外内容。
- 句卡和每句使用次数保存在当前浏览器 `localStorage`；新的一天会携带最近句卡内容用于复习规划。
- 每轮对话都以句卡为内容边界，避免模型脱离幼儿当前学习材料自由发挥。

### 2. 对话层：下一句决策

- `src/lib/sessionLoop.ts` 驱动 `model → wait → recast/next`：示范后等待 4 秒，第一次无回应重述，连续无回应再换句；孩子转写到达时立即进入 `model`。
- `/api/talk` 接收句卡、短历史、孩子转写和状态，`TALKER_MODEL` 在一次响应中返回 `{ move, en, zh, state }`：`move` 是决策主字段（`ack` / `model` / `recast` / `expand` / `action` / `next` / `wait` / `end`），`state` 由 `move` 推回、只留给老前端；`wait` 和 `end` 不带朗读文本。
- `zh` 只作为聊天显示元数据传递：AI 消息显示英文和下方小字中文，孩子消息保持识别原文；不会为翻译再次调用模型。
- 模型没被成功调用时不再吞成 200：上游 429 或超时返回 `503` 和 `retryAfter`（同时带 `Retry-After` 响应头），其它上游错误（5xx、网络失败、响应体无法解析）返回 `502`；这两种情况都不返回句子。
- 模型被调用了但这一句不能用（JSON 不合规、缺 `move`、英文为空、只听模式出现视觉句、两次都越出白名单）时仍返回 `200`，响应体带 `fallback: true`、响应头带 `X-Talk-Fallback: 1`，句子来自句卡兜底。
- 前端拿到 `502` / `503` 或带 `fallback` 的响应时改用本地模板，不打断孩子；家长在「今日句卡」栏看到一条"模型刚刚没有给出决定"的轻提示，孩子界面不显示。
- 儿童端实时通道只做语音识别和朗读：人设开场白只作为本地欢迎语显示，人设引导语暂不参与对话，只用于调试后台的实时探针和本地回归。
- 默认单次学习 8 分钟，家长可选 4、8、12 分钟。
- `/api/talk` 默认每客户端每分钟最多 60 次。HTTP 429 同时返回 `retryAfter` 和标准 `Retry-After`；前端按响应值退避并原样重试一次上一句，未提供时使用 60 秒，重试不会主动结束当前会话。多实例部署仍需平台入口统一限流。

### 3. 语音层：实时听说与识物

- `/api/realtime/offer` 由服务端交换 WebRTC SDP，`REALTIME_MODEL` 提供实时语音链路；句卡对话中只把选定英文注入实时模型朗读。
- 麦克风事件用于孩子语音检测和转写；静音会暂停主动会话循环，完成播放后才恢复等待。
- `/api/identify` 使用 `VISION_MODEL` 异步识别点选取景图片，识物任务与实时对话分离，识别结果再进入朗读和本机物品卡。
- `/api/speak` 使用 `TTS_MODEL` 完成点读等独立语音合成。播放完成只给对应物品卡累计 `exposureCount`，不进入 FSRS 复习排程，也不据此判断孩子说对或掌握。

所有模型请求都经过服务端。本机只保存设置、句卡、物品卡、课程、会话汇总和有限性能指标，不主动保存儿童原始音视频或完整对话。

### 4. 引导句检索：运行时纯 JS，可选向量兜底

- 运行时检索默认是纯 JS：`shared/guideLibrary.mjs` 提供 36 个课程物品、180 条引导句和打分，`shared/guides.mjs` 负责输入校验、月龄上限、脚手架状态和结果规范化。默认没有 Python 子进程，只有配置了 `RAG_SERVICE_URL` / `RAG_PYTHON` 或本机存在 `.venv` 时才切到向量检索（见「检索模式」）；检索层本身没有新增 npm 依赖，排程用的 `ts-fsrs`（MIT）见「第三方依赖」。
- 打分规则：别名精确命中 1.0、tags 0.8、仅类别 0.5，低于 0.5 不返回。月龄按课程阶段截断 level（23–25 月只给 level 1，25–30 月给 level 2，30 月以上才放开 level 3）；连续无回应 ≥2 次时只用最短的命名类短语。
- 识物和对话的候选都由服务端检索：`/api/identify` 直接返回 `guide`（top-1），`/api/talk` 由服务端把最多 3 条候选写进 TALKER 提示词。前端不再自己拼句子，服务端也不接受前端传来的候选文本。
- `/api/guides` 现在只用于调试和后台查看，前端识物流程不再调用它。
- 关键词未命中且仓库里存在 `shared/guideVectors.json` 时，`shared/guideSearch.mjs` 会对物体标签调用百炼向量接口现算查询向量，再对全部条目做暴力余弦，取 top-3、阈值 0.45。800 毫秒超时或接口报错一律退回关键词结果（类别兜底），不阻塞识物口播；没有向量文件时完全不调用向量接口，行为与纯关键词一致。
- **向量兜底当前未启用**：仓库里没有 `shared/guideVectors.json`，`netlify.toml` 的 `[functions]` 也没有配 `included_files`，线上和本地都只走关键词匹配。要启用必须先用 `rag/build_vectors.py` 离线生成向量文件，再在 `netlify.toml` 的 `[functions]` 里加 `included_files = ["shared/guideVectors.json"]`（Netlify 用 esbuild 打包，不加就读不到运行时文件）。
- 向量文件由离线脚本 `rag/build_vectors.py` 生成（用 node 导出 `shared/guideLibrary.mjs` 词表，调用 `text-embedding-v4`），只在本地跑一次后提交；超过 300KB 时脚本改用 128 维重新生成，仍超则提示拆分。`rag/` 下的 Chroma 检索仍是离线工具；`functions/guideBridge.mjs` 只在 python 模式下由 `shared/guideProvider.mjs` 动态加载，运行时入口不静态引用。

### 检索模式

`shared/guideProvider.mjs` 是引导句检索的能力接口：`/api/guides`、识物和对话候选都经它取结果，响应结构固定为 `{ entries, scores, scaffold? }`，前端不感知实现。模式在进程启动时按环境变量确定，优先级 remote > python > js，结果记录在启动日志和 `/api/config` 的 `guideMode` 字段里（家长设置中显示“当前检索模式”）。

| 模式 | 触发条件 | 实现 |
| --- | --- | --- |
| `remote` | 配置了 `RAG_SERVICE_URL` | POST 到 `${RAG_SERVICE_URL}/search`，带 `X-RAG-Token`（取自 `RAG_SERVICE_TOKEN`） |
| `python` | 没有 `RAG_SERVICE_URL`，但配置了 `RAG_PYTHON`，或仓库根目录存在 `.venv` | 动态加载 `functions/guideBridge.mjs`，用子进程跑 `rag/query_bridge.py --serve` |
| `js` | 以上都没有 | `shared/guideLibrary.mjs` 的纯 JS 关键词检索 |

- 每次检索有 800 毫秒预算：超时或报错（远程不可用、桥接进程起不来、返回格式不对）一律降级到 `js`，请求不会失败，降级次数由 `functions/performance.mjs` 计数。
- 没有配置任何 RAG 变量时不会加载任何 Python 相关模块：桥接模块是动态 `import`，esbuild 不会把它打进函数包。
- Netlify 上的默认行为：函数包里没有 `.venv`，也没有 `RAG_SERVICE_URL` / `RAG_PYTHON`，线上始终是 `js` 模式，与改动前完全一致。
- python / remote 的候选来自 Chroma 向量检索，只返回 level 与请求完全相同的条目；`js` 模式返回 level 不高于请求的全部候选。

在能运行 Python 的机器上启用向量检索（`rag/service.py`，FastAPI + uvicorn）：

```bash
# 1. 安装依赖（首次）
.venv/Scripts/python.exe -m pip install -r rag/requirements.txt

# 2. 构建索引并预热模型（首次会下载 BAAI/bge-m3）
.venv/Scripts/python.exe -m rag.retriever

# 3. 启动检索服务
RAG_SERVICE_TOKEN=长随机串 .venv/Scripts/python.exe -m uvicorn rag.service:app --host 127.0.0.1 --port 8000
```

服务启动时加载模型并预热索引；`GET /health`（同样要求 `X-RAG-Token`）返回 `{"status":"ok","ready":true}` 之后，再把 `RAG_SERVICE_URL=http://127.0.0.1:8000` 和同一个 `RAG_SERVICE_TOKEN` 配给 Node 入口。服务不注册 CORS 中间件、关闭了 OpenAPI 文档，只供服务端带共享密钥调用，不要把端口直接暴露到公网。桥接或服务还没预热完时，前几次检索会超时并降级到 `js`，预热完成后才稳定走向量检索。

可选调优变量：`RAG_CHROMA_PATH`、`RAG_COLLECTION_NAME`、`RAG_SEED_PATH`、`RAG_EMBEDDING_MODEL`、`RAG_SCORE_THRESHOLD`、`RAG_QUERY_TIMEOUT_MS`、`RAG_SERVICE_HOST`、`RAG_SERVICE_PORT`。

### 家长进度与本机备份

- 家长设置的只读进度视图显示月龄、当前单元、本周句卡曝光、主动发声次数、会话时长和事实型里程碑；曝光只代表接触与参与，不代表说对或掌握。每句累计曝光次数仍按完整播放次数统计，含义不变；复习安排以 FSRS 为准。
- 会话记录只保留开始时间、时长、AI 完成回合数和孩子主动发声次数，最多 180 条，不保存原始音频或完整对话。
- “导出备份 / 导入恢复”覆盖设置、物品学习记录、日计划、课程和会话汇总五类 JSON 数据。导入先完整校验再写入，损坏文件不会修改现有数据；备份不包含访问口令、原始媒体或完整对话。
- 浏览器存储不可用、清缓存或隐私模式会影响保存和恢复，不能把本机备份当成云同步。

## 功能使用说明

### 听音指物

- 入口：主界面「听词点图」按钮（`src/App.tsx` 的 `openPointGame`）。进入时停止当前朗读、取消识物并暂停实时会话循环，退出时恢复。
- 每轮 3 选 1：`src/lib/pointGame.ts` 的 `pickRound` 从 `POINT_GAME_POOL`（课程词表里 emoji 可用的词，与 `shared/guideLibrary.mjs` 的 `COURSE_OBJECTS` 对齐，当前 33 个）里挑目标；当前识别到的词优先（若它刚当过目标，则按不重复规则换词），最近 3 个目标不重复，干扰项先取同类别再取其他类别。
- 提示与判定：`roundPrompt` 先说 "Find the …!"；孩子点选后 `judgePick` 判命中或未命中，`pointPrompt` 决定说什么——命中说 "Yes! …"，未命中说 "This is a …. Find the …!"，连续点错 2 次（`REVEAL_AFTER_MISSES`）改为 "Here! …" 并揭示正确答案。命中或揭示 1.6 秒后自动进入下一轮。
- 记录：朗读播完会给本机物品库里对应的卡片加一次曝光（`src/lib/learning.ts` 的 `recordExposure`，没有对应卡片时不记录）；每次点按由 `recordPointAttempt` 只加 `pointAttempts`，不判断对错，也不改 `successCount`。界面向家长显示「本轮点按 N 次」。
- 朗读优先走实时链路，实时不可用时用点读；未配置百炼时显示「当前为离线朗读」。词表不足 3 个时提示没有可点选的图片。

### 复习排程

- 开关位置：家长设置「复习节奏与参与信号」，默认关闭。
- 每次完整播放一句句卡（实时对话里 `onAssistantDone` 拿到 `playback.sentenceId`）都会调用 `src/lib/curriculum.ts` 的 `recordSentenceExposure`，用 `ts-fsrs` 排下次复习时间；评级由 `exposureGrade` 决定：默认记 Good；开启参与信号且播放结束 4 秒内孩子有发声时记 Easy，只把这次播放的复习间隔排得更长。点读和听音指物只给物品卡累计曝光，绘本朗读不写学习记录，都不进入 FSRS 排程。
- 评级只表达「完整播放」和「有出声」，不判断孩子说得对不对；静音、无回应和家长手动重播都不改变评级。
- 今日句卡由 `selectDailySentences` 决定：当前单元新句每天最多 5 句 → 已到期的复习句 → 3 天以上没听的低频句，总数不超过 20 句，连续两句不重复。
- 单元完成条件（`isUnitComplete`）：目标句全部进入 FSRS 复习态且复习次数不少于 3 次；随后 `advanceUnitIfComplete` 带 30%（向上取整、至少 1 句）已听过的句子进入复习池。
- 旧记录没有记忆强度字段时，`migrateCurriculumState` 按累计曝光次数估算（0 次为新卡、1–5 次为学习中、≥6 次为已学），迁移可重复执行且结果不变。

### 绘本模式

- 入口：家长设置「本周在读 / 在看 → 读一页绘本」，选书、选页后点「读这一页」（`openBook`）。绘本模式只显示静态图片，不打开摄像头，也不进入识物流程；进入时同样暂停实时会话循环。
- 月龄分层：`maxBookLevelForAge` 决定可读层级（23–25 月只给 level 1，25–30 月给 level 2，30 月以上放开 level 3），`bookPagesForLevel` 只保留不高于该层级的页；没有适合当前月龄页的书不会出现在选择器里。
- 内容校验：构建时 `scripts/build-books.mjs` 调用 `src/lib/books.ts` 的 `validateBookManifest` 写出 `src/lib/books.generated.json`，剔除署名不完整、来源不是 bookdash.org、许可不是 CC BY 4.0、句长超出层级规则（level 1 为 1–3 个词，level 2 至多 5 个，level 3 至多 8 个）、level 1/2 中需要孩子作答的问句，以及缺失或超过 200KB 的图片。当前清单是 4 本书、22 页。
- 阅读节奏：进入即朗读当前页英文，未配置百炼时用设备自带语音并在状态栏提示；播完停 4 秒（`BOOK_PAGE_PAUSE_MS`）才允许点「下一页」，按钮上显示剩余秒数；「再读一遍」随时可点；翻页始终由家长或孩子点。
- 单次不超过 5 分钟（`BOOK_SESSION_LIMIT_MS`），到点说 "Bye-bye!" 并在 4 秒后自动退出；最后一页的按钮变成「读完啦」。
- 界面提示「请家长陪同：指着图慢慢说，等孩子看一看、说一说」；页脚显示 Book Dash logo、署名、来源与许可链接。

### 绘本署名与许可位置

- 完整署名与改编说明：[`content/books/ATTRIBUTION.md`](content/books/ATTRIBUTION.md)。
- 每本书的署名、来源与许可字段在 `content/books/manifest.json`（`attribution`、`source`、`license`、`licenseUrl`），由 `src/lib/books.ts` 校验，缺一项即整本剔除。
- 图片与 logo：`public/books/<slug>/page-N.jpg`、`public/books/book-dash-logo.svg`（logo 取自 bookdash.org，仅用于标明来源）。
- 运行时可见位置：绘本模式页脚、家长设置「读一页绘本」下方的署名行、家长设置「开源内容与许可 → 查看绘本署名」。
- 许可：全部为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，来源 [Book Dash](https://bookdash.org/)。

### 第三方依赖：ts-fsrs

- `ts-fsrs ^6.0.1`（MIT，<https://github.com/open-spaced-repetition/ts-fsrs>），声明在 `package.json` 的 `dependencies`，只被 `src/lib/curriculum.ts` 使用：`fsrs({ enable_fuzz: true, enable_short_term: false })`、`scheduler.next`、`Rating.Good` / `Rating.Easy`、`State`、`dateDiffInDays`。
- 排程在浏览器本机完成，不发起网络请求，也不上传句卡或学习记录；参数固定，不做个体化参数优化。
- 引导句检索层（`shared/guideProvider.mjs`、`shared/guides.mjs`、`shared/guideLibrary.mjs`）没有引入任何 npm 依赖。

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
| `DEPLOYMENT_MODE` | 可选 | Node 为 `local`，Functions 为 `netlify` | 只支持 `local`、`netlify`；Vite 构建时据此选择同源 `/api` 或 `/functions/v1/app`，改后需重新构建。 |
| `ALLOWED_ORIGINS` | 可选 | 空 | 逗号分隔的额外可信 Origin；空白名单拒绝所有跨源请求，同源请求不受影响。 |
| `PLANNER_MODEL` | 可选 | `qwen4-max` | 覆盖规划层模型，对应 `shared/models.mjs` 的 `PLANNER_MODEL`。 |
| `TALKER_MODEL` | 可选 | `qwen3.8-omni-flash` | 覆盖对话决策模型，对应 `TALKER_MODEL`；默认取 `VISION_MODEL`。 |
| `EMBEDDING_MODEL` | 可选 | `text-embedding-v4` | 覆盖引导句向量兜底模型，对应 `shared/models.mjs` 的 `EMBEDDING_MODEL`；向量表维度由 `shared/guideVectors.json` 决定。 |
| `APP_PASSPHRASE` | 可选 | 无 | 家庭接口访问口令，去除首尾空白后须为 12–256 个字符；配置后除 `/config`、`/admin` 外的接口要求 `X-App-Passphrase`。 |
| `RAG_SERVICE_URL` | 可选 | 无 | 配置后引导句检索走远程服务（`remote` 模式），POST 到 `${RAG_SERVICE_URL}/search`。 |
| `RAG_SERVICE_TOKEN` | 可选 | 无 | 远程检索服务的共享密钥，作为 `X-RAG-Token` 请求头发送；`rag/service.py` 用同名变量校验。 |
| `RAG_PYTHON` | 可选 | 本机 `.venv` | 指定 Python 可执行文件后启用 `python` 模式；未设置时只要仓库根目录存在 `.venv` 也会启用。 |
| `ADMIN_PASSWORD` | 使用 `/admin` 时必需 | 无 | 调试后台密码，至少 12 位；不要复用百炼密钥。 |
| `PORT` | 可选 | `5173` | Express 监听端口，范围为 1–65535。 |
| `NODE_ENV` | 可选 | 无 | 设为 `production` 时让 Express 提供 `dist` 静态文件；`npm start` 已通过参数启用生产模式。 |
| `TRUST_PROXY` | 可选 | 无 | 仅 Express 位于一个可信反向代理之后时设为 `1`，用于正确识别客户端 IP；多副本仍需平台入口统一限流。 |
| `HTTPS_KEY_FILE` | 可选 | 无 | 受信任 HTTPS 私钥文件路径，必须与 `HTTPS_CERT_FILE` 成对设置。 |
| `HTTPS_CERT_FILE` | 可选 | 无 | 受信任 HTTPS 证书链文件路径，必须与 `HTTPS_KEY_FILE` 成对设置。 |

`APP_PASSPHRASE` 应是独立于百炼密钥和后台密码的长口令。`/config` 和 `/health` 只返回公开运行状态，不回传口令；儿童端把家长输入的口令保存在当前浏览器并随接口请求发送，401 时要求重新输入。它只能减少陌生人随手调用，不是强认证：能访问该设备或页面的人仍可能读取口令，不能替代 HTTPS、平台访问控制和限流，也不会包含在学习备份中。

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
| `EMBEDDING_MODEL` | `text-embedding-v4` | 引导句向量兜底的查询向量；只在存在 `shared/guideVectors.json` 且关键词未命中时调用。 |

家长后台声音实验功能在 `functions/voice.mjs` 另列出 `qwen-audio-3.1-tts-plus`（高音质优先）和 `qwen-audio-3.1-tts-flash`（低延迟优先），支持声音设计、声音登记和合成；`qwen3-tts-flash` 仅保留现有点读链路，不支持该后台的设计或克隆。声音登记接口使用 `voice-enrollment` 标识，不是另一套对话模型。这些实验能力不等于已在所有账号和地域完成真实验收。

## 模型选型

三层各用一个模型，互不替换：

| 层 | 常量 | 当前模型 | 调用频率 | 职责 |
| --- | --- | --- | --- | --- |
| 规划层 | `PLANNER_MODEL` | `qwen4-max` | 每天一次 | 生成今日句卡；任务复杂、调用很少，固定最强一档，不接受请求头覆盖。 |
| 每轮决策 | `TALKER_MODEL` | `qwen3.8-omni-flash` | 每轮一次 | 决定下一句的 `move` / `en` / `zh`（`state` 由 `move` 推回）；家长可在白名单内切换。 |
| 语音通道 | `REALTIME_MODEL` | `qwen3.8-omni-flash-realtime` | 每次会话 | WebRTC 握手、语音识别与英文朗读，不参与决策。 |

规划层和语音通道不改：规划层每天只调一次，延迟和成本都不是瓶颈；语音通道要换厂商得加 WebSocket 中继，而 Netlify Functions 不支持长连接，本阶段不做。

### 当前默认值的依据

`TALKER_MODEL` 保持 `qwen3.8-omni-flash`，依据有两条：

- 它支持音频输入，是后续"让模型直接听孩子说话"的唯一候选；`qwen3.8-flash` 和 `qwen3.7-plus` 只接受文本。
- 截至 2026-12-17 还没有跑过 [`scripts/talk-eval.mjs`](scripts/talk-eval.mjs) 的实测报告，没有证据支持切换。缺少实测时保持默认，不凭感觉改。

改默认值必须先有实测报告，并且同时满足：

1. 候选模型的 JSON 合规率 100%，与默认模型持平；
2. 状态分布不差于默认模型，孩子说话的轮次里 `state=model` 的占比 ≥ 60%；
3. 违规率为 0（英文超过 6 词、出现问句、`en` 里夹中文、`zh` 为空）；
4. p95 延迟比默认模型至少低 20%。

四条都满足才把默认值改成候选模型，并把报告数据填进下表；任何一条不满足就保持 `qwen3.8-omni-flash`，候选模型继续留作可选项。

### 评测数据摘要

尚未实测，下表等 `eval/talk-eval-<时间戳>.json` 出来后补全：

| 模型 | JSON 合规率 | 状态分布（model / wait / recast / next） | 接住率 | 违规率 | p50 | p95 | 平均输入/输出 token |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `qwen3.8-omni-flash`（默认） | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 |
| `qwen3.8-flash` | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 |
| `qwen3.7-plus` | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 | 待实测 |

复现命令见下一节；报告不含密钥和业务空间 ID。

### 切换与回滚

- 服务端默认：`TALKER_MODEL` 环境变量。模块在加载时读取，改完要重启进程或重新部署才生效；白名单之外的值会被忽略并回退到默认。
- 单设备即时切换：家长设置页的"每轮决策模型"下拉框，下一句立即生效，不用重连实时通道；选择保存在本机设置里。
- 回滚：把环境变量改回 `qwen3.8-omni-flash`（或清空）并重新部署，或在下拉框里选回 `qwen3.8-omni-flash`——它始终留在候选里。不需要改代码。

## 对话决策模型评测

公开数据测不出"谁更适合 23 个月引导对话"，只能用线上自己的提示词和真实用例实测。[`scripts/talk-eval.mjs`](scripts/talk-eval.mjs) 就是这份可重复运行的评测：它直接 `import` `shared/dialogue.mjs` 的 `buildTalkRequest` 与 `normalizeTalk`，提示词、温度、`max_tokens`、`response_format` 全部来自线上请求体，脚本里不另写一份提示词；模型名只进请求体，上游仍是百炼兼容模式接口。

```bash
# 需要 DASHSCOPE_API_KEY、DASHSCOPE_WORKSPACE_ID、DASHSCOPE_REGION，缺任何一个直接退出码 1，不产生结果
node --env-file=.env scripts/talk-eval.mjs
node --env-file=.env scripts/talk-eval.mjs --models qwen3.8-flash,qwen3.7-plus
```

默认评测 `TALKER_MODEL_OPTIONS` 的三个候选（`qwen3.8-omni-flash`、`qwen3.8-flash`、`qwen3.7-plus`），固定 20 轮用例覆盖九类：会话开始、孩子说英文单词、孩子说中文、无意义音、连续 1/2/3 次无回应、连续两次说同一个词、孩子问"这是什么"、孩子说完后紧跟 recast/next、收尾的连续多轮无回应。每个模型每个用例重复 3 次，逐条记录原始 JSON 是否可解析、`normalizeTalk` 是否通过、返回的 `state`/`en`/`zh`、端到端耗时和 usage 里的输入/输出 token 数。终端输出可比较的表格，完整记录写入 `eval/talk-eval-<时间戳>.json`（`eval/` 已加入 `.gitignore`，报告不含密钥和业务空间 ID）。

判据（同时写进脚本输出）：

- JSON 合规率必须 100%，否则直接淘汰：不合规意味着线上会走 `fallbackTalk`。
- 孩子说话的轮次里，被接住的占比应 ≥ 60%，低于这个数说明"接住孩子"没生效。
- 违规率必须为 0：英文超过 6 词、出现问句、`en` 里夹中文、`zh` 为空。
- 只有在合规率、状态分布、违规率都达标的前提下，p95 延迟明显更低（≥ 20%）的那个才值得切换。

线上对话返回 `{move, en, zh, state}`：`move` 取 `ack` / `model` / `recast` / `expand` / `action` / `next` / `wait` / `end`，是决策主字段；`state` 由服务端按 `move` 推回（`ack` / `model` / `expand` / `action` → `model`，`recast` → `recast`，`next` / `end` → `next`，`wait` → `wait`），只留给老前端。评测按线上真实字段记录，"接住孩子"用孩子说话轮次里 `state=model` 的占比衡量。会话记录里的 `moveCounts` 是按会话循环动作统计的本机汇总，不是接口字段，含义见"对话动作（move）说明"。

## 对话动作（move）说明

会话记录（`yaya-sessions-v1`）里的 `moveCounts` 记录一场实时会话里实际发生的动作次数，是本机汇总，不进接口、不存原始对话。`/api/talk` 返回的 `move` 与这里统计的动作同名。

| 动作 | 含义 | 什么时候记一次 | 线上会不会出现 |
| --- | --- | --- | --- |
| `model` | 示范：会话开始或孩子没说话时示范一句，句子主要来自今日句卡，也可以在月龄规则内自由生成 | 决策结果 `move=model` 的那一句真的读出去 | 会 |
| `ack` | 接住孩子：重复或确认孩子说的词，不引入新词 | 决策结果 `move=ack` 的那一句真的读出去 | 会 |
| `expand` | 顺着孩子说的词扩展，最多加一个词 | 决策结果 `move=expand` 的那一句真的读出去 | 会 |
| `action` | 动作回合（拍手、模仿动作一类的句子） | 决策结果 `move=action` 的那一句真的读出去 | 会 |
| `recast` | 重述：换说法重述同一句，不加新信息 | 决策结果 `move=recast` 的那一句真的读出去 | 会 |
| `next` | 换句：连续两次无回应才换到今日句卡的下一句；决策失败或服务端兜底时也读下一句 | 决策结果 `move=next`，或改用句卡下一句并读出去 | 会 |
| `wait` | 等待：读完后等孩子出声（只听模式各加 1 秒） | 朗读结束、孩子说完停下时各记一段；决策结果本身是 `move=wait` 时不出声，只更新会话状态 | 会 |
| `end` | 收尾：到点或结束时说 Bye-bye! See you tomorrow. | 会话循环发出结束动作，或决策结果 `move=end` 走收尾流程 | 会 |

选择顺序：会话开始读 `model` → 读完 `wait` 4 秒 → 孩子出声就先接住（`ack` / `recast` / `expand`）再示范 → 没出声先 `recast` 再 `wait` → 连续两次没出声才 `next` → 到点 `end`。同一句重述到第 2 次后必须换句（`recastCount ≥ 2` 时强制 `next`）。

计数规则：只有真正读出去的那一句才记一次动作；同一段等待的续等（剩余时间重排、解除静音后的恢复）不重复记。音频课不做决策也不产生对话动作，记录里只有 `mode: 'audio'`，没有 `moveCounts`。旧会话没有 `moveCounts` 和 `mode`，家长界面显示"未标记模式"。

### 调优数据：家长在哪里看

家长设置页"学习进度 → 每场会话（最近 10 场）"逐场列出三件事，只在家长页显示，孩子界面没有这些数字：

- 孩子出声次数 / 芽芽句数与出声率（`childUtterances / turns`；孩子在一句里说了几次时会超过 100%）。
- 这场用过的动作与次数（只列发生过的那几项）。
- 模型降级次数与降级率。

降级率来自本机性能采样：`talk.decision` 记每次 `/api/talk` 决策的耗时与成败，`talk.fallback` 记降级——服务端走 `fallbackTalk`（响应体带 `fallback: true`、响应头 `X-Talk-Fallback: 1`），或这次请求失败（含 `502` / `503`）后改用句卡下一句。某一场的降级率 = 这场时间窗内的 `talk.fallback` ÷ `talk.decision`；本机采样上限 240 条，更早的会话显示"这场没有决策记录"。

服务端另有一份实例级统计：`/admin/overview` 返回 `talk: { decisions, fallbacks, upstreamFailures, fallbackRate }`，调试台「百炼配置状态」里的"对话决策降级率"直接显示它——`fallbacks` 是所有不是模型决定的轮次，`upstreamFailures` 是其中模型根本没被成功调用的那部分（`502` / `503`）。计数只存在当前进程实例里，不跨实例汇总，也不落盘。

## 部署

三种方式共用前端源码和函数业务逻辑。Vite 构建时读取 `DEPLOYMENT_MODE`：`local` 使用同源 `/api`，`netlify` 使用 `/functions/v1/app`；普通构建默认 `local`，`sites` 构建模式默认 `netlify`，因此现有 Netlify、Cloudflare 和 Sites 构建路径保持不变。

### Node.js Server

```bash
npm run build
npm start
```

`server/index.mjs --production` 同源提供 `dist` 静态文件和 `/api`，并为未匹配的前端 GET 路径回退到 `index.html`。`/api/health` 返回进程存活、运行秒数、磁盘剩余字节、部署模式和当前模型名，不返回密钥。家庭笔记本的电源、自启、Cloudflare Tunnel 和手机外网验收步骤见 [`deploy/local/README.md`](deploy/local/README.md)。只有通过受信任 HTTPS 入口访问，不能对外使用自签证书或直接暴露公网端口；只有在代理拓扑明确时才设置 `TRUST_PROXY=1`。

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

实时、识物、规划、对话、点读、后台登录、引导检索共 7 条独立限流规则；部署套餐必须支持至少 7 条规则。部署后检查 post-processing 日志，无效限流规则不会让部署自动失败。

### Cloudflare Workers

```bash
npm run build:cloudflare
npx wrangler deploy
```

`wrangler.jsonc` 使用 `functions/worker.mjs` 提供 `/functions/v1/app` 接口并托管 `dist`。通过 Workers Secrets/Variables 配置同名环境变量，密钥类值不要写入仓库。配置中的 7 个原生 `ratelimits` 绑定必须可用，否则对应接口会按失败关闭策略返回错误；其计数按地点近似生效，不是全球严格限额。

### 两个后端入口必须同步修改

**任何后端接口改动，必须同时检查并修改 `server/index.mjs` 和 `functions/handler.mjs`，保持行为一致。** 前者服务 Node.js Server，后者由 Netlify 与 Cloudflare 共用；不能只改一个入口后宣称所有部署目标都已支持。

- 路由、输入校验、响应结构、回退、错误语义和安全策略应一致。
- 可复用的模型常量、规划/对话和识物校验优先放入 `shared/`，两个入口共同引用。
- `server/validation.mjs` 与 `functions/validation.mjs` 都只是 `shared/validation.mjs` 的转发层（两份内容逐字节相同），视觉校验只有 `shared/validation.mjs` 一份实现，不应各自漂移。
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

## 闭屏/后台能力

页面被挂起时不再静默空转。检测到 `visibilitychange`（hidden）、`pagehide`、`freeze`（Page Lifecycle）、本地音频轨道的 `mute` / `ended`，或 `RTCPeerConnection.connectionState` 变成 `failed` / `disconnected` / `closed` 时，应用立刻取消待发的对话决策、对在播朗读发 `response.cancel`、结束会话循环、停掉本地音视频轨道，并保存本次会话记录。回到前台不会自动重连，只提示家长"刚才屏幕关闭，会话已结束，点一下重新开始。"，上一次会话记录保留。轨道静默或连接不可用时不再调用 `/api/talk`；自动识物改成事件驱动的单次定时器，后台被节流也不会错乱。

家长自己点静音只改 `track.enabled`，不会触发挂起收尾；只有浏览器或系统层面的 `mute` / `ended` 事件才算采集链路失效。

不做"静音音频保活""Web Audio 保持运行"之类的后台保活：iOS 上没有 Web API 能保住后台采集，强撑只会让状态错乱。

### 音频课（锁屏可用的只听模式）

顶部"音频课"进入只听模式：复用今日句卡，按家长设置取 8 / 12 / 15 句（句卡不够时按顺序重复，且不会连着播同一句），按"示范 → 停顿 → 重述 → 停顿"排成片段队列，用单个 `<audio>` 元素播放。片段之间靠 `ended` 事件推进，不用定时器，所以后台节流不影响节奏；停顿是一段只生成一次的 5 秒静音 WAV，全课共用。语音按句合成，播放到某句前 30 秒才取 `/api/speak`（百炼音频 URL 有有效期），URL 只缓存在内存。`navigator.mediaSession` 写入标题"芽芽 · 今日跟读"、艺术家"芽芽"，并注册 play / pause / previoustrack / nexttrack，锁屏界面可以暂停和跳句。

合成失败重试一次，仍失败时：先看浏览器是否支持 `speechSynthesis`，支持就用它朗读这一句（示范和重述都读），并在界面标注"当前为离线朗读，锁屏后可能停止"——不把它当成锁屏可用的音频课；设备也读不了时只跳过这一句，弱网提示"网络较慢，已跳过这一句"，其余句子照常播完，整节课不会失败。

音频课不申请麦克风和摄像头，不建立 WebRTC，界面固定写明"只听，不互动"，不显示任何计分或对错。每完整播放一句记一次 `exposureCount`，与实时会话一致；因为没有麦克风，不产生参与信号，也不会进 FSRS 的 Easy 评级。"开始"必须由家长点一下才播放，这是 iOS 的硬性要求，点完就可以锁屏。

和实时会话互斥：进入音频课前先结束实时会话并保存它的记录；播放中点"实时"或"提前结束"会停掉播放（同时取消正在进行的离线朗读），并把这一节课已播完的句数落成一条会话记录。家长设置里可以选默认播放方式（实时对话 / 音频课 / 每次询问）和音频课句子数量。

### 真机实测结论（阶段 32）

阶段 32 按上面的验证清单在真机上跑过，结论如下。表中只记结论；逐场景的 `track.muted` / `connectionState` 原始取值没有逐条留档，这里不补写。

| 平台 | 实时对话：切后台 / 锁屏 | 音频课：锁屏后 |
| --- | --- | --- |
| iOS Safari | 不可用。页面被挂起后应用按挂起收尾：取消待发决策、对在播朗读发 `response.cancel`、结束会话循环、停掉本地音视频轨道并保存会话记录；回到前台不自动重连，只提示家长重新开始。 | 可用。音频课不申请麦克风和摄像头、不建 WebRTC，点过"开始"后可以锁屏继续播。 |
| Android Chrome | 不可用，行为同上。 | 可用，行为同上。 |

**锁屏后实时对话不可用，请用音频课模式。** 实时对话只能在屏幕亮着、应用在前台时使用；需要锁屏或把手机放进口袋时，用音频课。

## 音频课与实时对话的区别

| | 实时对话 | 音频课 |
| --- | --- | --- |
| 麦克风 / 摄像头 | 需要；没有家长授权不能开始 | 不申请，界面固定写"只听，不互动" |
| 锁屏 / 切后台 | 不可用（见上一节实测结论） | 可用 |
| 孩子出声 | 计入会话记录的 `childUtterances`；开启参与信号时，播放后 4 秒内有发声会把这次复习间隔排得更长 | 不计；没有麦克风，不产生参与信号，不会进 FSRS 的 Easy 评级 |
| 每完整播放一句 | 记一次 `exposureCount` | 同样记一次 `exposureCount` |
| 对话动作 | 记 `moveCounts`，见"对话动作（move）说明" | 不记，记录里只有 `mode: 'audio'` |
| 模型降级 | 有：每轮 `/api/talk` 决策可能走兜底，家长页显示降级率 | 没有：不调用 `/api/talk` |
| 网络变差时 | 决策失败改用句卡下一句，会话继续 | 合成失败重试一次，再退到浏览器朗读或只跳过这一句，整节课不会失败 |

两种方式的会话记录都只存聚合计数（时长、句数、孩子出声次数、动作计数、模式），不存原始音视频或完整对话。

## 已知限制

- 当前课程覆盖 23–36 个月的四个阶段，缺省按 23 个月；不支持超出该范围的课程，旧年龄段设置字段仅为兼容保留。单元推进和里程碑只来自本机事实记录，不代表发展评估。
- 幼儿语音转写可能为空或不准确；4 秒等待、重述和换句只是交互节奏，不代表系统理解孩子是否听懂、愿意或掌握。
- `practiceCount`、`successCount` 只用于读取旧数据，不再据此评价孩子是否正确；`exposureCount` 仅表示完整播放接触量。
- TALKER 与句卡结果提供中英双字段；本地欢迎语、演示内容和识物口播有各自既有格式，不应把它们都视为经过 TALKER 的双语分行结果。
- 识物、实时音频和语音合成会把相应媒体或文字发送给阿里云百炼处理；本应用不主动保存原始媒体到自有数据库，但第三方处理与留存以其政策为准。
- 学习记录仅存在当前浏览器，清缓存、隐私模式或禁用存储会影响保留；没有账号同步、跨设备同步或云端学习档案。
- 本地性能指标只代表当前设备采样，不是云端多实例全局 P50/P95，也不能据此宣称真实性能改善。
- 真实模型可用性、网络延迟、声音实验能力、iOS Safari 媒体行为和托管限流仍需在对应账号、部署入口和真机上分别验收。
- 听音指物只记录点按次数和播放次数，不判断孩子是否指对；词表限于课程词表里 emoji 可用的词。
- 绘本模式需要家长陪同：每页播完固定停 4 秒才允许翻页，单次不超过 5 分钟，目前只收录 4 本书、22 页。
