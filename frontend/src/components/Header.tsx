import React from 'react';
import {
  ArrowLeft,
  Menu,
  LogIn,
  LogOut,
  User,
  Cloud,
  CloudOff,
  Loader2,
  AlertTriangle,
  Plus,
  FileUp,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useCheckpointStore } from '../store/useCheckpointStore';
import { NAV_PAGES } from './Sidebar';

export const Header: React.FC = () => {
  const {
    activeTab,
    pageHistory,
    goBack,
    user,
    setAuthModalOpen,
    setUploadDrawerOpen,
    logoutAndPurge,
    setMobileSidebarOpen,
  } = useAppStore();
  const {
    syncStatus,
    lastSyncedAt,
    conflictCheckpoint,
    acceptServerConflictCheckpoint,
  } = useCheckpointStore();

  const currentPageMeta = NAV_PAGES.find((p) => p.id === activeTab) || NAV_PAGES[0];

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 sm:px-4">
      {/* Left: Mobile Menu + Back Button + Page Title */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5">
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(true)}
          className="flex shrink-0 items-center justify-center rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100 lg:hidden"
          aria-label="Mở menu chức năng"
        >
          <Menu className="h-4 w-4" />
        </button>

        {/* Back to previous page button */}
        <button
          type="button"
          disabled={pageHistory.length === 0}
          onClick={goBack}
          title={
            pageHistory.length > 0
              ? 'Quay lại trang trước'
              : 'Chưa có trang trước đó'
          }
          className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 sm:px-2.5"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Quay lại</span>
        </button>

        <h1 className="truncate text-sm font-bold text-slate-900">
          {currentPageMeta.label}
        </h1>
      </div>

      {/* Right: Upload SGK Button + Cloud Sync Pill + User Profile OR Login/Register */}
      <div className="flex shrink-0 items-center gap-2">
        {user && (
          <button
            type="button"
            onClick={() => setUploadDrawerOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
            title="Tải SGK PDF lên tài khoản hoặc mở tủ sách đã lưu"
          >
            <Plus className="h-3.5 w-3.5" />
            <FileUp className="h-3.5 w-3.5 sm:hidden" />
            <span className="hidden sm:inline">Tải SGK PDF</span>
          </button>
        )}

        {user && syncStatus === 'conflict' && conflictCheckpoint && (
          <button
            type="button"
            onClick={() => acceptServerConflictCheckpoint()}
            className="flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-200"
            title="Tài khoản này vừa có tiến trình mới hơn trên thiết bị khác"
          >
            <AlertTriangle className="h-3 w-3 text-amber-700" />
            <span className="hidden sm:inline">Thiết bị khác mới hơn — Tải bản mới nhất</span>
            <span className="sm:hidden">Đồng bộ mới</span>
          </button>
        )}

        {user && syncStatus !== 'conflict' && (
          <span
            className={`hidden items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold md:inline-flex ${
              syncStatus === 'saving'
                ? 'bg-indigo-50 text-indigo-700'
                : syncStatus === 'offline_retry'
                  ? 'bg-amber-50 text-amber-800'
                  : 'bg-slate-100 text-slate-600'
            }`}
          >
            {syncStatus === 'saving' ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Đang lưu tiến trình...</span>
              </>
            ) : syncStatus === 'offline_retry' ? (
              <>
                <CloudOff className="h-3 w-3 text-amber-600" />
                <span>Mất mạng — chờ tự đồng bộ</span>
              </>
            ) : (
              <>
                <Cloud className="h-3 w-3 text-emerald-600" />
                <span>
                  {lastSyncedAt
                    ? `Đã lưu lúc ${new Date(lastSyncedAt).toLocaleTimeString('vi-VN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : 'Đã đồng bộ Cloud'}
                </span>
              </>
            )}
          </span>
        )}

        {user ? (
          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 sm:flex">
              <User className="h-3.5 w-3.5" />
              <span className="max-w-[120px] truncate">{user.fullName || user.email}</span>
            </div>
            <button
              type="button"
              onClick={() => void logoutAndPurge()}
              title="Đăng xuất và xóa cache cá nhân"
              className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-600"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Đăng xuất</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>Đăng nhập / Đăng ký</span>
          </button>
        )}
      </div>
    </header>
  );
};
