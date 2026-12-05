import React, { useState } from 'react';
import { CloudUpload, CheckCircle2, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useProgressStore } from '../store/useProgressStore';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from '../lib/storage';

export const GuestSyncBanner: React.FC = () => {
  const user = useAppStore((s) => s.user);
  const { hasUnsyncedGuestData, isSyncing, syncGuestDataToSupabase } = useProgressStore();
  const [dismissed, setDismissed] = useState(() =>
    readStorageJson<boolean>(STORAGE_KEYS.GUEST_SYNC_DISMISSED, false)
  );
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  if (!user || (!hasUnsyncedGuestData && !syncMsg) || dismissed) {
    return null;
  }

  const handleSync = async () => {
    const res = await syncGuestDataToSupabase(user.id);
    setSyncMsg(`Đã đồng bộ ${res.syncedAttempts} bài làm & ${res.syncedMistakes} câu lỗi sai lên tài khoản.`);
  };

  const handleDismiss = () => {
    writeStorageJson(STORAGE_KEYS.GUEST_SYNC_DISMISSED, true);
    setDismissed(true);
  };

  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-indigo-100 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
      <div className="flex items-center gap-2">
        {syncMsg ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        ) : (
          <CloudUpload className="h-4 w-4 shrink-0 text-indigo-600" />
        )}
        <span>
          {syncMsg ||
            'Bạn có dữ liệu học tạm từ Chế độ Khách. Đồng bộ ngay lên tài khoản Supabase?'}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!syncMsg && (
          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void handleSync()}
            className="rounded-lg bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {isSyncing ? 'Đang đồng bộ...' : 'Đồng bộ dữ liệu học tạm lên tài khoản'}
          </button>
        )}
        <button
          type="button"
          onClick={handleDismiss}
          className="rounded p-1 text-indigo-500 hover:bg-indigo-100"
          aria-label="Đóng thông báo"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
