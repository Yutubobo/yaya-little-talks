import { Apple, Banana, BookOpen, GlassWater, Sun } from 'lucide-react';
import { DEMO_OBJECTS, type DemoObject } from '../lib/data';

const ICONS = {
  apple: Apple,
  banana: Banana,
  book: BookOpen,
  cup: GlassWater,
};

export function DemoScene({ onSelect }: { onSelect: (object: DemoObject) => void }) {
  return (
    <div className="demo-scene" aria-label="可点击的英语学习示例房间">
      <div className="demo-wall-decor demo-window">
        <Sun size={30} strokeWidth={1.8} />
        <span className="window-cloud cloud-one" />
        <span className="window-cloud cloud-two" />
      </div>
      <div className="demo-wall-decor demo-bunting" aria-hidden="true">
        <i /><i /><i /><i /><i />
      </div>
      <div className="demo-plant" aria-hidden="true"><i /><i /><i /><span /></div>
      <div className="demo-shelf" aria-hidden="true"><span /><span /><span /></div>
      <div className="demo-table" aria-hidden="true" />
      <div className="demo-scene-title">
        <span>芽芽的小小发现屋</span>
        <small>点一点物品，听听它怎么说</small>
      </div>
      {DEMO_OBJECTS.map((object) => {
        const Icon = ICONS[object.id];
        return (
          <button
            type="button"
            key={object.id}
            className={`demo-object demo-object-${object.id}`}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(object);
            }}
            aria-label={`学习${object.chinese} ${object.english}`}
          >
            <span className="demo-object-icon"><Icon strokeWidth={1.65} /></span>
            <span>{object.chinese}</span>
          </button>
        );
      })}
      <div className="demo-rug" aria-hidden="true" />
    </div>
  );
}
