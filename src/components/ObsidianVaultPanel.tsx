import { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw } from 'lucide-react';
import {
  fetchObsidianStatus,
  triggerObsidianIndex,
  type ObsidianIndexJob,
  type ObsidianStatusResponse,
  type ObsidianVaultStatus,
} from '../lib/obsidianV2';

const CONFIG_ISSUE_LABEL: Record<string, string> = {
  missing_vault: '尚未配置 Vault 目录。',
  vault_not_found: '配置的 Vault 目录不存在或不可读取。',
  invalid_include_dirs: '白名单目录配置无效：至少一个 Vault 内的相对目录，不能包含 ..。',
  invalid_exclude_dirs: '额外排除目录配置无效：只能是 Vault 内的相对目录，不能排除整个 Vault。',
};

const DATABASE_ISSUE_LABEL: Record<string, string> = {
  missing: '还没有索引数据库，完成一次扫描后才会生成。',
  schema_missing: '本地数据库还不是 V2 Obsidian 索引库。',
  unreadable: '本地索引数据库暂时无法读取。',
};

function formatTime(value: string | null): string {
  if (!value) return '尚未同步';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', { hour12: false });
}

function jobFailureMessage(job: ObsidianIndexJob): string | null {
  if (job.state !== 'failed') return null;
  return job.error?.error.message || '本地索引没有完成，旧索引保持不变。';
}

function vaultStatusLabel(vault: ObsidianVaultStatus): string {
  if (vault.lastStatus === 'ready') return '上次索引成功';
  if (vault.lastStatus === 'error') return '上次索引失败';
  return '尚未同步';
}

