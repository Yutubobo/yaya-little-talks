# ADR 0040：修复 `npm run dev:https` 自签证书未 await（selfsigned v5 异步 API）

- 状态：Accepted（documented 本机 HTTPS 调试路径修复；不替代受信任 HTTPS/手机真机验收）
- 日期：2026-12-23
- 基线：`b571360`（workspace exact-domain/realtime 证据）
- 相关：`server/index.mjs`、`tests/securityHardening.test.mjs`、`package.json`（`dev:https`）

## 背景与问题

为手机/真机 HTTPS 调试启动 `node server/index.mjs --https` 时发现：进程打印“芽芽已启动：https://localhost:5180”，但 `curl -k https://127.0.0.1:5180/api/config` 立即 TLS 失败（exit 35）。原因：升级后的 `selfsigned@5.5.0` 的 `generate()` 返回 Promise；`server/index.mjs` 仍按旧版同步 API 写 `const pems = selfsigned.generate(...); key = pems.private; cert = pems.cert;`，实际 key/cert 为 undefined，HTTPS server 无法完成握手。**`npm run dev:https`（README 记载的本机 HTTPS 调试入口）当时不可用**；设置 `HTTPS_KEY_FILE`/`HTTPS_CERT_FILE` 的路径不受影响。

## 决策

- `server/index.mjs`：生成默认自签证书改为 `const pems = await selfsigned.generate(...)`（模块顶层 await 已用于 Vite server 导入，语法/运行时允许）。
- 自签证书仍仅 CN `localhost` + SAN `localhost`/`127.0.0.1`，30 天、2048-bit；**仅本机回环开发调试**。手机/局域网仍需带局域网 IP/SAN 的证书 + 非回环 `HOST` + `APP_PASSPHRASE`（或受信任 HTTPS 托管/隧道）；自签证书在手机上仍会告警/可能限制媒体权限。
- 测试：`tests/securityHardening.test.mjs` 新增 1 项：spawn `server/index.mjs --https`（本机随机端口），用 `node:https` `rejectUnauthorized:false` 轮询 `/api/config`，断言 HTTP 200、`configured:false`、输出出现 `芽芽已启动：https://localhost:`、无 selfsigned/证书错误；子进程清理。覆盖的是“自签证书可握手且页面 API 可用”，不是浏览器信任链/手机验收。

## 验证与边界

- 定向 `securityHardening.test` **9 pass**；Node **504 pass**（+1）；build 不变 **760.12KB**（`index-C5ydspi4.js` 760,116B；`server/` 不在 Vite 产物）；CI [run 92](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51353310398) success（全量 Playwright **147** + Node 504）。
- 独立复核：verifier35 指出 D 记录 `securityHardening` 计数残留 8、README/known 增量括号漏 security +1、新测试 env 未显式清 HTTPS_KEY_FILE/CERT_FILE；已修（9、`security  +1`、`HTTPS_KEY_FILE:''/HTTPS_CERT_FILE:''` 强制默认自签分支）；终核“可提交（无阻断）”；代码 `0e4caa3` / CI run 92 success。
- 不改变：HTTPS_KEY_FILE/HTTPS_CERT_FILE 读取、强制口令/绑定策略、CSP、真实 trusted HTTPS 要求；不把自签证书或手机隧道链接写成真机通过。
- 该修复不使 Gate 6/7/10 通过：真实手机麦克风/扬声器/摄像头、受信任 HTTPS/公网、平台限流、法务仍未验收；V1.0 仍是未通过发布门禁的 RC。
- 独立复核/提交/CI 待记。

## 回滚

去掉 `await`、删除新增测试、移除 ADR 0040 与文档计数即可；无存储/接口/依赖版本变更。
