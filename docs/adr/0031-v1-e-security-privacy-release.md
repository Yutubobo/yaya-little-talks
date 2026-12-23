# ADR 0031：V1.0 E 安全/隐私与发布准备（回环默认、托管口令 fail-closed、路径规范化、管理员占位密码、隐私文案）

- 状态：Accepted（V1.0 阶段 E 主要项；退出课堂按钮级确认当时属 B4 残余，后续由 [ADR 0032](0032-v1-b4e-exit-confirmations.md) 关闭）
- 日期：2026-12-23
- 基线：`5e7b88b`（C 文档 CI 记录）
- 相关：`docs/release/v1.0-blockers.md` 条件性 P0/P2、`docs/audit/v1.0-current-state.md` 的 E 清单、V1.0 方案阶段 E

## 背景

阶段 A 审计提出：
- 条件性 P0：Cloudflare/托管限流按精确 path 匹配而 handler 按最后一段路由，`/plan/`、`/x/plan` 可绕过；公网未设 `APP_PASSPHRASE` 时直接放行；照抄 `.env.example` 占位 `ADMIN_PASSWORD` 可登录后台。
- P2：Node 默认监听 `0.0.0.0`、非回环无口令；口令校验在路由限流之前（错误口令不限流）；admin body 在 admin 鉴权前解析（`/api/admin/voice` 15MB）；无管理员登录/调试语音独立限流；隐私文案称导入内容“不发送模型/不上传云端”，但实时课堂/规划会发百炼；未披露自动超时识物抓拍。
- 未做项：结束/跳过/退出导学·绘本·点图的按钮级二次确认（B4 部分，后续由 ADR 0032 关闭）；真实托管/公网/HTTPS/平台限流部署验证未做；真实设备/百炼未验收。

## 决策

### 1. 本机默认只监听回环；非回环必须口令（`functions/bindPolicy.mjs` + `server/index.mjs`）

- `HOST` 缺省/空白 → `127.0.0.1`；`isLoopbackBindHost` 只认 `localhost`、`127.0.0.1`、`::1`。
- `evaluateBindSecurity(HOST, APP_PASSPHRASE)`：非回环（含 `0.0.0.0`、`::`、LAN IP）且未设置 12–256 位 `APP_PASSPHRASE` → **拒绝启动**（`process.exit(1)`，stderr 打印原因）；有有效口令才允许。
- `server.listen(port, bind.host)`；启动日志显示实际地址、`仅本机回环访问` 或非回环警告；非回环仍要求 HTTPS/可信网络/平台访问控制。
- `.env.example` 增加 `HOST=127.0.0.1` 与说明；README 环境变量表更新。

### 2. 托管入口 fail-closed：Cloudflare/Netlify 必须设 APP_PASSPHRASE

- `createHandler` 新增选项 `requireAppPassphrase`（默认 false，保持直接单测/本地嵌入兼容）。
- `functions/worker.mjs` 与 `netlify/functions/app.mjs` 传 `requireAppPassphrase: true`：托管/公网绑定时若无 `APP_PASSPHRASE`，受保护路由（非 `/config`、非 admin）返回 **503** 明确要求配置 `APP_PASSPHRASE`，不再放行；本机 Express 仍可按“只监听回环”无口令运行。
- 复核补充（verifier34 阻断）：示例 `.env.example` 的 `APP_PASSPHRASE=replace-with-a-separate-long-passphrase` 长度合规且公开可知，旧 `validAppPassphrase` 只查长度，导致非回环/托管 fail-closed 仍可被公开占位值“配置”绕过。已把占位判定统一到 `functions/access.mjs` 的 `SECRET_PLACEHOLDER_MARKERS` / `isPlaceholderSecret`：`validAppPassphrase` 与 `adminPasswordStatus` 共用；`replace-with-*`/`replace_with`/`replacewith`/`replace-this`/`change-me`/`change_me`/`change.me`/`changeme`/`change-this`/`your-password`/`your_password`/`example-password`/`placeholder` 全部拒绝（大小写不敏感、trim 后；含 `CHANGE_ME_2026_long_password` 变体）。`evaluateBindSecurity('0.0.0.0', 占位值)` 拒绝；托管 handler 遇占位值返回 503 且不调用上游；`.env.example`/README 标注。
- `/config` 仍公开返回 `passphraseRequired` 等非敏感配置；不泄露口令。

### 3. 路径规范化：限流与路由同一口径

