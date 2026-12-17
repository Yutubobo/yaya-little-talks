# RAG Architecture Rules

- 本项目采用“识物结果 → 检索 → 教学引导”三段式。
  - 识物模块只负责输出物体标签和置信度，不做教学决策。
  - 检索模块只负责返回候选引导句和元数据，不做对话状态判断。
  - 对话状态模块负责决定“用哪一句、要不要降级”，不直接访问词表。
- 运行时检索是纯 JS：词表与打分在 `shared/guideLibrary.mjs`，输入校验、脚手架状态和结果规范化在 `shared/guides.mjs`，Node 与 Netlify 两个入口共用，不依赖 Python、向量库或第三方包。
- `rag/` 目录只保留为离线工具（种子校验、向量预算），运行时不得引用；`functions/guideBridge.mjs` 默认不启用，仅离线/可选工具——它有调用方：`shared/guideProvider.mjs` 在 python 模式下通过动态 `import()` 加载它，运行时入口不静态引用。
- 运行时打分为确定性规则：物品别名精确命中 1.0、tags 命中 0.8、仅命中类别 0.5，低于 0.5 不返回。
- 词表按“物品 × 层级 × 类型”组织，覆盖 `COURSE_OBJECTS` 里的课程物品，每个物品 3-6 条；新增或修改条目必须通过 `validateGuideLibrary()`：id 唯一、物品在课程词表内、英文句长按 level 限制（level 1 为 1-3 词、level 2 ≤5 词、level 3 ≤8 词）、level 1-2 不允许需要孩子作答的 wh- 问句、比较/想象/感受类只能出现在 level 3、zh_anchor 非空。
- 默认不按句型过滤，难度只由 level 决定；`rag/data/seed.jsonl` 必须与运行时词表保持一致（测试会校验）。
- 所有对外接口必须包含输入校验和超时处理；检索失败时返回空列表，不抛异常阻塞主对话流。
- `/api/guides` 响应结构固定为 `{ entries, scores, scaffold? }`，前端解析逻辑不随检索实现变化。
