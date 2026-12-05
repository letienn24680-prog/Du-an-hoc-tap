import React from 'react';
import { GraduationCap, Network, Layers } from 'lucide-react';
import { useStudioStore, type StudioSubTab } from '../../store/useStudioStore';
import { FeynmanMode } from './FeynmanMode';
import { MindmapStudio } from './MindmapStudio';
import { FlashcardDeck } from './FlashcardDeck';

const SUB_TABS: Array<{
  id: StudioSubTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'feynman', label: 'Feynman (Giảng lại)', icon: GraduationCap },
  { id: 'mindmap', label: 'Sơ đồ tư duy', icon: Network },
  { id: 'flashcards', label: 'Flashcard 1 chạm', icon: Layers },
];

export const ActiveRecallStudio: React.FC = () => {
  const { activeSubTab, setActiveSubTab } = useStudioStore();

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50">
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2.5 sm:px-4">
        {SUB_TABS.map((t) => {
          const Icon = t.icon;
          const active = activeSubTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveSubTab(t.id)}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        {activeSubTab === 'feynman' && <FeynmanMode />}
        {activeSubTab === 'mindmap' && <MindmapStudio />}
        {activeSubTab === 'flashcards' && <FlashcardDeck />}
      </div>
    </div>
  );
};
