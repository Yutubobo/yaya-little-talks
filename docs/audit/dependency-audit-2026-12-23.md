# V1.0 依赖与供应链只读审计（2026-12-23）

- 范围：本仓库 `package-lock.json` 对应的 npm 依赖树；不包含操作系统、浏览器、阿里云百炼服务端、npm registry 供应链或容器基础镜像。
- 方法（只读，不改 lockfile）：`npm audit --omit=dev --json`、`npm audit --json`、`npm ls --depth=0`。
- 结论：**运行时生产依赖（`--omit=dev`）0 条已知公告；完整依赖树（含本地部署/构建 CLI）16 条（1 critical / 4 high / 11 moderate），集中在 Netlify/Cloudflare 部署与构建工具链，不影响 V1.0 本机回环使用，但云/边缘部署前必须升级工具链并重审。**
- 该记录是**时间点快照**，不是持续 SCA、SBOM、签名/来源校验、渗透测试或法务结论；也不能代替真实设备/模型/HTTPS 验收。
- 独立复核：verifier35 发现 `netlify-cli` 的 `fixAvailable` 记录错误（实际为 13.0.0 的 major 降级建议），已改；终核“可提交（无阻断）”；代码 `7dd2624`，CI [run 89](https://github.com/Yutubobo/yaya-little-talks/actions/runs/51344239394) success。

## 1. 生产运行时依赖

```text
npm audit --omit=dev --json
→ metadata.vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }
→ metadata.dependencies: prod 112, dev 1080, optional 183, peer 0, peerOptional 0, total 1205
```

- 生产运行时依赖（Express、React、PDF.js、pg、dotenv、rate-limit、selfsigned、ts-fsrs 等）无已知 `npm audit` 公告。
- 这不等于“没有漏洞/没有供应链风险”：未做 SCA 以外的人工代码审计、SBOM、签名校验、渗透或运行时最小权限验证。

## 2. 完整依赖树（含 dev/部署 CLI）

```text
npm audit --json
→ { info: 0, low: 0, moderate: 11, high: 4, critical: 1, total: 16 }
```

直接依赖：
- `netlify-cli@27.20.1`：moderate（`range: >=13.0.1`；npm audit 当前给出的 `fixAvailable` 是 **`netlify-cli 13.0.0`（`isSemVerMajor: true`）**——这是低于当前 27.20.1 的 major **降级**建议，并非“升级到修复版”；不能直接照做，上云前需另行评估受支持版本/替代部署路径并重审；audit 建议可能随公告更新，记录为当日快照）
- `wrangler@4.169.0`：high（via `miniflare` → `ws`）

高层/严重条目（来自 audit 摘要）：
- `cross-spawn` **critical**（Windows 批处理命令注入/参数注入等）：由 Netlify CLI 等构建工具链传递引入。
- `miniflare` **high**（via `ws`）、`wrangler` **high**（via `miniflare`）。
- `ws` **high**（内存耗尽 DoS）、`tar` **high**（解包/符号链接绕过等）；其余为 moderate 传递依赖（`@netlify/*`、`archiver`、`glob`、`minimatch`、`readdir-glob` 等）。

## 3. 判定与处置

- V1.0 **本机回环 / 自托管 Express** 不使用 `wrangler`、`netlify-cli` 作为运行时；它们只用于部署/构建边缘函数与本地模拟。因此生产运行时 audit 为 0。
- 本轮**未升级** `netlify-cli`/`wrangler`：均为大版本/工具链升级，可能改变 Cloudflare/Netlify 函数测试与部署行为；云/边缘部署已明确暂缓到下月，避免在 V1.0 真机收尾前引入无关变更。升级前不得把“云/边缘部署”记为已验证。
- **上云/启用边缘部署前必须**：升级 `netlify-cli`/`wrangler` 至当前受支持版本、`npm audit`（含 dev）清零或逐条记录接受理由、重跑 Cloudflare/Netlify 函数与路由测试、记录 lockfile diff 与构建 hash。
- 未发现生产依赖的已知公告不等于完整供应链安全；未做 SBOM/构建来源证明/依赖混淆检查/密钥扫描以外的供应链红队。

## 4. 与发布门禁的关系

- 补充证据，不使 Gate 10（儿童数据与 API Key 安全）变为通过：Gate 10 仍缺真实 Cloudflare/Netlify/HTTPS/平台限流/代理头、法务/渗透、`/admin` 声音实验真实合规验收等。
- 建议发布清单 `v1.0-release-checklist.md` 第 10 项留存本命令结果；下一次依赖变更后重跑并更新日期。
