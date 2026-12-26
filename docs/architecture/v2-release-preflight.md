# Phase 6 切片 B：发布前预检与回滚手册（本地静态证据）

> 2026-12-25。**不是发布完成或远端 CI 验收。** 在没有部署/远端运行权限的环境里，先把可自动验证的发布前提与回滚步骤固化成脚本、测试和手册。

## 新增

- `shared/v2ReleasePreflight.mjs#evaluateV2ReleasePreflight`：纯函数评估本地证据：所有 `V2_FEATURE_FLAGS` 默认关闭且环境变量命名合法；`package.json` 含 `test/build/test:ui`；CI workflow 含 `npm ci/npm test/npm run build/npm run test:ui` 与 Node 24；有 lockfile；架构/ADR 文档存在；回滚手册明确相关开关、关闭+重启步骤及 V1 `/api/talk` 保留。返回逐项 checks、失败项与**限制声明**（不证明远端 CI、真实 Provider、GPU/真机验收）。
- `scripts/v2ReleasePreflight.mjs`：读取仓库证据并运行同一纯函数，输出 JSON，非全通过退出 1；不联网、不部署、不写用户数据。命令：`node scripts/v2ReleasePreflight.mjs`。
- [发布预检与回滚手册](../releases/v2-release-rollback.md)：列出所有默认关闭 flag、发布前本地检查、回滚触发条件、先关 flag 并重启→验证 `/api/config`/V1 主链路→必要时回退代码/演练恢复→记录事件的步骤；明确回滚不删除本机数据，禁用 V2 不撤销已导出的明文备份；策略执行、视觉选项活动与原创故事/角色扮演仅作用于 Tutor V2 演练回合，家长报告 2.0 只是既有证据的文字线索摘要（不是发音评分），歌曲仍是只读元数据不等于 V1 实时策略或演唱上线。
- `tests/v2ReleasePreflight.test.mjs` **3/3**：真实仓库证据通过且保留非声明；缺 CI 步骤/default-on flag/缺文档/缺回滚 fail-closed；临时最小仓库 collector 可离线读取且不写生产路径。

## 未做/边界

- 不能验证 GitHub Actions 远端真的跑过、真实百炼 Provider Usage/延迟/成本、GPU/显存、RAG/首响应延迟、真实手机/HTTPS、多实例/流量切换、自动部署或真实回滚耗时演练。`v2ReleasePreflight` 只做本地静态证据检查。
- 回滚手册是操作文档，不是自动回滚器；没有蓝绿/金丝雀开关服务、远端配置中心、活动流量百分比控制或监控告警接线。发布是否可执行需另行人工批准和真实运行证据。
- 仍没有真实用户验收，Phase 5/6 其余项未完成；所有 V2 能力保持默认关闭。