- `functions/security.mjs` 新增 `canonicalAppRoute(pathname)`：仅接受规范 `/functions/v1/app/<route>`；拒绝尾斜杠、空段/双斜杠、点段、反斜杠、`\`、`..`、非 app 前缀；`/functions/v1/app/x/plan` 这类“结构合法但未知路由”由 handler 404。
- `worker.mjs`：非规范 app 路径直接 404（不进入限流/业务）；静态资源（非 app 路径）继续走 `ASSETS`；限流表改为 canonical route key。
- `handler.mjs`：用 `canonicalAppRoute` 取代最后一段路由；admin 仅匹配 `admin/` 前缀；`realtime/offer`、`teaching/choose` 精确匹配；未知/额外段 404；不再有 `/plan/`、`/x/plan` 绕过。
- 本地 Express 路由未变（`/api/...` 本身已是固定路径）；托管路径回归测试覆盖。
- 精确口径（复核补充）：`canonicalAppRoute` 拒绝的是**原始非规范字符串**（尾斜杠、双斜杠、反斜杠、空段等）；WHATWG `new URL()` 会先把字面点段 `/plan/../talk` 规范化成规范路径，因此真实 Request 上会按规范化后的路径限流/处理（不可借此绕过；`%2e%2e` 规范化后落空 → 404）。测试同时覆盖直接函数与真实 Request。Node Express 的 `app.use('/api/plan', limiter)` 是前缀挂载：`/api/plan/` 仍会被当作 `/api/plan` 受限流/口令处理（不是 404），`/api/plan/x` 会先受限流再 404；托管 functions 才是严格 404。
- 托管未配置 `APP_PASSPHRASE` 时，对未知 app 路由（如 `/functions/v1/app/x/plan`）会先被 fail-closed 判 503 而非 404（在路由允许列表之前）；仍不触达上游/limiter，无安全影响。

### 4. Node 鉴权/限流/body 顺序

- 所有 AI 路由 limiter 及 `course-catalog`/admin `login`、`voice` 限流 middleware 移到**访问口令校验与 body parser 之前**：
  - 错误口令会消耗限流额度（`plan` 6/min 等）；额度耗尽后正确口令也先 429；
  - 路由定义不再重复挂 limiter，避免双计数；
  - `/api/admin/login` 独立 30/min + 既有 10 次失败/10 分钟；`/api/admin/voice` 独立 30/min。
- admin body：
  - `/api/admin/login`、`/api/admin/logout` 4kb；`/api/admin/voice` 仍 15MB，但**先**用 cookie 只读 `hasValidAdminSession()` 检查，未登录直接 401，不读/不解析 body；通过后才 `express.json(15mb)`；adminHandler 仍二次鉴权。
  - 跨站请求仍由 `/api` 同源中间件在限流/解析前拒绝。
- 测试用 Express 实测：6 次错误口令后第 7 次 429、随后正确口令也 429；未登录 200KB 非法 JSON 的 admin/voice 先 401（不是解析器 400）；登录后坏 JSON 才 400。

### 5. 管理员占位密码拒绝

- `functions/admin.mjs` 导出 `adminPasswordStatus(password)`：`unset`/`invalid-length`/`placeholder`/`ok`；拒绝包含 `replace-with`、`change-me`、`changeme`、`your-password`、`your_password`、`example-password`、`placeholder` 的值（大小写不敏感），即使长度合规；与 APP 口令共用 `isPlaceholderSecret`。
- `/admin/session` 返回 `passwordConfigured:false, passwordIssue:'placeholder'`；登录返回 503 且提示把示例占位值换成自己的长随机密码；`hasValidSession`/`hasValidAdminSession` 仅在 status=ok 时通过。
- Admin UI 对 `placeholder` 显示明确说明并禁用登录；`.env.example` 注释说明占位符会被拒绝；README 更新。
- `hasValidAdminSession(request,getEnv)` 导出供 Express 在解析 body 前只读校验。

### 6. 隐私/数据流文案修订

- 修正“导入内容不上传/不发送模型”的误导：
  - README / TextbookImportPanel / SettingsSheet：**导入/解析阶段在本机完成，不上传公共教材库；导入后的句卡在实时课堂/规划请求中按最小必要发送给百炼处理**；内容仍只作教材数据，不执行、不作为系统指令。
- 明确自动识物：实时课堂开启摄像头、**连续 3 次对话失败且约 2 分钟无新语音后**会**自动抓拍一帧**发送 `/api/identify`（可关闭摄像头，抓拍前无单独确认弹窗）；识物图片、实时音频、TTS文字、教材句卡会发百炼；不主动存原始媒体，第三方留存以其政策为准。
- 备份明文/含出生日期/来源、不含口令/授权/原始媒体；设置页文案已有；README 保持说明；清除全部/导入/清空学习仍按 B1b 语义。
- 删除/覆盖恢复已有强确认；退出课堂按钮级确认当时未做（后续由 ADR 0032 关闭）。

## 测试与验证

- 新增 `tests/securityHardening.test.mjs`（8）：
  1. canonicalAppRoute：规范/未知段/尾斜杠/双斜杠/点段/反斜杠；
  2. Cloudflare worker：非规范路径 404 且不调用 limiter/handler、带 CSP；静态 `/` 仍走 ASSETS；
  3. 函数 handler：非规范路径 404 不调用上游；规范 plan 200；
  4. 托管入口 fail-closed：requireAppPassphrase 无口令 503、有口令正确/错误 401/200、直接 createHandler 默认不强制；
  5. 管理员密码策略：unset/invalid-length/placeholder（含大小写/replace-with/change-me）/ok；占位 login 503、session issue、hasValidAdminSession false；
  6. 绑定策略：默认 127.0.0.1、回环判定、非回环无口令/短口令拒绝、有效口令允许；
  7. Express：非回环无口令启动 exit 1 + 输出原因；
  8. Express 鉴权顺序（见 §4）+ admin/voice 实测。
- 既有套件：Node **493 pass / 0 fail**（含原有 access/voice/sites-function/限流/API 回归）；Playwright **123 pass**（干净全量，见下方本轮结果）；build **746.42KB**（`index-Csw5sMwx.js` 746,422B）；CI [run 63](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51222532337) success（`8216462`）。新增 8 个 Node 测试（485→493）。
- 真实部署/公网/HTTPS/Cloudflare 平台限流配额/Netlify post-processing/真机未验收；不能宣称“公网已验收”。

## 边界/残余（不夸大）

- **退出课堂按钮级二次确认当时未做**（B4 部分）：结束/跳过/退出导学·绘本·点图当时仍一键写 outcome；仅页面 beforeunload；**后续已由 ADR 0032 补上并验证（5 项新测试）**，E 清单“退出课堂有合理确认”由该 ADR 关闭。
- 公网/托管部署未实测：Cloudflare worker 限流用本地假 limiter 测试；wrangler/Netlify 平台部署、HTTPS 证书、真实 IP/代理头/Rate-limit 配额、Netlify 8 条规则 post-processing 仍需真实部署验证（admin voice 无独立规则）；`TRUST_PROXY` 仅信任一层。
- 管理员登录限流 30/min 为本地配合既有失败锁定；分布式多实例仍依赖平台统一限流；无账号体系/OIDC/强认证。
- `admin/voice` 的 30/min 独立限流只在 Node Express 有；Cloudflare/Netlify 目前只有 admin login 限流（10/min）与平台入口规则，admin voice 无独立 30/min 规则，仍由 admin session/同源/body 上限保护（非 P0，已记边界）。
- `APP_PASSPHRASE` 是家庭共享口令，不是强认证；能访问浏览器/设备的人可读本地口令；无 HTTPS 时仍可能被网络层截获；仅减少陌生人随手调用。
- Cloudflare/Netlify 必须设 APP_PASSPHRASE 的运行时检查只覆盖受保护路由；`/config` 仍可读非敏感配置；admin 走独立密码；无口令时 `/config` 不报 error（受保护调用 503）。
- 隐私文案是如实披露，不是法律合规审查；真实百炼/托管平台的数据处理与留存以第三方政策为准；未做儿童隐私法务评审（D/F）。
- 未做独立渗透测试/密钥扫描（构建产物/日志脱敏已有既有测试与 redactSecrets）；Node 访问日志最小化，无请求体日志。
- 未做上传大小/`admin/voice` 以外的全路由全局 budget；未做 CSRF token（依赖同源/Origin 检查 + SameSite admin cookie）。
- 默认回环只对 Node Express 成立；Cloudflare/Netlify 的公网入口靠 APP_PASSPHRASE fail-closed；本地用户仍应保持 `HOST=127.0.0.1`。

## 回滚

- 还原 `functions/bindPolicy.mjs`、`functions/security.mjs` canonical 函数、`functions/handler.mjs` 路由/托管选项、`functions/worker.mjs`、`netlify/functions/app.mjs`、`functions/admin.mjs` 占位策略、`server/index.mjs` 绑定/限流顺序/admin body、AdminApp 占位说明、TextbookImportPanel/SettingsSheet/README 隐私文案、`.env.example`、`tests/securityHardening.test.mjs` 与 docs 计数。
- 无持久化 schema 变更；本轮不改 localStorage/备份格式。
