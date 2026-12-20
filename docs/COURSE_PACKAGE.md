# 芽芽课程包格式（v1）

课程包是一份 UTF-8 JSON 文件，用来显式描述 **教材 → 单元 → 课 → 活动**，并由同一个课堂进度记录跨实时课、听词点图和引导共读推进。当前实现版本为 1。

在家长设置「教材与课程包」点击「下载示例课程包」可获得可导入的完整模板。导入只在本机浏览器校验和保存，不上传服务器，也不执行包里的代码。

同一区域还提供 **TXT / Markdown 文本导入 MVP**：按受控的 `# 单元`、`## 课`、`### 听一听`（或“实时对话”）、`### 听词点图` 与 `-` 列表格式，在浏览器内直接生成同格式的课程包草稿，经预览、权利确认后再走这里的安装校验。文本导入当前只生成 `live_dialogue` 和 `guided_words`，不支持 `guided_reading`、PDF/OCR、图片或音频；详细格式和边界见根目录 README 第 13 节与 `src/lib/textbookImport.ts`。

## 顶层字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 是 | 固定为 `yaya-course-package` |
| `version` | 是 | 固定为 `1` |
| `id` | 是 | 3–48 位小写字母/数字/连字符；不能占用内置 ID `yaya-starter-23-36` |
| `revision` | 是 | 1–100000 的整数；同一 `id` 再次导入时必须大于现有版本 |
| `title` | 是 | 显示给家长的名称 |
| `description` | 否 | 简短说明，最长 400 字符 |
| `language` | 是 | 目前固定为 `en-zh` |
| `ageMonths` | 是 | `{ "minMonths": 23, "maxMonths": 36 }`，须在 23–36 内且 min ≤ max |
| `license` | 是 | 课程包整体许可声明，见下 |
| `credits` | 否 | 第三方素材署名列表，最多 20 条；引用随包绘本页时必须含对应条目 |
| `units` | 是 | 1–16 个单元 |

## 许可和署名

`license`（以及每条 `credits` 的许可）只接受以下声明：

| `kind` | 标准 `url` | 额外要求 |
| --- | --- | --- |
| `project-owned` | 可为空 | `license.holder` 必填；`credits` 不接受该类型 |
| `cc-by-4.0` | `https://creativecommons.org/licenses/by/4.0/` | `attribution` 必填 |
| `cc-by-sa-4.0` | `https://creativecommons.org/licenses/by-sa/4.0/` | `attribution` 必填 |
| `cc0-1.0` | `https://creativecommons.org/publicdomain/zero/1.0/` | `attribution` 必填 |

许可对象字段：

```json
{
  "kind": "project-owned",
  "name": "项目方自有内容",
  "url": null,
  "attribution": "课程包作者自编。",
  "holder": "课程包作者",
  "source": "https://example.org/course"
}
```

`credits` 每项需要 `title`、`attribution`、`source`（HTTPS）、`license`（开放许可名或 kind）和标准 `licenseUrl`。当前允许引用的绘本来自项目随包的 Book Dash 四本书，引用某本书的页时 `credits` 必须有 `title` 或 `source` 对应、且许可/链接与随包清单一致。页脚仍显示原书署名、来源和许可链接。

**边界声明**：这些检查只验证声明字段、标准链接和内置资源引用的一致性。项目无法验证上传者是否真实拥有授权，也不会把“通过校验”视为法律许可意见。公开发布含第三方内容的课程包前，请人工核实授权范围。

## 单元、课与活动

```json
{
  "units": [
    {
      "id": "unit-example",
      "title": "生活启蒙示例",
      "ageMonths": { "minMonths": 25, "maxMonths": 27 },
      "lessons": [
        {
          "id": "lesson-example",
          "title": "第一课",
          "activities": [
            { "id": "live-example", "type": "live_dialogue", "title": "实时对话", "sentences": [] },
            { "id": "words-example", "type": "guided_words", "title": "听词点图", "targets": [] },
            { "id": "reading-example", "type": "guided_reading", "title": "共读", "prompts": [] }
          ]
        }
      ]
    }
  ]
}
```

### 通用 ID 和结构限制

- 单元、课、活动和实时句子的 ID 使用小写字母、数字、连字符，长度 2–80；单元 ID 全包唯一，课 ID 单元内唯一，活动 ID 课内唯一，句子 ID 活动内唯一。
- 单元可选 `ageMonths`，必须在包范围内；不声明则继承整个课程的年龄范围。课堂会按孩子实际月龄只选择覆盖该月龄的活动。
- 每个单元 1–8 课，每课 1–12 个活动；`units` 1–16 个。
- 未知字段会被忽略（不会进入规范化后的课程包）；任何未知活动类型、越界字段都会使整个课程包校验失败。

### 1. `live_dialogue`：实时对话句卡

