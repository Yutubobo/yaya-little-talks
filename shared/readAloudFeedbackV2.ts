/**
 * Phase 5 read-aloud feedback (pure, deterministic, text-match only).
 *
 * Feedback is derived from an already-evaluated Tutor V2 repeat attempt on a
 * voice transcript. It is never a pronunciation/acoustic score, stores no raw
 * transcript/audio, does not call a model and never writes mastery.
 */
export const READ_ALOUD_FEEDBACK_V2_POLICY_VERSION = 'yaya-read-aloud-feedback-v2-rules-v1';

export type ReadAloudFeedbackV2Match = 'target_heard' | 'partial_heard' | 'not_matched';

export interface ReadAloudFeedbackV2Info {
  policyVersion: typeof READ_ALOUD_FEEDBACK_V2_POLICY_VERSION;
  mode: 'text_match_only';
  match: ReadAloudFeedbackV2Match;
  label: string;
  message: string;
  pronunciationScored: false;
  audioStored: false;
  transcriptEchoed: false;
  providerCalls: 0;
  notMastery: true;
}

export interface DeriveReadAloudFeedbackV2Input {
  inputType: string;
  evidenceType: string;
  outcome: string;
}

export function deriveReadAloudFeedbackV2(input: DeriveReadAloudFeedbackV2Input): ReadAloudFeedbackV2Info | null {
  if (!input || typeof input !== 'object') return null;
  if (input.inputType !== 'voice_transcript' || input.evidenceType !== 'repeat') return null;
  const base = {
    policyVersion: READ_ALOUD_FEEDBACK_V2_POLICY_VERSION,
    mode: 'text_match_only',
    pronunciationScored: false,
    audioStored: false,
    transcriptEchoed: false,
    providerCalls: 0,
    notMastery: true,
  } as const;
  if (input.outcome === 'correct') {
    return {
      ...base,
      match: 'target_heard',
      label: '转写包含目标文字',
      message: '这次语音转写里检测到了目标文字；它只代表文字重合，不是发音/音素/声调评分，也不等于已经掌握。',
    };
  }
  if (input.outcome === 'partial') {
    return {
      ...base,
      match: 'partial_heard',
      label: '转写只匹配部分目标',
      message: '这次语音转写只匹配到部分目标文字；可能只说对了一部分，也可能受识别影响，不应当作说错。',
    };
  }
  if (input.outcome === 'incorrect') {
    return {
      ...base,
      match: 'not_matched',
      label: '本轮转写未匹配目标',
      message: '这次语音转写没有匹配到目标文字；可能是还没说、声音太小或识别偏差，不应当作说错或不会。',
    };
  }
  return null;
}
