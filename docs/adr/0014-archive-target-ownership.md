# ADR 0014：D-4a——document/asset 删除目标的服务端归属解析

- 状态：Accepted（纯接口 + 内存解析器 + 删除编排强制；**无真实 DB 查询适配器**）
- 日期：2026-12-22
- 基线：`fe9453d`
- 前置：ADR 0013（D-3 生命周期）
- 续篇：ADR 0015（D-4b 通过可选迁移 `0003_archive_ownership.sql` 为 document/asset 增补 `student_id` 列与 SQL 解析器；基础 0001 仍无该列，未回填/未部署）

## 背景

`verifier15` 在 D-3 复验时指出：`document`/`asset` 删除目标的 `studentId` 是调用方声明，`authorizeDeletion` 只检查声明是否在 actor 白名单，无法核对 target 真实归属；受限 parent 可借白名单学生 ID 删除别的学生的资产/文档（probe6）。D-3 已在 ADR 写明“D-4 API 前必须由服务端解析归属”。本轮把该前提落成**编排层强制**：无服务端归属解析器不能删除 document/asset，声明与真实归属不一致必须拒绝，直接调用 `authorizeDeletion` 也不能绕过。

## 决策

1. **归属解析接口**（`archiveOwnership.ts`）：
   - `ArchiveOwnershipResolver.resolve({familyId,targetType:'document'|'asset',targetId}) → Promise<{familyId,targetType,targetId,studentId:string|null}|null>`。
   - `studentId=null` 表示家庭级资源（无单一学生归属）；`createMemoryArchiveOwnershipResolver(records)` 为测试/本地模拟实现：校验记录合法、重复记录拒绝、resolve 返回副本/`null`。
   - `resolveOwnedDeletionTarget(resolver, target)`：无 resolver → `ARCHIVE_INVALID_EVENT`；解析为空/不匹配 → `ARCHIVE_INVALID_EVENT`；`target.studentId`（声明）与真实 `studentId` 不一致 → `ARCHIVE_INVALID_EVENT`（**绝不信任自报**）。
2. **删除编排强制**（`archiveDeletion.ts`）：
   - `createDeletionJob` 对 `document`/`asset` **必须传 `ownership`**（即使 admin）；先做家庭级 `delete` 资格校验，再解析归属——无资格者不触发解析/不泄露目标存在性。
   - 解析出的 `studentId !== null`：actor 必须通过 `actorCan(actor,{familyId,studentId},'delete')`；否则与“目标不存在”同一 `ARCHIVE_INVALID_EVENT`（避免受限家长枚举其他学生资源）。通过后回填 `target.studentId` 为**服务端解析值**写入 manifest。
   - 解析出的 `studentId === null`：仅 `family_admin`/service；parent 得到与“归属其他学生/不存在”相同的 `ARCHIVE_INVALID_EVENT`（防止按错误码枚举资源存在性/归属类型；仅 admin/service 能成功）。
   - resolver 返回的 `ownership.studentId` 必须是 `null` 或合法 `isArchiveId`；自定义 resolver 返回 `undefined`/缺字段视为归属无效并 `ARCHIVE_INVALID_EVENT`（不能把 `undefined` 当成 owner=null 放宽给 parent）。
   - `authorizeDeletion` 不再接受 document/asset（直接调用一律 `ARCHIVE_INVALID_EVENT`）；它们只能走 `createDeletionJob` + resolver，关闭 D-3 probe 的直接旁路。
   - `revokeConsentAndPurge` 新增可选 `ownership` 并透传给 follow-up `createDeletionJob`；media consent 的 asset target 必须按真实归属校验（consent studentId 自动补充仍会与解析值比对，不一致即拒绝）。