export function ObsidianVaultPanel({ open }: { open: boolean }) {
  const [status, setStatus] = useState<ObsidianStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  const refresh = useCallback(async (initial: boolean, signal?: AbortSignal) => {
    if (initial) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const next = await fetchObsidianStatus(signal);
      if (signal?.aborted) return;
      setStatus(next);
      setLoadError('');
    } catch (error) {
      if (signal?.aborted) return;
      if (initial || !status) {
        setLoadError(error instanceof Error ? error.message : '无法读取本地索引状态。');
      }
    } finally {
      if (initial && !signal?.aborted) setLoading(false);
    }
    // `status` is intentionally read only to decide whether a transient poll failure
    // should blank an already visible status; the request itself does not depend on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!open) return;
    setActionError('');
    const controller = new AbortController();
    void refresh(true, controller.signal);
    return () => controller.abort();
  }, [open, refresh]);

  const jobState = status?.job.state;
  useEffect(() => {
    if (!open || jobState !== 'running') return;
    const timer = window.setInterval(() => { void refresh(false); }, 900);
    return () => window.clearInterval(timer);
  }, [open, jobState, refresh]);

  const startIndex = async () => {
    setSubmitting(true);
    setActionError('');
    try {
      const result = await triggerObsidianIndex();
      setStatus((current) => (current ? { ...current, job: result.job } : current));
      await refresh(false);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '无法启动本地索引。');
    } finally {
      setSubmitting(false);
    }
  };

  const vault = status
    ? status.vaults.find((item) => item.vaultId === status.vault.vaultId) ?? status.vaults[0] ?? null
    : null;
  const busy = loading || submitting || status?.job.state === 'running';
  const jobResult = status?.job.state === 'succeeded' ? status.job.result : null;
  const failure = status ? jobFailureMessage(status.job) : null;
  const whitelist = status?.vault.includeDirs ?? [];

  return (
    <section className="settings-section obsidian-vault-section" aria-label="Obsidian 知识库" data-testid="obsidian-vault-panel">
      <div className="setting-title-row">
        <div>
          <h3>Obsidian 知识库</h3>
          <p>本地实验功能：只读取白名单目录中 approved 且有 source_license 的笔记；不会把整个 Vault 发给云端模型。</p>
        </div>
        <button type="button" className="preview-button obsidian-refresh-button" onClick={() => void refresh(true)} disabled={loading || submitting} aria-label="刷新 Obsidian 索引状态">
          <RefreshCw size={14} />刷新
        </button>
      </div>

      {loading && !status && <p className="obsidian-muted" role="status">正在读取本地索引状态…</p>}
      {loadError && (
        <div className="obsidian-error" role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={() => void refresh(true)}>重试</button>
        </div>
      )}
      {!loading && !status && !loadError && <p className="obsidian-muted">暂时没有读到状态。</p>}

      {status && (
        <>
          {!status.configured && (
            <div className="obsidian-notice" role="status">
              <Database size={16} />
              <div>
                <strong>尚未完成 Vault 配置</strong>
                <p>{CONFIG_ISSUE_LABEL[status.configIssue || ''] || '请在服务端配置 Vault 目录与白名单。'}</p>
                <small>在服务端环境变量中设置 YAYA_OBSIDIAN_VAULT_PATH 与 YAYA_OBSIDIAN_INCLUDE_DIRS，并保持 YAYA_OBSIDIAN_V2_ENABLED=1。绝对路径只留在服务端，不会显示在此面板。</small>
              </div>
            </div>
          )}

          {status.configured && (
            <>
              <div className="obsidian-summary-grid">
                <span><small>Vault 状态</small><strong>{vault ? vaultStatusLabel(vault) : '等待首次扫描'}</strong></span>
                <span><small>已索引笔记</small><strong>{vault?.noteCount ?? 0} 篇</strong></span>
                <span><small>活动索引片段</small><strong>{status.activeGeneration?.obsidianChunkCount ?? 0} 个 Obsidian 片段</strong></span>
              </div>

              <div className="obsidian-config-box">
                <p><strong>白名单目录</strong>{whitelist.length ? whitelist.join('、') : '（无）'}</p>
                <p><strong>上次同步</strong>{formatTime(vault?.lastSyncAt ?? null)}</p>
                {vault?.lastError && <p className="obsidian-error-text"><strong>上次失败原因</strong>{vault.lastError}</p>}
                {status.activeGeneration && (
                  <p><strong>当前索引生成</strong><code>{status.activeGeneration.generationId}</code> · 全库 {status.activeGeneration.chunkCount} 个片段，{status.activeGeneration.sourceCount} 个来源</p>
                )}
              </div>

              {!status.databaseReady && (
                <p className="obsidian-muted">{DATABASE_ISSUE_LABEL[status.databaseIssue || ''] || '本地索引数据库尚未就绪。'}</p>
              )}

              <div className="obsidian-actions">
                <button type="button" className="primary-small-button" onClick={() => void startIndex()} disabled={busy || !status.configured} aria-label="重新扫描并索引">
                  {busy ? '正在处理…' : '重新扫描并索引'}
                </button>
                <span role="status" aria-live="polite">
                  {status.job.state === 'running' ? '正在扫描白名单并做增量索引（首次可能加载本地模型）…' : busy ? '正在读取本地状态…' : '手动触发，不是文件监听'}
                </span>
              </div>
            </>
          )}

          {failure && <div className="obsidian-error" role="alert">{failure}</div>}
          {actionError && <div className="obsidian-error" role="alert">{actionError}</div>}

          {jobResult && (
            <div className="obsidian-result" role="status" data-testid="obsidian-index-result">
              <strong>本次索引完成</strong>
              <p>新增 {jobResult.added} · 更新 {jobResult.updated} · 移除 {jobResult.removed} · 未变 {jobResult.unchanged} · 当前共 {jobResult.activeNotes} 篇</p>
              <p>片段 {jobResult.chunkCount} 个；新计算 {jobResult.embeddedChunkCount} 个向量，复用 {jobResult.reusedVectorCount} 个；跳过 {jobResult.skippedCount} 篇。</p>
              {jobResult.skippedNotes.length > 0 && (
                <details>
                  <summary>查看本次跳过的笔记（{jobResult.skippedCount}）</summary>
                  <ul>
                    {jobResult.skippedNotes.map((item) => <li key={`${item.path}:${item.reason}`}><code>{item.path}</code> · {item.reason}</li>)}
                  </ul>
                </details>
              )}
            </div>
          )}

          <p className="obsidian-privacy-note">索引由本机 Python（现有 RAG POC）执行；状态只返回相对路径、数量与脱敏错误，不返回绝对 Vault 路径。失败不会启用未批准笔记，也不会替换当前活动索引。</p>
        </>
      )}
    </section>
  );
}
