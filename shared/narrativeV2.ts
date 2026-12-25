/**
 * Phase 5 narrative slice: original short story/roleplay scripts (pure, deterministic).
 *
 * The scripts are original project-authored short dialogues for engineering
 * validation. The state machine stores only a narrative ID, kind and step ID;
 * it never persists the child's utterance, audio, images or a mastery value.
 */
export const NARRATIVE_V2_POLICY_VERSION = 'yaya-tutor-narrative-v2-rules-v1';

export type NarrativeV2Kind = 'story' | 'roleplay';

export interface NarrativeV2Choice {
  choiceId: string;
  label: string;
  translation: string;
  nextStepId: string;
}

export interface NarrativeV2Step {
  stepId: string;
  text: string;
  translation: string;
  choices: readonly NarrativeV2Choice[];
}

export interface NarrativeV2Script {
  narrativeId: string;
  kind: NarrativeV2Kind;
  title: string;
  startStepId: string;
  steps: readonly NarrativeV2Step[];
}

export interface NarrativeV2State {
  narrativeId: string;
  kind: NarrativeV2Kind;
  stepId: string;
}

export interface NarrativeV2ChoiceInfo {
  choiceId: string;
  label: string;
  translation: string;
}

export interface NarrativeV2Info {
  policyVersion: typeof NARRATIVE_V2_POLICY_VERSION;
  narrativeId: string;
  kind: NarrativeV2Kind;
  title: string;
  stepId: string;
  stepNumber: number;
  totalSteps: number;
  text: string;
  translation: string;
  choices: NarrativeV2ChoiceInfo[];
  completed: boolean;
  audioAsset: null;
  providerCalls: 0;
  notMastery: true;
}

export interface NarrativeV2Start {
  state: NarrativeV2State;
  info: NarrativeV2Info;
}

export interface NarrativeV2Advance {
  state: NarrativeV2State | null;
  info: NarrativeV2Info;
}

export const NARRATIVE_V2_SCRIPTS: readonly NarrativeV2Script[] = [
  {
    narrativeId: 'story:little-seed',
    kind: 'story',
    title: 'The Little Seed',
    startStepId: 'wake',
    steps: [
      {
        stepId: 'wake',
        text: 'Once upon a time, a little seed woke up in the warm sun.',
        translation: '很久以前，一颗小种子在暖暖的阳光下醒来了。',
        choices: [
          { choiceId: 'water', label: 'Give it water', translation: '给它浇水', nextStepId: 'sprout' },
          { choiceId: 'sing', label: 'Sing to it', translation: '给它唱首歌', nextStepId: 'sprout' },
        ],
      },
      {
        stepId: 'sprout',
        text: 'The seed stretched and grew a little green leaf.',
        translation: '小种子伸了个懒腰，长出了一片嫩绿的小叶子。',
        choices: [
          { choiceId: 'smile', label: 'Smile at it', translation: '对它微笑', nextStepId: 'bloom' },
          { choiceId: 'wave', label: 'Wave hello', translation: '挥挥手问好', nextStepId: 'bloom' },
        ],
      },
      {
        stepId: 'bloom',
        text: 'Now it is a happy little flower. The end.',
        translation: '现在它是一朵快乐的小花。故事结束啦。',
        choices: [],
      },
    ],
  },
  {
    narrativeId: 'roleplay:bakery',
    kind: 'roleplay',
    title: 'At the Bakery',
    startStepId: 'greet',
    steps: [
      {
        stepId: 'greet',
        text: "Let's play bakery! I am the baker. I say: Good morning! What would you like?",
        translation: '我们来玩面包店游戏吧！我是面包师。我说：早上好！你想要什么？',
        choices: [
          { choiceId: 'apple', label: 'An apple, please.', translation: '请给我一个苹果。', nextStepId: 'pack_apple' },
          { choiceId: 'bread', label: 'Some bread, please.', translation: '请给我一些面包。', nextStepId: 'pack_bread' },
        ],
      },
      {
        stepId: 'pack_apple',
        text: 'Here is a crunchy apple for you. Yum! What do we say?',
        translation: '给你一个脆脆的苹果。真好吃！我们应该说什么？',
        choices: [
          { choiceId: 'thanks', label: 'Thank you!', translation: '谢谢你！', nextStepId: 'bye' },
          { choiceId: 'share', label: "Let's share it!", translation: '我们一起分享吧！', nextStepId: 'bye' },
        ],
      },
      {
        stepId: 'pack_bread',
        text: 'Here is a warm loaf of bread for you. Yum! What do we say?',
        translation: '给你一条热乎乎的面包。真好吃！我们应该说什么？',
        choices: [
          { choiceId: 'thanks', label: 'Thank you!', translation: '谢谢你！', nextStepId: 'bye' },
          { choiceId: 'share', label: "Let's share it!", translation: '我们一起分享吧！', nextStepId: 'bye' },
        ],
      },
      {
        stepId: 'bye',
        text: "You are a kind customer. Let's say: Goodbye! See you next time.",
        translation: '你真是个有礼貌的小客人。我们一起说：再见！下次见。',
        choices: [],
      },
    ],
  },
];

