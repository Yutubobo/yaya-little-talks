// 内容库的只读访问：词条、里程碑、故事和场景轮换都是纯函数，不读浏览器状态。
// 数据由 scripts/build-content.mjs 校验后生成到 content.generated.json。
import contentJson from './content.generated.json' with { type: 'json' };

export type ContentSource = 'generated' | 'bookdash' | 'seed';

export interface ScenePage {
  readonly book: string;
  readonly number: number;
  readonly image: string;
  readonly zh: string;
}

export interface ContentScene {
  readonly id: string;
  readonly setup: string;
  readonly lines: readonly string[];
  readonly invite: string;
  readonly waitMs: number;
  readonly source: ContentSource;
  readonly page?: ScenePage;
}

export type FacetKey = 'color' | 'shape' | 'action' | 'sound' | 'use' | 'count';

export type WordFacets = Readonly<Record<FacetKey, readonly string[]>>;

// 某个维度写空数组时，这里说明为什么这个维度对这个词不适用。
export type WordFacetNotes = Readonly<Partial<Record<FacetKey, string>>>;

export interface WordCredit {
  readonly book: string;
  readonly title: string;
  readonly author: string;
  readonly illustrator: string;
  readonly source: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly attribution: string;
}

export interface Word {
  readonly id: string;
  readonly reviewed: boolean;
  readonly milestone: string;
  readonly en: string;
  readonly zh: string;
  readonly level: number;
  readonly facets: WordFacets;
  readonly facetNotes?: WordFacetNotes;
  readonly scenes: readonly ContentScene[];
  readonly reviewLines: readonly string[];
  readonly credits?: readonly WordCredit[];
  readonly needsMoreScenes: boolean;
}

export interface Milestone {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly ageMonths: number;
  readonly words: readonly string[];
  readonly prerequisite: string | null;
}

export interface StoryPage {
  readonly number: number;
  readonly image: string;
  readonly en: string;
  readonly zh: string;
}

export interface Story {
  readonly slug: string;
  readonly title: string;
  readonly author: string;
  readonly illustrator: string;
  readonly designer?: string;
  readonly editor?: string;
  readonly source: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly attribution: string;
  readonly pages: readonly StoryPage[];
}

export interface ContentLibrary {
  readonly milestones: readonly Milestone[];
  readonly words: readonly Word[];
  readonly stories: readonly Story[];
}

// 家长界面不展示未审校的词：词条整条去掉，里程碑的词表里也不列。
export function reviewedLibrary(source: ContentLibrary): ContentLibrary {
  const words = source.words.filter((word) => word.reviewed);
  const reviewed = new Set(words.map((word) => word.id));
  return {
    milestones: source.milestones.map((milestone) => ({
      ...milestone,
      words: milestone.words.filter((id) => reviewed.has(id)),
    })),
    words,
    stories: source.stories,
  };
}

const library = reviewedLibrary(contentJson as unknown as ContentLibrary);

export function getWord(id: string): Word | undefined {
  return library.words.find((word) => word.id === id);
}

export function getMilestone(id: string): Milestone | undefined {
  return library.milestones.find((milestone) => milestone.id === id);
}

export function getStory(slug: string): Story | undefined {
  return library.stories.find((story) => story.slug === slug);
}

// 场景按词条里的顺序轮换；currentSceneId 未知或为空时从第一个场景开始。
export function nextScene(word: Word, currentSceneId?: string | null): ContentScene {
  const index = word.scenes.findIndex((scene) => scene.id === currentSceneId);
  return word.scenes[(index + 1) % word.scenes.length];
}
