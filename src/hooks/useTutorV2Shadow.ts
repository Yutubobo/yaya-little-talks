import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConceptGraph } from '../lib/conceptGraph';
import type { KnowledgeState } from '../lib/learningEvidence';
import type { TutorV2InputType, TutorV2TurnResponse } from '../../shared/tutorV2.ts';
import {
  TUTOR_V2_LOCAL_LEARNER_ID,
  buildTutorV2Context,
  createTutorV2SessionBindingKey,
  createTutorV2TurnId,
  requestTutorV2Turn,
  revokeTutorV2SessionBinding,
  rotateTutorV2SessionBinding,
} from '../lib/tutorV2Client';
import {
  getBrowserTutorV2SessionStorage,
  readTutorV2SessionRecovery,
  writeTutorV2SessionRecovery,
} from '../lib/tutorV2SessionRecovery';

export interface TutorV2ShadowOptions {
  enabled: boolean;
  sessionBindingEnabled?: boolean;
  /** Existing tutorSession/tutorSessionBinding flag gate for same-tab refresh recovery. */
  sessionRecoveryEnabled?: boolean;
  conceptGraph: ConceptGraph;
  knowledgeStates: readonly KnowledgeState[];
  ageMonths: number;
  activeConceptId?: string | null;
}

function randomToken(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return random;
}

function newSessionId(): string {
  return `tutor-v2-${randomToken()}`;
}

