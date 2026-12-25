import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Brain, RefreshCw } from 'lucide-react';
import type {
  LearnerMemory,
  LearnerMemoryStatus,
  LearnerMemoryType,
} from '../../shared/contracts/memory.ts';
import {
  LEARNER_MEMORY_TYPES,
} from '../../shared/contracts/memory.ts';
import type {
  MemoryListStatus,
  MemoryV2ExportEnvelope,
  MemoryRecallResponse,
  MemoryV2Summary,
} from '../../shared/memoryV2.ts';
import { MEMORY_V2_MAX_BACKUP_BYTES } from '../../shared/memoryV2.ts';
import {
  MemoryV2ApiError,
  clearLearnerMemory,
  deleteMemory,
  describeCandidateOutcome,
  exportMemoryBackup,
  fetchMemoryItems,
  fetchMemorySummary,
  importMemoryBackup,
  recallMemory,
  setMemoryDisabledTypes,
  submitMemoryCandidates,
  updateMemory,
} from '../lib/memoryV2Client';

const TYPE_LABEL: Record<LearnerMemoryType, string> = {
  profile: '画像偏好',
  episodic: '学习事件',
  semantic: '语义记忆',
  procedural: '教学策略',
};

const TYPE_HINT: Record<LearnerMemoryType, string> = {
  profile: '稳定偏好与教学设置',
  episodic: '发生过的一次学习事件',
  semantic: '经确认的陈述，不是掌握成绩',
  procedural: '可能有效的教学方法',
};

const STATUS_LABEL: Record<LearnerMemoryStatus, string> = {
  candidate: '待家长确认',
  confirmed: '已确认，可被召回',
  superseded: '已被新版本取代，不参与召回',
  deleted: '已删除',
};