```json
{
  "id": "live-example",
  "type": "live_dialogue",
  "title": "实时对话",
  "sentences": [
    { "id": "example-more-milk", "en": "More milk.", "zh": "再来点牛奶。" },
    { "id": "example-more-water", "en": "More water.", "zh": "再来点水。" }
  ]
}
```

- `sentences` 1–12 句；英文一句话 1–5 个词、仅英文字母/空格/常见标点，`zh` 必填。
- 实时开始只会取当前适龄、当前课的 `live_dialogue` 作为计划候选：已听句 + 每轮至多五个未听新句；候选之外由服务端拒绝。
- 每一句都至少完整播放过一次时，把该实时活动标为“已体验”；这仍不是掌握。没有 `live_dialogue` 的课程包不会悄悄回退内置课堂，而是明确提示改用其他模式。
- 服务端仍按孩子实际月龄再次检查问句与词数；被月龄规则过滤的句子当天不会出现。

### 2. `guided_words`：听词点图导学

```json
{
  "id": "words-example",
  "type": "guided_words",
  "title": "听词点图",
  "targets": [
    { "optionId": "milk", "modelEn": "More milk.", "modelZh": "再来点牛奶。" },
    { "optionId": "water", "modelEn": "More water.", "modelZh": "再来点水。" },
    { "optionId": "mouth", "modelEn": "Open wide.", "modelZh": "张开嘴。" }
  ]
}
```

- 3–6 个目标词，`optionId` 必须来自内置点图词库（当前 33 个带表情的词），同一活动不能重复。
- `modelEn` 1–5 个词，`modelZh` 必填。
- 每轮先听 `modelEn + Find the <词>!`，再点三张图。第一次错重述并提示，连续两次错揭示；提示后找到的目标词排到队尾，最多两轮。每个目标词都至少一次“当轮零错独立点中”才把活动标为完成，否则下次仍在同一课继续。

### 3. `guided_reading`：授权绘本引导共读

```json
{
  "id": "reading-example",
  "type": "guided_reading",
  "title": "引导共读：Baby Babble",
  "prompts": [
    {
      "bookSlug": "baby-babble",
      "pageIndex": 0,
      "promptEn": "Find the peas!",
      "promptZh": "找一找豌豆。",
      "choices": [
        { "id": "peas", "labelEn": "peas", "labelZh": "豌豆", "emoji": "🫛" },
        { "id": "milk", "labelEn": "milk", "labelZh": "牛奶", "emoji": "🥛" }
      ],
      "correctChoiceId": "peas"
    }
  ]
}
```

- 1–8 个任务，`bookSlug` + `pageIndex`（从 0 开始）必须指向随包授权绘本的已有页；同一活动不能重复同一页；`credits` 必须有这本书的署名与许可。
- `promptEn` 1–12 个英文词，`promptZh` 必填；`choices` 2–4 个，每个选项需要唯一 ID、`labelEn`、`labelZh`，可选 `emoji`（最长 12 字符），`correctChoiceId` 必须指向一个选项。
- 每页先朗读原书页文本，再朗读 `promptEn`，再等待点选；第一次错提示，两次错揭示并进入下一页。三个任务都走完则活动标为“已体验”，同时分别记录独立/提示后/揭示数量。自由翻读不加完成状态，只记 `exposure`。
- 目前不支持导入任意图片、整书 PDF、音频、脚本或远程资源；它只能为随包授权绘本页编写共读任务。

## 内置课程包

`createBuiltinCoursePackage()`（`src/lib/builtinCourse.ts`）在运行时生成 `yaya-starter-23-36` r1：

- 8 个自编主题单元，每单元 1 课，包含 1 个 `live_dialogue` 和 1 个 `guided_words`；
- 4 个绘本共读单元（Book Dash 四本，11 个任务），每单元 1 课、1 个 `guided_reading`；
- 总 12 单元、20 个活动；8 个原单元的 `ageMonths` 对应 23–25/25–27/27–30/30–36 四档，绘本共读覆盖 23–36；
- `credits` 完整来自随包绘本清单，许可为项目自编内容声明 + Book Dash 的 CC BY 4.0 署名。

## 导入后的校验与恢复

- `validateCoursePackage` 返回 `{ package, errors, warnings }`；有任一错误时整个包不安装，当前课程和已有进度不变。
- 课程库保存在 `yaya-course-library-v1`，不合法/重复/超出上限的旧数据在读取时过滤；损坏 JSON 回到空课程库并仍可用内置课程。
- 统一课堂进度在 `yaya-classroom-v1` 按 `packageId + revision` 隔离；切换到其他教材或版本不会覆盖之前包的进度。分账证据在 `yaya-evidence-v1`，备份可选包含课程库、课堂进度和证据。
- 所有校验实现和数值上限以 `src/lib/coursePackage.ts` 为准，测试见 `tests/coursePackage.test.mjs` 与 `tests/coursePackage.spec.ts`。
