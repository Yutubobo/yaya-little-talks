# 工程基线（按实施方案 v1.0 的 Phase 0 盘点）

## 基线信息

- 仓库：`https://github.com/Yutubobo/yaya-little-talks`
- 分支：本地持续在 `main`（远端仅有 `main` 与旧的 `feature/low-latency-persona` WIP 分支；后者未发现声音安全实现）。
- 本轮开始前本地 HEAD：`811b331`（上游基线 `2814e5f`）。
- 运行时：Node.js 24.16.0、npm 11.13.0；要求 Node ≥22.12.0。
- 类型：TypeScript strict（`noUnusedLocals`、`noUnusedParameters`）；Vite 8 + React 19。
- 部署入口：`server/index.mjs`（Express 开发/生产）与 `functions/handler.mjs`（Netlify/Cloudflare 共用）；`functions/worker.mjs` 为 Cloudflare 适配。
- 许可证：仓库未声明顶层开源 LICENSE；随包绘本为 CC BY 4.0（逐书署名和来源见 `content/books/ATTRIBUTION.md`）。

## 本地可重复检查

```bash
npm ci
npm test
npm run build
npm run test:ui
```

2026-12-20 本轮完成后的最近结果：

- TypeScript 严格检查 + Vite 生产构建：通过（单个 JS 分块约 564KB，Vite 给出 >500KB 非阻断提示）。
- Node 测试：269 个通过，0 失败（新增了 TeachingOrchestrator、课程权威目录、共享 tutorService、本机课程包重验、显式 transfer 与迁移测试）。
- Playwright：75 个通过，0 失败（新增了知识状态驱动导学选择/决策证据 ID 的浏览器用例）。
- 真实百炼、真实麦克风/摄像头、线上托管与 iOS 真机未验收；所有模型测试均用 mock 上游。

## 主要 API 路由

| 类 | 路由（Express 前缀 `/api`，托管入口经 `/functions/v1/app`） | 说明 |
| --- | --- | --- |
| 公共 | `GET /config` | 模型名、地域、是否配置、口令/guideMode 状态；不返回密钥 |
| 目录 | `GET /course-catalog` | 内置课程版本、单元/课/活动类型、实时句 ID 等轻量元数据；不返回正文或私有导入包 |
| 教学 | `POST /plan` | 生成/规范化今日句卡，只取白名单候选，按年龄规则过滤 |
| 教学 | `POST /talk` | 模型在当前句卡内提议下一句；英文/中文与 state 均由服务端约束 |
| 语音 | `POST /speak` | 独立 TTS，回传受允许域名的音频 URL |
| 语音 | `POST /realtime/offer` | 服务端交换 WebRTC SDP |
| 识物 | `POST /identify` | 图片识别 + 服务端选引导句 |
| 检索 | `GET|POST /guides` | 调试/后台引导句检索 |
| 管理 | `/admin/*`（登录、总览、声音实验） | 独立管理员会话与限流，生产需显式密码 |
| 其它 | 未知 `/api/*` 404 | 统一 JSON 错误，超限返回 413 |

公共模型路由均经服务端；设置了 `APP_PASSPHRASE` 时除 `/config`、`/admin` 外要求 `X-App-Passphrase`。限流在 Express 与 Netlify/Cloudflare 各自注册，多实例仍由平台入口约束。

## 环境变量清单（只列名称与用途，不含值）

- 核心：`DASHSCOPE_API_KEY`、`DASHSCOPE_WORKSPACE_ID`、`DASHSCOPE_REGION`
- 模型覆盖：`PLANNER_MODEL`、`TALKER_MODEL`、`VISION_MODEL`、`REALTIME_MODEL`、`TTS_MODEL`、`EMBEDDING_MODEL`
- 访问/服务：`APP_PASSPHRASE`、`ADMIN_PASSWORD`、`PORT`、`NODE_ENV`、`TRUST_PROXY`、`HTTPS_KEY_FILE`、`HTTPS_CERT_FILE`
- 检索：`RAG_SERVICE_URL`、`RAG_SERVICE_TOKEN`、`RAG_PYTHON`、`RAG_CHROMA_PATH`、`RAG_COLLECTION_NAME`、`RAG_SEED_PATH`、`RAG_EMBEDDING_MODEL`、`RAG_SCORE_THRESHOLD`、`RAG_QUERY_TIMEOUT_MS`、`RAG_SERVICE_HOST`、`RAG_SERVICE_PORT`
- 测试：可选 `CHROME_PATH`

完整默认值和说明见根目录 `README.md` 与 `.env.example`。

## 本轮已补强的 Phase 0 / Phase 1

- 曝光与掌握语义：App 不用 `advanceUnitIfComplete` 由曝光推进单元；`learningEvidence.ts` 将证据确定性派生为 `LearningEvent` 和保守 `KnowledgeState`，曝光 1 或 100 次都只停留“已接触”。
- 备份事务：`importAll` 写入任一键失败后按逆序恢复已写键（原来不存在的键用 `removeItem` 删除），再抛出错误；写入前仍完整校验 schema。
- 本机数据最小化：安全事件/学习证据都不保存原始转写、音频或视频。
- 规则教学总控 v1：`teachingOrchestrator.ts` 根据 `needs_review`、当前活动、年龄和剩余时长产出可追溯 `TeachingDecision`；实际实时/导学入口与侧栏建议使用它，决策日志可备份。显式 transfer 事件、旧曝光迁移、证据门控脚手架已补齐。
- 共享教学业务服务：`shared/tutorService.mjs` 承接两入口的 plan/talk 编排；`shared/courseAuthority.mjs` 对内置课程按服务端目录解析候选，对本机包每次请求重新校验；客户端请求已带 `courseContext`，`/api/plan` JSON 限制提高到 256KB、talk 512KB；新增 `/api/course-catalog` 轻量目录。
- 远端同步与 GitHub Actions：通过仓库专用 SSH Deploy Key 已把 `main` 推送到 `Yutubobo/yaya-little-talks`；首次 CI 运行 [`50592454622`](https://github.com/Yutubobo/yaya-little-talks/actions/runs/50592454622) 通过（Node 24、`npm ci`、269 个 Node 测试、构建、Chromium、75 个 Playwright 测试）。后续推送会自动触发 `CI` 工作流。
- CI：`.github/workflows/ci.yml` 在 push/PR 运行 `npm ci`、`npm test`、`npm run build` 和 Playwright Chromium 回归。

## 仍是后续阶段（不假装完成）

- plan/talk 已收敛到 `shared/tutorService.mjs` + `shared/courseAuthority.mjs`（没有强制套用 `server/services` 目录名）；identify/speak 等仍主要留在各自入口适配，后续可按同样模式迁移。
- 教材导入仍是受限 JSON 课程包，未实现 PDF/EPUB/DOCX/OCR 和多格式文件管线；不执行上传内容，仅引用内置词库与随包四本 CC BY 绘本。
- `KnowledgeState` 是本机确定性规则 v1，尚未接真实教学实验校准；没有云端学生档案、家庭多租户、同步、删除/保留后台。
- 声音守护为本机启发式 MVP，只覆盖实时麦克风流；阈值需实机标定，未验证真实哭声/脏话识别准确率。
- 生产 JS 分块超过 500KB 的非阻断告警需后续按路由拆包。