const STORY_CUE = /讲故事|讲(?:个)?故事|故事时间|story\s*time|tell\s+me\s+a\s+(?:short\s+)?story|tell\s+a\s+story/i;
const ROLEPLAY_CUE = /角色扮演|情景扮演|假装你是|扮演|role\s*-?play|pretend\s+(?:to\s+be|that)|let'?s\s+play\s+a\s+game/i;

export function detectNarrativeKind(text: string): NarrativeV2Kind | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (ROLEPLAY_CUE.test(text)) return 'roleplay';
  if (STORY_CUE.test(text)) return 'story';
  return null;
}

function scriptById(narrativeId: string): NarrativeV2Script | null {
  return NARRATIVE_V2_SCRIPTS.find((script) => script.narrativeId === narrativeId) ?? null;
}

function stepById(script: NarrativeV2Script, stepId: string): NarrativeV2Step | null {
  return script.steps.find((step) => step.stepId === stepId) ?? null;
}

function depthInfo(script: NarrativeV2Script): { stepNumber: number; totalSteps: number } | null {
  const depth = new Map<string, number>();
  const queue: Array<{ stepId: string; depth: number }> = [{ stepId: script.startStepId, depth: 1 }];
  const start = stepById(script, script.startStepId);
  if (!start) return null;
  depth.set(start.stepId, 1);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const step = stepById(script, current.stepId);
    if (!step) return null;
    for (const choice of step.choices) {
      if (!stepById(script, choice.nextStepId)) return null;
      if (depth.has(choice.nextStepId)) continue;
      depth.set(choice.nextStepId, current.depth + 1);
      queue.push({ stepId: choice.nextStepId, depth: current.depth + 1 });
    }
  }
  if (depth.size !== script.steps.length) return null;
  let totalSteps = 0;
  for (const value of depth.values()) totalSteps = Math.max(totalSteps, value);
  return { stepNumber: 1, totalSteps };
}

function infoForStep(script: NarrativeV2Script, step: NarrativeV2Step): NarrativeV2Info | null {
  const depths = depthInfo(script);
  if (!depths) return null;
  const depth = new Map<string, number>();
  const queue: Array<{ stepId: string; depth: number }> = [{ stepId: script.startStepId, depth: 1 }];
  depth.set(script.startStepId, 1);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentStep = stepById(script, current.stepId);
    if (!currentStep) return null;
    for (const choice of currentStep.choices) {
      if (depth.has(choice.nextStepId)) continue;
      depth.set(choice.nextStepId, current.depth + 1);
      queue.push({ stepId: choice.nextStepId, depth: current.depth + 1 });
    }
  }
  const stepNumber = depth.get(step.stepId);
  if (!stepNumber) return null;
  return {
    policyVersion: NARRATIVE_V2_POLICY_VERSION,
    narrativeId: script.narrativeId,
    kind: script.kind,
    title: script.title,
    stepId: step.stepId,
    stepNumber,
    totalSteps: depths.totalSteps,
    text: step.text,
    translation: step.translation,
    choices: step.choices.map((choice) => ({
      choiceId: choice.choiceId,
      label: choice.label,
      translation: choice.translation,
    })),
    completed: step.choices.length === 0,
    audioAsset: null,
    providerCalls: 0,
    notMastery: true,
  };
}

export function startNarrativeV2(kind: NarrativeV2Kind): NarrativeV2Start | null {
  const script = NARRATIVE_V2_SCRIPTS.find((item) => item.kind === kind);
  if (!script) return null;
  const step = stepById(script, script.startStepId);
  if (!step) return null;
  const info = infoForStep(script, step);
  if (!info || info.completed) return null;
  return {
    state: { narrativeId: script.narrativeId, kind: script.kind, stepId: step.stepId },
    info,
  };
}

export function getNarrativeV2(state: NarrativeV2State): NarrativeV2Info | null {
  if (!state || typeof state !== 'object') return null;
  const script = scriptById(state.narrativeId);
  if (!script || script.kind !== state.kind) return null;
  const step = stepById(script, state.stepId);
  if (!step) return null;
  return infoForStep(script, step);
}

export function advanceNarrativeV2(state: NarrativeV2State, choiceId: string): NarrativeV2Advance | null {
  if (!state || typeof choiceId !== 'string' || !choiceId.trim()) return null;
  const script = scriptById(state.narrativeId);
  if (!script || script.kind !== state.kind) return null;
  const currentStep = stepById(script, state.stepId);
  if (!currentStep) return null;
  const choice = currentStep.choices.find((item) => item.choiceId === choiceId);
  if (!choice) return null;
  const nextStep = stepById(script, choice.nextStepId);
  if (!nextStep) return null;
  const info = infoForStep(script, nextStep);
  if (!info) return null;
  return {
    state: info.completed
      ? null
      : { narrativeId: script.narrativeId, kind: script.kind, stepId: nextStep.stepId },
    info,
  };
}
