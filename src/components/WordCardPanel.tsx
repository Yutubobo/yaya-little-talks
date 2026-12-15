import { Lightbulb, Sparkles, Star, Volume2 } from 'lucide-react';
import type { WordCard } from '../lib/types';

interface WordCardPanelProps {
  word: WordCard | null;
  speaking: boolean;
  celebrating: boolean;
  onSpeak: () => void;
}

export function WordCardPanel({ word, speaking, celebrating, onSpeak }: WordCardPanelProps) {
  if (!word) {
    return (
      <section className="word-card word-card-empty" aria-label="等待发现新单词">
        <span className="empty-word-icon"><Sparkles size={24} /></span>
        <div><strong>新单词，等你发现</strong><p>指一指身边的物品，再问我“这是什么？”</p></div>
      </section>
    );
  }

  return (
    <section className="word-card" aria-label={`当前单词 ${word.english}`}>
      {celebrating && (
        <div className="praise-pop" role="status"><Star size={20} fill="currentColor" /><strong>听到你的声音啦！</strong><Sparkles size={18} /></div>
      )}
      <div className="word-card-heading">
        <span><Lightbulb size={14} /> 小小新发现</span>
        <button type="button" className={`speak-word-button ${speaking ? 'is-speaking' : ''}`} onClick={onSpeak} aria-label={`朗读 ${word.english}`}>
          <Volume2 size={21} /><span>{speaking ? '正在读' : '听一听'}</span>
        </button>
      </div>
      <div className="word-main">
        <div className="word-spelling">{word.english}</div>
        {word.phonetic && <div className="word-phonetic">{word.phonetic}</div>}
        <span className="word-chinese">{word.chinese}</span>
      </div>
      <div className="word-example">
        <span className="example-mark">A</span>
        <div><strong>{word.example}</strong><p>{word.exampleChinese}</p></div>
      </div>
      <div className="repeat-invitation"><span className="sound-dot" /> 轮到你了，跟着芽芽慢慢读</div>
    </section>
  );
}