type MemoryItem = LearnerMemory & { sourceKind?: string; version?: number };

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function parseUnit(value: string): number {
  return Number(value);
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function MemoryV2Panel({ open }: { open: boolean }) {
  const [summary, setSummary] = useState<MemoryV2Summary | null>(null);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [typeFilter, setTypeFilter] = useState<LearnerMemoryType | ''>('');
  const [statusFilter, setStatusFilter] = useState<MemoryListStatus>('active');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [addType, setAddType] = useState<LearnerMemoryType>('profile');
  const [addContent, setAddContent] = useState('');
  const [addConfidence, setAddConfidence] = useState('0.8');
  const [addImportance, setAddImportance] = useState('0.6');
  const [editId, setEditId] = useState<string | null>(null);
  const [editType, setEditType] = useState<LearnerMemoryType>('profile');
  const [editContent, setEditContent] = useState('');
  const [editConfidence, setEditConfidence] = useState('0.8');
  const [editImportance, setEditImportance] = useState('0.6');
  const [conflictForId, setConflictForId] = useState<string | null>(null);
  const [recallQuery, setRecallQuery] = useState('');
  const [recallResult, setRecallResult] = useState<MemoryRecallResponse | null>(null);

  const refresh = useCallback(async (showLoading: boolean, signal?: AbortSignal) => {
    if (showLoading) setLoading(true);
    else setRefreshing(true);
    try {
      const [nextSummary, nextList] = await Promise.all([
        fetchMemorySummary(undefined, signal),
        fetchMemoryItems({ type: typeFilter, status: statusFilter }, signal),
      ]);
      if (signal?.aborted) return;
      setSummary(nextSummary);
      setItems(nextList.items);
      setLoadError('');
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError(messageOf(error, '无法读取长期记忆。'));
    } finally {
      if (!signal?.aborted) {
        if (showLoading) setLoading(false);
        else setRefreshing(false);
      }
    }
  }, [typeFilter, statusFilter]);

  useEffect(() => {
    if (!open) return;
    setActionError('');
    setNotice('');
    setConflictForId(null);
    setRecallResult(null);
    const controller = new AbortController();
    void refresh(true, controller.signal);
    return () => controller.abort();
  }, [open, refresh]);

  const clearTransient = () => {
    setActionError('');
    setNotice('');
  };

  const toggleDisabled = async (type: LearnerMemoryType, checked: boolean) => {
    if (!summary) return;
    const previous = summary.disabledTypes;
    const next = LEARNER_MEMORY_TYPES.filter((item) => (
      item === type ? checked : summary.disabledTypes.includes(item)
    ));
    setSummary((current) => (current ? { ...current, disabledTypes: next } : current));
    setBusy(true);
    clearTransient();
    try {
      const result = await setMemoryDisabledTypes(next);
      setSummary((current) => (current ? { ...current, disabledTypes: result.disabledTypes } : current));
      setRecallResult(null);
      setNotice(checked
        ? `已关闭${TYPE_LABEL[type]}：之后不会写入或召回这类记忆；历史记录仍可由家长查看、编辑或删除。`
        : `已重新开启${TYPE_LABEL[type]}。`);
      await refresh(false);
    } catch (error) {
      setSummary((current) => (current ? { ...current, disabledTypes: previous } : current));
      setActionError(messageOf(error, '无法更新记忆类型开关。'));
    } finally {
      setBusy(false);
    }
  };

  const addCandidate = async (event: FormEvent) => {
    event.preventDefault();
    const content = addContent.trim();
    if (!content) {
      setActionError('请输入要记住的内容。');
      return;
    }
    setBusy(true);
    clearTransient();
    try {
      const result = await submitMemoryCandidates([{
        type: addType,
        content,
        confidence: parseUnit(addConfidence),
        importance: parseUnit(addImportance),
      }]);
      const outcome = result.outcomes[0];
      if (outcome) {
        setNotice(describeCandidateOutcome(outcome));
        if (outcome.outcome === 'conflict' && outcome.memoryId) setConflictForId(outcome.memoryId);
        if (outcome.outcome === 'created' || outcome.outcome === 'merged' || outcome.outcome === 'conflict') {
          setAddContent('');
        }
      }
      await refresh(false);
    } catch (error) {
      setActionError(messageOf(error, '无法保存候选记忆。'));
    } finally {
      setBusy(false);
    }
  };

  const confirmItem = async (item: MemoryItem, resolveConflict = false) => {
    setBusy(true);
    clearTransient();
    try {
      await updateMemory(item.id, {
        status: 'confirmed',
        ...(resolveConflict ? { resolveConflict: true } : {}),
      });
      setConflictForId(null);
      setRecallResult(null);
      setNotice(resolveConflict
        ? '已确认新记忆并取代冲突的旧版本；旧版本保留在“已被取代”记录中，不再参与召回。'
        : '已由家长确认；这条记忆现在才会参与相关的有界召回。');
      await refresh(false);
    } catch (error) {
      if (error instanceof MemoryV2ApiError && error.code === 'memory_conflict') {
        setConflictForId(item.id);
        setActionError('这条记忆与已有记忆冲突。请先核对两条内容，再选择“确认并替代冲突项”或删除/编辑。');
      } else {
        setActionError(messageOf(error, '无法确认这条记忆。'));
      }
    } finally {
      setBusy(false);
    }
  };

  const beginEdit = (item: MemoryItem) => {
    clearTransient();
    setConflictForId(null);
    setEditId(item.id);
    setEditType(item.type);
    setEditContent(item.content);
    setEditConfidence(String(item.confidence));
    setEditImportance(String(item.importance));
  };

  const saveEdit = async (item: MemoryItem) => {
    setBusy(true);
    clearTransient();
    try {
      await updateMemory(item.id, {
        type: editType,
        content: editContent,
        confidence: parseUnit(editConfidence),
        importance: parseUnit(editImportance),
      });
      setEditId(null);
      setRecallResult(null);
      setNotice('已保存记忆修改；原始来源与版本历史保留，Mastery 不受编辑影响。');
      await refresh(false);
    } catch (error) {
      setActionError(messageOf(error, '无法保存记忆修改。'));
    } finally {
      setBusy(false);
    }
  };

  const deleteItem = async (item: MemoryItem) => {
    if (!window.confirm('确定删除这条长期记忆吗？删除后立即从查看列表与召回中消失，此操作无法撤销。')) return;
    setBusy(true);
    clearTransient();
    try {
      const result = await deleteMemory(item.id);
      if (editId === item.id) setEditId(null);
      if (conflictForId === item.id) setConflictForId(null);
      setRecallResult(null);
      const walNote = result.privacyCompaction?.walCheckpointBefore === 'truncated'
        ? 'SQLite 已截断 WAL；清空学习者时还会执行整库 VACUUM。'
        : 'SQLite WAL 清理未完成或数据库正忙；重启并停止其他读取后可重试删除。';
      setNotice(`已永久删除这条记忆及其版本、来源链接和召回访问记录。${walNote}`);
      await refresh(false);
    } catch (error) {
      setActionError(messageOf(error, '无法删除这条记忆。'));
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    if (!window.confirm('确定清空这位学习者的全部长期记忆吗？包括候选、版本、来源链接与召回日志，此操作无法撤销。')) return;
    setBusy(true);
    clearTransient();
    try {
      const result = await clearLearnerMemory();
      setEditId(null);
      setConflictForId(null);
      setRecallResult(null);
      const storageNote = result.privacyCompaction?.vacuumed && result.privacyCompaction.walCheckpointAfter === 'truncated'
        ? '已截断 SQLite WAL 并执行 VACUUM。'
        : 'SQLite 空间清理未完全完成（可能正忙）；这不影响逻辑删除，停止其他读取后可重试清空。';
      setNotice(`已清空长期记忆：删除 ${result.deletedMemories} 条记忆、${result.deletedVersions} 个版本、${result.deletedAccessEvents} 条访问记录。${storageNote}`);
      await refresh(false);
    } catch (error) {
      setActionError(messageOf(error, '无法清空长期记忆。'));
    } finally {
      setBusy(false);
    }
  };

  const runRecall = async (event: FormEvent) => {
    event.preventDefault();
    const query = recallQuery.trim();
    if (!query) return;
    setBusy(true);
    clearTransient();
    try {
      setRecallResult(await recallMemory(query, { limit: 5 }));
    } catch (error) {
      setActionError(messageOf(error, '无法测试记忆召回。'));
    } finally {
      setBusy(false);
    }
  };

  const exportBackup = async () => {
    setBusy(true);
    clearTransient();
    try {
      const backup = await exportMemoryBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const date = backup.exportedAt.slice(0, 10) || 'backup';
      const safeLearnerId = backup.data.learnerId.replace(/[^A-Za-z0-9._-]/g, '_');
      link.href = url;
      link.download = `yaya-memory-${safeLearnerId}-${date}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已导出 ${backup.counts.memories} 条记忆、${backup.counts.versions} 个版本、${backup.counts.links} 条来源链接和 ${backup.counts.accessEvents} 条访问记录。备份为明文 JSON，请妥善保管。`);
    } catch (error) {
      setActionError(messageOf(error, '无法导出长期记忆备份。'));
    } finally {
      setBusy(false);
    }
  };

  const restoreBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setActionError('');
    setNotice('');
    if (file.size > MEMORY_V2_MAX_BACKUP_BYTES) {
      setActionError('备份文件超过 1MB 上限，未读取也未恢复。');
      return;
    }
    setBusy(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        setActionError('备份文件不是有效的 JSON，未恢复任何长期记忆。');
        return;
      }
      if (!window.confirm('恢复备份将替换这位学习者的全部长期记忆（候选、已确认、已取代记录、版本、来源链接、类型开关与访问记录），不影响其他学习者、知识库、LearningEvidence/Mastery 或 V1 本机备份。确定继续吗？')) return;
      const result = await importMemoryBackup(parsed as MemoryV2ExportEnvelope);
      setEditId(null);
      setConflictForId(null);
      setRecallResult(null);
      setNotice(`已从长期记忆备份恢复：替换为 ${result.counts.memories} 条记忆、${result.counts.versions} 个版本、${result.counts.links} 条来源链接和 ${result.counts.accessEvents} 条访问记录。`);
      await refresh(false);
    } catch (error) {
      setActionError(messageOf(error, '无法从这份长期记忆备份恢复；现有数据未改变。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section memory-v2-section" aria-label="长期记忆 2.0" data-testid="memory-v2-panel">
      <div className="setting-title-row">
        <div>
          <h3><Brain size={16} /> 长期记忆 2.0（家长控制）</h3>
          <p>自研本地 SQLite 结构化记忆：候选先由家长确认，才会参与有限、相关的召回。<strong>不保存儿童原话、转写、音频或视频；不写入或替代 LearningEvidence/Mastery。</strong></p>
        </div>
        <button
          type="button"
          className="preview-button memory-v2-refresh"
          onClick={() => { clearTransient(); void refresh(true); }}
          disabled={loading || refreshing || busy}
          aria-label="刷新长期记忆"
        >
          <RefreshCw size={14} />刷新
        </button>
      </div>

      {loading && !summary && <p className="obsidian-muted" role="status">正在读取本地长期记忆…</p>}
      {loadError && (
        <div className="memory-v2-error" role="alert" data-testid="memory-v2-error">
          <span>{loadError}</span>
          <button type="button" onClick={() => { void refresh(true); }}>重试</button>
        </div>
      )}
      {notice && <div className="memory-v2-notice" role="status" data-testid="memory-v2-notice">{notice}</div>}
      {actionError && <div className="memory-v2-error" role="alert" data-testid="memory-v2-error">{actionError}</div>}

      {summary && (
        <>
          <div className="memory-v2-summary" data-testid="memory-v2-summary" aria-label="长期记忆数量">
            <span><small>已确认 · 可召回</small><strong>{summary.confirmed}</strong></span>
            <span><small>待家长确认</small><strong>{summary.candidates}</strong></span>
            <span><small>已被取代 · 保留版本</small><strong>{summary.superseded}</strong></span>
            <span><small>当前有效合计</small><strong>{summary.active}</strong></span>
          </div>

          <div className="memory-v2-type-grid" aria-label="关闭某类长期记忆">
            {LEARNER_MEMORY_TYPES.map((type) => {
              const disabled = summary.disabledTypes.includes(type);
              return (
                <div className="memory-v2-type-toggle" key={type}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`关闭${TYPE_LABEL[type]}`}
                      data-testid={`memory-v2-disable-${type}`}
                      checked={disabled}
                      disabled={busy}
                      onChange={(event) => { void toggleDisabled(type, event.target.checked); }}
                    />
                    关闭{TYPE_LABEL[type]}
                  </label>
                  <small>{TYPE_HINT[type]} · 已确认 {summary.confirmedByType[type]}</small>
                </div>
              );
            })}
          </div>
          {summary.disabledTypes.length > 0 && (
            <p className="memory-v2-muted">已关闭：{summary.disabledTypes.map((type) => TYPE_LABEL[type]).join('、')}。关闭的类型不会写入新候选，也不会参与任何召回；历史记录仍可由家长查看、编辑或删除。</p>
          )}

          <form className="memory-v2-add" onSubmit={addCandidate}>
            <strong>添加家长记忆</strong>
            <p>仅记录稳定的教学偏好、学习事件或经确认的陈述；新内容先进入“待确认”，不会自动召回，也不会把曝光或猜测当掌握。</p>
            <div className="memory-v2-add-row">
              <label>
                类型
                <select
                  aria-label="新记忆类型"
                  data-testid="memory-v2-add-type"
                  value={addType}
                  onChange={(event) => setAddType(event.target.value as LearnerMemoryType)}
                  disabled={busy}
                >
                  {LEARNER_MEMORY_TYPES.map((type) => <option key={type} value={type}>{TYPE_LABEL[type]}</option>)}
                </select>
              </label>
              <label>
                置信度
                <input
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  aria-label="新记忆置信度"
                  data-testid="memory-v2-add-confidence"
                  value={addConfidence}
                  onChange={(event) => setAddConfidence(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                重要性
                <input
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  aria-label="新记忆重要性"
                  data-testid="memory-v2-add-importance"
                  value={addImportance}
                  onChange={(event) => setAddImportance(event.target.value)}
                  disabled={busy}
                />
              </label>
            </div>
            <textarea
              aria-label="新记忆内容"
              data-testid="memory-v2-add-content"
              rows={2}
              maxLength={1000}
              placeholder="例如：喜欢短时、图片丰富的学习活动。"
              value={addContent}
              onChange={(event) => setAddContent(event.target.value)}
              disabled={busy}
            />
            <div className="memory-v2-form-actions">
              <button type="submit" className="primary-small-button" disabled={busy || !addContent.trim()} data-testid="memory-v2-add-submit">
                保存为候选记忆
              </button>
              <small>规则提取与召回不调用额外模型；候选写入不会改变成绩。</small>
            </div>
          </form>

          <div className="memory-v2-filters">
            <label>
              类型
              <select
                aria-label="筛选长期记忆类型"
                data-testid="memory-v2-filter-type"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value as LearnerMemoryType | '')}
                disabled={busy}
              >
                <option value="">全部类型</option>
                {LEARNER_MEMORY_TYPES.map((type) => <option key={type} value={type}>{TYPE_LABEL[type]}</option>)}
              </select>
            </label>
            <label>
              状态
              <select
                aria-label="筛选长期记忆状态"
                data-testid="memory-v2-filter-status"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value as MemoryListStatus)}
                disabled={busy}
              >
                <option value="active">待确认 + 已确认</option>
                <option value="candidate">待家长确认</option>
                <option value="confirmed">已确认</option>
                <option value="superseded">已被取代</option>
                <option value="all">全部状态</option>
              </select>
            </label>
            <span role="status" aria-live="polite">{refreshing ? '正在刷新记忆列表…' : `显示 ${items.length} 条`}</span>
          </div>

          {items.length === 0 ? (
            <p className="memory-v2-empty">没有符合条件的记忆。{statusFilter === 'active' ? '可以添加候选，或查看“已被取代”的历史版本。' : ''}</p>
          ) : (
            <ul className="memory-v2-list" aria-label="长期记忆列表">
              {items.map((item) => {
                const editing = editId === item.id;
                return (
                  <li
                    key={item.id}
                    className="memory-v2-item"
                    data-testid="memory-v2-item"
                    data-memory-id={item.id}
                    data-status={item.status}
                    data-type={item.type}
                  >
                    {editing ? (
                      <div className="memory-v2-edit">
                        <label>
                          类型
                          <select
                            aria-label="编辑记忆类型"
                            value={editType}
                            onChange={(event) => setEditType(event.target.value as LearnerMemoryType)}
                            disabled={busy}
                          >
                            {LEARNER_MEMORY_TYPES.map((type) => <option key={type} value={type}>{TYPE_LABEL[type]}</option>)}
                          </select>
                        </label>
                        <textarea
                          aria-label="编辑记忆内容"
                          rows={2}
                          maxLength={1000}
                          value={editContent}
                          onChange={(event) => setEditContent(event.target.value)}
                          disabled={busy}
                        />
                        <div className="memory-v2-edit-numbers">
                          <label>置信度<input aria-label="编辑记忆置信度" type="number" min="0" max="1" step="0.05" value={editConfidence} onChange={(event) => setEditConfidence(event.target.value)} disabled={busy} /></label>
                          <label>重要性<input aria-label="编辑记忆重要性" type="number" min="0" max="1" step="0.05" value={editImportance} onChange={(event) => setEditImportance(event.target.value)} disabled={busy} /></label>
                        </div>
                        <div className="memory-v2-item-actions">
                          <button type="button" className="primary-small-button" onClick={() => { void saveEdit(item); }} disabled={busy || !editContent.trim()}>保存修改</button>
                          <button type="button" className="preview-button" onClick={() => setEditId(null)} disabled={busy}>取消</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="memory-v2-item-head">
                          <span className="memory-v2-badge">{TYPE_LABEL[item.type]}</span>
                          <span className={`memory-v2-status memory-v2-status-${item.status}`}>{STATUS_LABEL[item.status]}</span>
                          <small>v{item.version ?? 1} · 置信 {Math.round(item.confidence * 100)}% · 重要性 {Math.round(item.importance * 100)}%</small>
                        </div>
                        <p className="memory-v2-item-content">{item.content}</p>
                        <div className="memory-v2-source">
                          <span>来源会话：{item.sourceSessionId || '未提供（家长手动录入）'}</span>
                          <span>关联证据：{item.sourceEvidenceIds?.length ? item.sourceEvidenceIds.join('、') : '未提供'}</span>
                          <span>来源类型：{item.sourceKind === 'tutor_v2_rule' ? 'Tutor V2 规则候选' : '家长手动录入'}{item.sourceKind && !['tutor_v2_rule', 'parent'].includes(item.sourceKind) ? `（${item.sourceKind}）` : ''}</span>
                          <span>更新时间：{formatTime(item.updatedAt)}</span>
                        </div>
                        {item.structuredData && Object.keys(item.structuredData).length > 0 && (
                          <details className="memory-v2-structured">
                            <summary>查看结构化数据</summary>
                            <code>{JSON.stringify(item.structuredData)}</code>
                          </details>
                        )}
                        <div className="memory-v2-item-actions">
                          {item.status === 'candidate' && (
                            <>
                              <button type="button" className="primary-small-button" onClick={() => { void confirmItem(item); }} disabled={busy}>确认</button>
                              {conflictForId === item.id && (
                                <button type="button" className="primary-small-button" onClick={() => { void confirmItem(item, true); }} disabled={busy}>确认并替代冲突项</button>
                              )}
                            </>
                          )}
                          {item.status !== 'superseded' && (
                            <button type="button" className="preview-button" onClick={() => beginEdit(item)} disabled={busy}>编辑</button>
                          )}
                          <button type="button" className="preview-button" onClick={() => { void deleteItem(item); }} disabled={busy}>删除</button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <form className="memory-v2-recall" onSubmit={runRecall}>
            <strong>测试召回</strong>
            <p>只查已确认、未过期、未关闭类型的记忆；必须与问题有词面/结构化内容重合，最多 5 条且不超过 600 字符。不调用模型。</p>
            <div>
              <input
                aria-label="测试记忆召回的问题"
                data-testid="memory-v2-recall-query"
                type="text"
                maxLength={500}
                placeholder="例如：短时学习 / apple"
                value={recallQuery}
                onChange={(event) => setRecallQuery(event.target.value)}
                disabled={busy}
              />
              <button type="submit" className="preview-button" disabled={busy || !recallQuery.trim()} data-testid="memory-v2-recall-submit">测试召回</button>
            </div>
            {recallResult && (
              <div className="memory-v2-recall-result" role="status" data-testid="memory-v2-recall-result">
                {recallResult.count > 0 ? (
                  <>
                    <span>命中 {recallResult.count} 条 · 约 {recallResult.estimatedPromptTokens} 个估算 tokens · 不使用额外模型</span>
                    <ul>
                      {recallResult.items.map((item) => (
                        <li key={item.id}>{item.content} <small>相关度 {item.score.toFixed(2)} · {TYPE_LABEL[item.type]}</small></li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <span>{recallResult.reason === 'all_types_disabled' ? '所有记忆类型都已关闭，本次没有召回任何内容。' : '没有匹配的已确认记忆；无关内容不会注入上下文。'}</span>
                )}
              </div>
            )}
          </form>

          <div className="memory-v2-backup">
            <strong>导出与恢复长期记忆备份</strong>
            <p>导出仅含这位学习者的长期记忆：四类记录（含候选、已确认、已取代）、历史版本、来源链接、类型开关与查询摘要访问记录；不含儿童原话、音视频或掌握数据。备份是明文 JSON，请妥善保管。恢复会先校验后整体替换当前学习者的长期记忆，其他学习者、知识库、Mastery 与 V1 本机备份不受影响。</p>
            <div className="memory-v2-backup-actions">
              <button
                type="button"
                className="preview-button"
                onClick={() => { void exportBackup(); }}
                disabled={busy || !summary}
                data-testid="memory-v2-export"
              >
                导出长期记忆备份
              </button>
              <label className="memory-v2-import-label">
                从备份恢复
                <input
                  type="file"
                  accept=".json,application/json"
                  aria-label="选择长期记忆备份文件"
                  data-testid="memory-v2-import-file"
                  onChange={(event) => { void restoreBackup(event); }}
                  disabled={busy}
                />
              </label>
            </div>
          </div>

          <div className="memory-v2-danger">
            <div>
              <strong>清空这位学习者的长期记忆</strong>
              <p>会永久删除所有候选、已确认/已取代记忆、版本、来源链接、类型开关与召回访问记录；不影响知识库、LearningEvidence/Mastery 或 V1 本机备份。删除使用 SQLite secure_delete 并截断 WAL，清空学习者时再做 VACUUM；仅作用于当前实时数据库/WAL，不能保证 SSD 残留、系统快照或已导出的备份被物理抹除。</p>
            </div>
            <button type="button" className="preview-button memory-v2-clear" onClick={() => { void clearAll(); }} disabled={busy || summary.total === 0} data-testid="memory-v2-clear">
              清空全部长期记忆
            </button>
          </div>
        </>
      )}

      <p className="memory-v2-note">
        Phase 4 受控 MVP：默认关闭（YAYA_MEMORY_V2_ENABLED）；规则提取只产生待确认候选，确认后只做本地、有界、可追溯召回；备份导入同样受本机口令、同源与限流保护。四类记忆均不是成绩；Mastery 仍只由既有 LearningEvidence/ConceptGraph/FSRS 管理。
      </p>
    </section>
  );
}
