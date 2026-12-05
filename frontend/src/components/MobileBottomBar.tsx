import React from 'react';
import { Mic, Clock3, BookOpen, ClipboardCheck, Network, BarChart3 } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { WorkspaceTab } from '../types';

const MOBILE_TABS: Array<{ id: WorkspaceTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'tutor', label: 'Vấn đáp', icon: Mic },
  { id: 'resume', label: 'Học dở', icon: Clock3 },
  { id: 'textbook', label: 'SGK', icon: BookOpen },
  { id: 'exam', label: 'Đề ôn', icon: ClipboardCheck },
  { id: 'studio', label: 'Mindmap', icon: Network },
  { id: 'dashboard', label: 'Lỗi sai', icon: BarChart3 },
];

export const MobileBottomBar: React.FC = () => {
  const { activeTab, navigateTo } = useAppStore();

  return (
    <nav
      className="flex min-h-[56px] shrink-0 items-center justify-around border-t border-slate-200 bg-white px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
      aria-label="Điều hướng chính trên di động"
    >
      {MOBILE_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => navigateTo(tab.id)}
            className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10px] font-semibold transition ${
              active ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
};
