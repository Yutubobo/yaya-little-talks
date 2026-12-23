# ADR 0041：可信 HTTPS 隧道/反代下的同源识别（TRUST_PROXY=1）与手机 403 排障

- 状态：Accepted（部署配置/回归测试与记录；不改同源保护语义）
- 日期：2026-12-23 晚（真机手机测试期间）
- 基线：`34efbc2`（CI run 93 success）
- 相关：`server/index.mjs`（`app.set('trust proxy', 1)`、`/api` 同源 guard）、`README.md`（`TRUST_PROXY` 环境变量）、`tests/securityHardening.test.mjs`

## 现象

用户通过 Pinggy 临时 HTTPS 隧道打开手机 Yaya 页面后，点“开始和芽芽对话”出现 toast **“请从芽芽应用页面发起请求。”**（HTTP 403），无法发起识别/实时请求。直连本机 `127.0.0.1:5173`（无代理）及 Playwright 本地自动化不受影响。

## 原因

- Pinggy 在边缘终止 TLS，转发到本机 `http://127.0.0.1:5174`，并由 `X-Forwarded-Proto: https`/保留 Host 传递原始访问信息。
- `server/index.mjs` 的 `/api` 同源 guard 比较 `Origin` 与 `${req.protocol}://${req.get('host')}`。**5174 启动时没有设 `TRUST_PROXY=1`**，Express 的 `req.protocol` 仍为 `http`（实际浏览器 Origin 是 `https://korqi-…run.pinggy-free.link`），于是同源请求被误判为跨源 403。这是“可信 HTTPS 反向代理后部署配置问题”，不是跨源攻击，也不是 CORS 浏览器错误。
- 该 guard 是有意的安全边界；不能为隧道而关闭；正确做法是**仅在明确可信代理拓扑时**设 `TRUST_PROXY=1`（README 环境变量已记载），让 Express 按 `X-Forwarded-Proto`（及代理传递的 Host）识别原协议/主机。

## 本次处置

- 仅对手机测试用的 5174 服务重启加 `TRUST_PROXY=1`（保留 `APP_PASSPHRASE`、`HOST=127.0.0.1`、回环监听 + HTTPS 隧道；未改 5173/5176、未放宽 guard、未提交任何密钥）。
- 通过同一 Pinggy 链接实测（Playwright 经隧道）：`POST /api/teaching/choose` 用同源 Origin + `X-App-Passphrase` 返回 **400 校验错误**而非 403（同源已通过；空 body 触发“孩子月龄不正确”）；随后 fake-media Chromium 经隧道点“开始和芽芽对话”，约 **6.5s 进入“实时对话中”**、无 toast/console 错误。说明 Origin 修复有效。
- 真实手机页面需**刷新**重新加载配置/重新发起请求（旧页面已缓存的失败状态不会自愈）。

## 回归测试

`tests/securityHardening.test.mjs` 新增第 10 项：spawn `server/index.mjs`（`TRUST_PROXY=1`，随机端口）→ 以 `Host: yaya.example`、`Origin: https://yaya.example`、`X-Forwarded-Proto: https`、`X-Forwarded-For` 请求 `GET /api/config` 断言 **200**；同头但 `Origin: https://evil.example` 断言 **403**。证明放行可信反代同源的同时跨源仍拒绝。定向 `securityHardening` **10 pass**；Node **505 pass**（+1）；build 不变 **760.12KB**；CI 将跑全量。

## 边界（不夸大）

- **只在可信反代/隧道拓扑下设 `TRUST_PROXY=1`**；直连本机/局域网自签（5176）不需要且不应盲设；托管平台需按其代理头与既有 `isSameOriginRequest` 语义分别验证。`TRUST_PROXY=1` 只影响 Express 对直连上一跳的信任，不替代 `APP_PASSPHRASE`、限流、Origin/Host 校验。
- 本修复不把手机/平板真机验收记为通过：用户报告手机 403 与“平板没声音”；403 原因已定位并修复，但真实手机/平板上的麦克风/扬声器/摄像头、音频路由/静音/自动播放与 HTTPS 证书信任仍需用户实测确认；“平板没声音”尚未定位，可能涉及证书/媒体权限/静音/音量/路由，不能宣称已修。
- 隧道地址（Pinggy/localtunnel/localhost.run）是临时验收辅助，不是产品部署/受信任域名；自签 5176 仅局域网备用，手机可能因证书不受信限制媒体权限。真实可信 HTTPS/公网、平台限流、法务仍为 Gate 10 未验收项。
- V1.0 仍未通过发布门禁。

## 回滚

删除新增测试与 ADR 0041/文档说明；运行 5174 时去掉 `TRUST_PROXY=1` 即恢复原同源行为（隧道下会再次 403）。无生产代码/存储/依赖变更。
