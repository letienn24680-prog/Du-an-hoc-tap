import React from 'react';
import {
  Mic,
  BookOpen,
  ClipboardCheck,
  Network,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  X,
  BookMarked,
  Clock3,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useCheckpointStore } from '../store/useCheckpointStore';
import { useTextbookStore } from '../store/useTextbookStore';
import type { WorkspaceTab } from '../types';

export const NAV_PAGES: Array<{
  id: WorkspaceTab;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'tutor',
    label: 'Vấn đáp AI',
    description: 'Chatbot & Gia sư thoại',
    icon: Mic,
  },
  {
    id: 'resume',
    label: 'Tiếp tục học dở',
    description: 'Khôi phục tiến trình Cloud',
    icon: Clock3,
  },
  {
    id: 'textbook',
    label: 'Sách Giáo Khoa',
    description: 'Đọc PDF & Sổ tay sạch',
    icon: BookOpen,
  },
  {
    id: 'exam',
    label: 'Đề ôn tập',
    description: 'Sinh đề & Chấm điểm',
    icon: ClipboardCheck,
  },
  {
    id: 'studio',
    label: 'Mindmap & Thẻ',
    description: 'Feynman, Sơ đồ, Flashcard',
    icon: Network,
  },
  {
    id: 'dashboard',
    label: 'Lỗi sai & Tiến độ',
    description: 'SM-2 & Biểu đồ học',
    icon: BarChart3,
  },
];

interface SidebarContentProps {
  collapsed: boolean;
  onToggleCollapse?: () => void;
  onCloseMobile?: () => void;
}

const SidebarContent: React.FC<SidebarContentProps> = ({
  collapsed,
  onToggleCollapse,
  onCloseMobile,
}) => {
  const { activeTab, navigateTo } = useAppStore();
  const { cart, activeStudyContext } = useTextbookStore();
  const inProgressCount = useCheckpointStore(
    (s) => s.checkpoints.filter((c) => c.status === 'in_progress').length
  );

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Brand header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-3">
        <button
          type="button"
          onClick={() => navigateTo('tutor')}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <BookOpen className="h-4 w-4" />
          </div>
          {!collapsed && (
            <span className="truncate text-sm font-bold tracking-tight text-slate-900">
              StudySGK <span className="text-indigo-600">AI</span>
            </span>
          )}
        </button>

        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            title={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
            className="hidden rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 lg:flex"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        )}

        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Đóng thanh điều hướng"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Navigation List */}
      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2.5" aria-label="Danh mục trang">
        {NAV_PAGES.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateTo(item.id)}
              title={collapsed ? item.label : undefined}
              className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-xs font-bold">{item.label}</span>
                    {item.id === 'textbook' && cart.length > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                          active
                            ? 'bg-white text-indigo-700'
                            : 'bg-indigo-100 text-indigo-700'
                        }`}
                      >
                        {cart.length}
                      </span>
                    )}
                    {item.id === 'resume' && inProgressCount > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                          active
                            ? 'bg-white text-indigo-700'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {inProgressCount}
                      </span>
                    )}
                  </div>
                  <p
                    className={`truncate text-[10px] ${
                      active ? 'text-indigo-100' : 'text-slate-400'
                    }`}
                  >
                    {item.description}
                  </p>
                </div>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Active Textbook Link Card */}
      {!collapsed && (
        <div className="shrink-0 border-t border-slate-200 p-3">
          <button
            type="button"
            onClick={() => navigateTo('textbook')}
            className="w-full rounded-xl border border-indigo-100 bg-indigo-50/70 p-2.5 text-left transition hover:bg-indigo-100/70"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-800">
              <BookMarked className="h-3.5 w-3.5 shrink-0" />
              <span>Ngữ cảnh SGK đang chọn</span>
            </div>
            <p className="mt-1 truncate text-[11px] text-slate-700">
              {activeStudyContext
                ? `${activeStudyContext.sectionTitle} (Tr.${activeStudyContext.printedPageStart})`
                : cart.length > 0
                  ? `${cart.length} đoạn kiến thức trong Giỏ`
                  : 'Chưa chọn bài — bấm để mở SGK'}
            </p>
          </button>
        </div>
      )}
    </div>
  );
};

export const Sidebar: React.FC = () => {
  const {
    sidebarCollapsed,
    toggleSidebarCollapsed,
    mobileSidebarOpen,
    setMobileSidebarOpen,
  } = useAppStore();

  return (
    <>
      {/* Desktop Sidebar */}
      <aside
        className={`hidden h-full shrink-0 flex-col border-r border-slate-200 bg-white transition-all duration-200 lg:flex ${
          sidebarCollapsed ? 'w-16' : 'w-60'
        }`}
        aria-label="Thanh điều hướng chính"
      >
        <SidebarContent
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapsed}
        />
      </aside>

      {/* Mobile Slide-over Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex h-[100dvh] lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <div className="relative z-10 h-[100dvh] w-72 max-w-[85vw] shadow-2xl">
            <SidebarContent
              collapsed={false}
              onCloseMobile={() => setMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}
    </>
  );
};
