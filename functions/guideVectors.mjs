import { readFileSync } from 'node:fs';

// 向量文件由 rag/build_vectors.py 离线生成后提交；缺失或读不出来时返回 null，检索退回关键词匹配。
export function loadGuideVectors() {
  try {
    return JSON.parse(readFileSync(new URL('../shared/guideVectors.json', import.meta.url), 'utf8'));
  } catch {
    return null;
  }
}
