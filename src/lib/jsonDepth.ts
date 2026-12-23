/**
 * 导入前置防护（ADR 0045）：在 JSON.parse 与递归校验之前，用一次线性扫描拒绝过深的嵌套。
 * 目标：避免 2MB 课程包 / 16MB 备份里的超深数组/对象在解析/递归校验时造成栈溢出或长时间卡死。
 * 这是复杂度边界，不是通用安全扫描；仍受文件大小上限与本机导入路径约束。
 */
export const JSON_MAX_NESTING_DEPTH = 64;

/** 只扫描 JSON 结构括号（忽略字符串与转义）；不验证 JSON 语法，语法错误仍由 JSON.parse 处理。 */
export function jsonDepthWithinLimit(text: string, maxDepth = JSON_MAX_NESTING_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === '{' || char === '[') {
      depth += 1;
      if (depth > maxDepth) return false;
    } else if (char === '}' || char === ']') {
      if (depth > 0) depth -= 1;
    }
  }
  return true;
}