3. **D-1 Schema 现状限制（必须诚实披露）**：当前 `docs/backend/0001_cloud_archive.sql` 的 `textbook_documents` 与 `content_assets` 只有 `family_id`/`document_id`，**没有 `student_id` 归属列**（D-4b 通过**可选** `0003_archive_ownership.sql` 增补，见 ADR 0015；未回填/未部署）。真实 DB 归属适配器若不新增/推导归属关系，只能返回 `studentId:null` → 按本决策仅 admin/service 可删除 document/asset，且 **有学生归属的 media consent follow-up 会因撤销层自动补的 consent.studentId 与 owner=null 不一致而被拒绝（parent 与 admin 都失败，进入 errors/不伪造完成）**；只有直接以**无 studentId 声明**的 document/asset target 由 admin/service 删除才可成功，或由 Worker/带归属解析的适配器处理。不能声称已实现按学生归属的真实 DB 查询。本轮只提供接口 + 内存解析器 + 编排强制；D-4 需要：
   - 为 document/asset 增加可验证的学生归属（schema 新增列/关联表，或从来源/consent 关系确定）后，实现 DB 版 resolver；
   - API/Worker 用 DB 查询结果构造 resolver，绝不把请求体 `studentId` 直接传给 resolver/删除任务；
   - 对 D-1 现有 family 级资源，D-4 先保持 admin/service 清理策略并在文档/UI 说明。
4. **不做（D-4a 本身）**：无真实 SQL 归属查询、无 API、无 schema 变更（**D-4b 另以可选 0003 增补列与 SQL resolver，见 ADR 0015**）、无 UI/App 接入；归属表只存在内存中；不改变 D-3 的审计/恢复/清理语义。

## 边界

- 内存 resolver 仅测试用；没有生产归属数据源。
- `document/asset` 现在**必须**有 resolver；没有 resolver 的旧调用（含测试替身/未来 API 未接线时）一律拒绝——这是一项有意的破坏性收紧；D-3 内存测试已同步更新。
- D-1 现有 schema 无学生归属列；真实适配器需 schema/归属推导，当前只能 admin/service 删无声明 document/asset；有学生归属的 media-consent follow-up（无论 parent 还是 admin）在 owner=null 时都会因 consent.studentId 自动补充与真实归属不一致而失败并进入 `errors`（不伪造完成）；要支持需 D-4 resolver 返回 consent 学生归属或调整 schema/策略。
- 不解决 `student` 删除目标的白名单存在性 oracle（该项沿用 D-3 语义，未在 verifier15 中列为阻断）；`install`/`targetId` 其他类型（family/student/consent）不走 resolver。
- 归属 resolver 抛错会被 `createDeletionJob` 向上传播（不吞）；生产 API 需映射为安全错误。无缓存/一致性校验。
- `consent` target 仍仅 admin/service；撤销授权边界沿用 D-3。

## 验证

- `tests/archiveOwnership.test.mjs` 1 项：resolver 记录校验/重复拒/未知 null/缺 resolver/归属缺失/声明不一致/受限 parent 越权/归属回填/自定义 resolver 返回 undefined 防绕过/家庭级 owner=null 仅 admin-service（其他身份统一 INVALID_EVENT）/直接 `authorizeDeletion` document/asset 旁路拒绝。
- `tests/archiveLifecycle.test.mjs` 4 项更新：document/asset 测试传 resolver；新增“自报 a1 删 a2 资产拒绝”“缺 resolver 即使 admin 拒绝”“无归属家庭资产 parent 拒绝/admin 允许”“consent follow-up 传 ownership”；其余删除/导出/撤销行为不变。
- Node 446（445+1）、Playwright 98（无 UI 改动）、build 主 JS 约 708KB。独立复核（`verifier16`）**无阻断、安全目标达成**；建议已修：resolver 返回 `studentId:undefined`/缺字段的 shape 校验（防被当 owner=null 放宽给 restricted parent，+测试）、document/asset 受限身份拒绝码/文案统一为 `ARCHIVE_INVALID_EVENT`「不存在或无权访问」（owner=null 也统一，减少存在性/归属枚举）；文档澄清 owner=null 下 admin 的 student-consent follow-up 也会因 enrichment 失败。残留的 D-1 schema 无 student_id 列限制已披露。
