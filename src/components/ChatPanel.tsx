import { useEffect, useRef } from 'react';
import { AudioLines, MessageCircleHeart } from 'lucide-react';
import type { ChatMessage, SessionPhase } from '../lib/types';
import { SproutMark } from './Brand';

const PHASE_TEXT: Record<SessionPhase, string> = {
  idle: '准备好就叫我吧',
  requesting: '正在打开眼睛和耳朵…',
  connecting: '正在去找芽芽…',
  listening: '我在听，慢慢说就好',
  thinking: '让我想一想…',
  speaking: '听芽芽慢慢说…',
};

export function ChatPanel({ messages, phase, liveActive }: { messages: ChatMessage[]; phase: SessionPhase; liveActive: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  return (
    <section className="chat-panel" aria-label="和芽芽的对话">
      <div className="tutor-presence">
        <div className={`tutor-avatar ${phase === 'speaking' ? 'is-talking' : ''}`}><SproutMark size={38} /></div>
        <div><strong>芽芽老师</strong><span><i className={liveActive ? 'online' : ''} />{PHASE_TEXT[phase]}</span></div>
        <AudioLines className={phase === 'speaking' ? 'audio-active' : ''} size={22} />
      </div>
      <div className="messages" ref={scrollRef} aria-live="polite">
        {messages.map((message) => (
          <div key={message.id} className={`message-row message-${message.role}`}>
            {message.role === 'assistant' && <span className="message-mini-avatar"><SproutMark size={28} /></span>}
            <div className="message-content">
              <span className="message-author">{message.role === 'assistant' ? '芽芽' : message.role === 'child' ? '宝贝' : '小提示'}</span>
              <div className="message-bubble">
                {message.pending && !message.text ? <span className="typing-dots"><i /><i /><i /></span> : message.role === 'assistant' ? (
                  <>
                    <span className="message-original">{message.text}</span>
                    {message.translation && <span className="message-translation" lang="zh-CN">{message.translation}</span>}
                  </>
                ) : message.text}
              </div>
            </div>
          </div>
        ))}
        {messages.length === 1 && (
          <div className="conversation-hint"><MessageCircleHeart size={17} /><span>不用点按钮，开始后直接和芽芽说话</span></div>
        )}
      </div>
    </section>
  );
}