export function useTutorV2Shadow(options: TutorV2ShadowOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [sessionId, setSessionId] = useState(newSessionId);
  const sessionIdRef = useRef(sessionId);
  const bindingKeyRef = useRef('');
  if (!bindingKeyRef.current) bindingKeyRef.current = createTutorV2SessionBindingKey();
  const recoveryHandledRef = useRef(false);
  const sessionActivityRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const busyRef = useRef(false);
  const bindingBusyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const bindingAbortRef = useRef<AbortController | null>(null);
  const [lastTurn, setLastTurn] = useState<TutorV2TurnResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [bindingBusy, setBindingBusy] = useState(false);
  const [bindingNotice, setBindingNotice] = useState('');
  const [error, setError] = useState('');

  const persistCurrentSession = useCallback(() => {
    if (optionsRef.current.sessionRecoveryEnabled !== true) return;
    const storage = getBrowserTutorV2SessionStorage();
    if (storage) {
      writeTutorV2SessionRecovery(storage, sessionIdRef.current, bindingKeyRef.current);
    }
  }, []);

  useEffect(() => {
    if (options.sessionRecoveryEnabled !== true || recoveryHandledRef.current) return;
    recoveryHandledRef.current = true;
    if (sessionActivityRef.current) {
      persistCurrentSession();
      return;
    }
    const storage = getBrowserTutorV2SessionStorage();
    if (!storage) return;
    const saved = readTutorV2SessionRecovery(storage);
    if (saved) {
      sessionIdRef.current = saved.sessionId;
      bindingKeyRef.current = saved.bindingKey;
      setSessionId(saved.sessionId);
    } else {
      writeTutorV2SessionRecovery(storage, sessionIdRef.current, bindingKeyRef.current);
    }
  }, [options.sessionRecoveryEnabled, persistCurrentSession]);

  useEffect(() => {
    if (options.sessionRecoveryEnabled === true) persistCurrentSession();
  }, [options.sessionRecoveryEnabled, sessionId, persistCurrentSession]);

  const buildCurrentContext = useCallback(() => {
    const current = optionsRef.current;
    return buildTutorV2Context({
      conceptGraph: current.conceptGraph,
      knowledgeStates: current.knowledgeStates,
      ageMonths: current.ageMonths,
      activeConceptId: current.activeConceptId,
    });
  }, []);

  const getSnapshot = useCallback(() => ({
    learnerId: TUTOR_V2_LOCAL_LEARNER_ID,
    sessionId: sessionIdRef.current,
    ...(optionsRef.current.sessionBindingEnabled === true ? { sessionBindingKey: bindingKeyRef.current } : {}),
    context: buildCurrentContext(),
  }), [buildCurrentContext]);

  const adoptTurn = useCallback((turn: TutorV2TurnResponse) => {
    if (!turn || turn.state?.sessionId !== sessionIdRef.current) return;
    sessionActivityRef.current = true;
    setLastTurn(turn);
    setError('');
    persistCurrentSession();
  }, [persistCurrentSession]);

  const startNewSession = useCallback(() => {
    sessionSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    bindingAbortRef.current?.abort();
    bindingAbortRef.current = null;
    busyRef.current = false;
    bindingBusyRef.current = false;
    sessionActivityRef.current = true;
    const next = newSessionId();
    sessionIdRef.current = next;
    bindingKeyRef.current = createTutorV2SessionBindingKey();
    persistCurrentSession();
    setSessionId(next);
    setLastTurn(null);
    setBusy(false);
    setBindingBusy(false);
    setBindingNotice('');
    setError('');
  }, [persistCurrentSession]);

  const sendTurn = useCallback(async (input: { type: TutorV2InputType; text: string }): Promise<TutorV2TurnResponse | null> => {
    const current = optionsRef.current;
    const text = input.text.trim();
    if (!current.enabled || !text || busyRef.current || bindingBusyRef.current) return null;
    sessionActivityRef.current = true;
    const session = sessionIdRef.current;
    const sequence = sessionSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const context = buildCurrentContext();
      const turn = await requestTutorV2Turn({
        sessionId: session,
        learnerId: TUTOR_V2_LOCAL_LEARNER_ID,
        turnId: createTutorV2TurnId(),
        ...(current.sessionBindingEnabled === true ? { sessionBindingKey: bindingKeyRef.current } : {}),
        input: { type: input.type, text },
        mode: 'interactive',
        context,
        signal: controller.signal,
      });
      if (sequence !== sessionSeqRef.current) return null;
      setLastTurn(turn);
      return turn;
    } catch (requestError) {
      if (sequence !== sessionSeqRef.current || controller.signal.aborted) return null;
      setError(requestError instanceof Error ? requestError.message : 'V2 教学回合暂时不可用。');
      return null;
    } finally {
      if (sequence === sessionSeqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [buildCurrentContext]);

  const rotateBinding = useCallback(async (): Promise<boolean> => {
    const current = optionsRef.current;
    if (!current.enabled || current.sessionBindingEnabled !== true || busyRef.current || bindingBusyRef.current) return false;
    const session = sessionIdRef.current;
    const sequence = sessionSeqRef.current;
    const oldKey = bindingKeyRef.current;
    const newKey = createTutorV2SessionBindingKey();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    bindingAbortRef.current = controller;
    bindingBusyRef.current = true;
    setBindingBusy(true);
    setBindingNotice('');
    setError('');
    try {
      await rotateTutorV2SessionBinding({
        sessionId: session,
        learnerId: TUTOR_V2_LOCAL_LEARNER_ID,
        sessionBindingKey: oldKey,
        newSessionBindingKey: newKey,
        signal: controller.signal,
      });
      if (sequence !== sessionSeqRef.current) return false;
      bindingKeyRef.current = newKey;
      persistCurrentSession();
      setBindingNotice('会话绑定密钥已轮换；旧密钥已失效，后续回合使用新密钥。');
      return true;
    } catch (requestError) {
      if (sequence === sessionSeqRef.current) {
        setError(controller.signal.aborted
          ? '会话绑定密钥轮换超时；如果服务器未完成，请重试。'
          : requestError instanceof Error ? requestError.message : '会话绑定密钥轮换失败。');
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (bindingAbortRef.current === controller) bindingAbortRef.current = null;
      bindingBusyRef.current = false;
      setBindingBusy(false);
    }
  }, [persistCurrentSession]);

  const revokeBinding = useCallback(async (): Promise<boolean> => {
    const current = optionsRef.current;
    if (!current.enabled || current.sessionBindingEnabled !== true || busyRef.current || bindingBusyRef.current) return false;
    const session = sessionIdRef.current;
    const sequence = sessionSeqRef.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    bindingAbortRef.current = controller;
    bindingBusyRef.current = true;
    setBindingBusy(true);
    setBindingNotice('');
    setError('');
    try {
      await revokeTutorV2SessionBinding({
        sessionId: session,
        learnerId: TUTOR_V2_LOCAL_LEARNER_ID,
        sessionBindingKey: bindingKeyRef.current,
        signal: controller.signal,
      });
      if (sequence !== sessionSeqRef.current) return false;
      startNewSession();
      setBindingNotice('当前会话绑定已撤销并已开始新会话；旧会话不能再用旧密钥访问。');
      return true;
    } catch (requestError) {
      if (sequence === sessionSeqRef.current) {
        setError(controller.signal.aborted
          ? '会话绑定撤销超时；请重试，若响应丢失可手动开始新会话。'
          : requestError instanceof Error ? requestError.message : '会话绑定撤销失败。');
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (bindingAbortRef.current === controller) bindingAbortRef.current = null;
      bindingBusyRef.current = false;
      setBindingBusy(false);
    }
  }, [persistCurrentSession, startNewSession]);

  useEffect(() => () => {
    abortRef.current?.abort();
    bindingAbortRef.current?.abort();
  }, []);

  return {
    sessionId, lastTurn, busy: busy || bindingBusy, error, bindingNotice,
    sendTurn, startNewSession, getSnapshot, adoptTurn, rotateBinding, revokeBinding,
  };
}
