# ADR 0045：导入 JSON 深层嵌套前置防护（64 层）——关闭“深层 JSON”残余

- 状态：Accepted（本机导入复杂度边界；不是通用安全扫描）
- 日期：2026-12-23 晚
- 基线：`06032fc`（识物自动重试）
- 相关：`src/lib/jsonDepth.ts`、`src/lib/coursePackage.ts`、`src/lib/backup.ts`、`tests/coursePackage.test.mjs`、`tests/backup.test.mjs`

## 背景

ADR 0039 已加课程包 2MB / 备份 16MB 大小上限，但 `JSON.parse` 与随后递归校验没有嵌套深度防护：2MB/16MB 内可以构造数万层数组/对象，可能导致解析/递归校验卡顿或栈溢出（本机家长导入路径，非远程攻击面，但属于 V1.0 已知输入边界残余）。

## 决策

- 新增 `src/lib/jsonDepth.ts`：`JSON_MAX_NESTING_DEPTH = 64`；`jsonDepthWithinLimit(text, maxDepth)` 对 JSON 文本做一次线性扫描，仅统计结构括号 `{}`/`[]` 的嵌套（正确处理字符串与 `\"` 转义；字符串里的括号不计入）；不负责语法校验（仍由 `JSON.parse` 报错）。
- **App.importCourseFile（生产 UI 课程包导入路径）**：在 `file.size` 检查后、`JSON.parse` 前调用 `jsonDepthWithinLimit`；超 64 层 toast `导入失败：课程包 JSON 嵌套过深（最多 64 层）。`、当前教材不变（UI 测试上传 50000 层 JSON 断言）。
- `parseCoursePackage`（库级 API，App 不调用）：在 2MB 大小检查之后、`JSON.parse`/递归 `validateCoursePackage` 之前检查；超 64 层返回 `package:null`、error `课程包 JSON 嵌套过深（最多 64 层）。`，不改课程库。
- `importAll`（备份导入）：在 `JSON.parse`/递归 `validateBackup` 之前检查；超 64 层抛 `备份 JSON 嵌套过深（最多 64 层），导入已取消。`，不写 storage。
- 已有大小上限、JSON 语法错误、schema 校验、导入前活动收尾/回滚行为不变；只覆盖字符串入口（已解析对象入口仍需调用方自行保证结构，同本机信任边界；App UI 课程包与备份路径均已覆盖）。
- 测试：`coursePackage.test` 新增 50000 层数组拒绝 + 70 层拒绝 + 字符串中 `{` 不计嵌套；`backup.test` 新增 50000 层数组在 parse/递归前拒绝且 storage 快照不变 + 字符串括号不计；`coursePackage.spec` 现有导入流程加 50000 层 UI 上传断言（toast/当前教材不变）；Node **511 pass**（+2）；build **761.83KB**（`index-BYMVwC_U.js` 761,827B）；定向 UI 10 passed；全量 149 为上一轮/CI 将跑。

## 边界（不夸大）

- **仅解决“深层 JSON”**：PDF 压缩炸弹/PDF.js 解析资源与时间上限仍未解决（继续在已知限制）；没有全局 JSON 解析器替换、没有 schema 递归深度统一上限、没有恶意文件红队或服务端上传隔离。
- 64 层为常量，不暴露 UI 配置；正常课程包/备份层级远低于该值；拒绝错误提示是通用文案（不记录深层内容）。
- 本机导入路径（家长主动选择文件），不是公网上传安全边界；不改变 CSP/口令/限流。
- 不改变 V1.0 发布门禁：真实设备、真实音频、可信 HTTPS/公网、平台限流、法务仍待验收；V1.0 仍未通过正式发布门禁。

- 独立复核：verifier35 指出 `App.importCourseFile` 实际路径未接入（P1）及若干历史计数/构建标签错配；已补 App 路径 guard + `coursePackage.spec` UI 50000 层上传断言、恢复历史 era、重构建为 `index-BYMVwC_U.js` 761,827B；终核“可提交（无阻断）”。代码 `cef663c` / CI run 99 success（全量 149）。

## 回滚

删除 `jsonDepth.ts`、两处调用与两条测试/ADR/文档即可；无存储/接口迁移。
