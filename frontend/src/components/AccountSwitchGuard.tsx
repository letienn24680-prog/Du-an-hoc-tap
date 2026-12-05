import React, { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import {
  abortAllInFlightRequests,
  revokeAllTrackedObjectUrls,
} from '../lib/api';
import { getSavedLocalSession } from '../lib/localAuth';
import { purgePersonalStorage } from '../lib/storage';
import { supabase } from '../lib/supabase';
import {
  AUTH_SYNC_CHANNEL,
  broadcastAuthSync,
  useAppStore,
} from '../store/useAppStore';
import { useCheckpointStore } from '../store/useCheckpointStore';
import { useCleanerStore } from '../store/useCleanerStore';
import { useExamStore } from '../store/useExamStore';
import { useProgressStore } from '../store/useProgressStore';
import { useSelfStudyStore } from '../store/useSelfStudyStore';
import { useStudioStore } from '../store/useStudioStore';
import { useTextbookStore } from '../store/useTextbookStore';
import { useTutorStore } from '../store/useTutorStore';
import type { AuthUserProfile, WorkspaceTab } from '../types';

function wipeClientStateForSwitch() {
  abortAllInFlightRequests();
  window.dispatchEvent(new CustomEvent('studysgk:force-stop-media'));
  revokeAllTrackedObjectUrls();
  purgePersonalStorage();
  useTextbookStore.getState().resetStore();
  useCleanerStore.getState().resetStore();
  useExamStore.getState().resetStore();
  useTutorStore.getState().resetStore();
  useStudioStore.getState().resetStore();
  useProgressStore.getState().resetStore();
  useCheckpointStore.getState().resetStore();
  useSelfStudyStore.getState().resetStore();
}

async function restoreWorkspaceStateFromCloud(userId: string) {
  if (!supabase) return;
  try {
    const { data } = await supabase
      .from('user_workspace_state')
      .select('active_tab, active_pdf_page, collapsed_chapter_ids')
      .eq('user_id', userId)
      .maybeSingle();

    if (data?.active_tab) {
      const tab = data.active_tab as WorkspaceTab;
      if (['tutor', 'resume', 'textbook', 'exam', 'studio', 'dashboard'].includes(tab)) {
        useAppStore.getState().navigateTo(tab, { replace: true });
      }
    }
    if (typeof data?.active_pdf_page === 'number' && data.active_pdf_page >= 1) {
      useTextbookStore.getState().setCurrentPdfPage(data.active_pdf_page);
    }
    if (Array.isArray(data?.collapsed_chapter_ids)) {
      useCleanerStore
        .getState()
        .hydrateCollapsedChapterIds(
          data.collapsed_chapter_ids.filter((x): x is string => typeof x === 'string')
        );
    }
  } catch {
    // Table may not exist yet before schema execution
  }
}

export const AccountSwitchGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { setUser, navigateTo } = useAppStore();
  const loadFromSupabase = useProgressStore((s) => s.loadFromSupabase);
  const fetchCheckpoints = useCheckpointStore((s) => s.fetchCheckpoints);
  const flushPendingRetries = useCheckpointStore((s) => s.flushPendingRetries);

  const [isSwitching, setIsSwitching] = useState(false);
  const currentUidRef = useRef<string | null>(useAppStore.getState().user?.id || null);

  const applyAccountTransition = async (nextProfile: AuthUserProfile | null, fromBroadcast = false) => {
    const prevUid = currentUidRef.current;
    const nextUid = nextProfile?.id || null;

    if (prevUid === nextUid && !fromBroadcast) {
      if (nextUid) {
        await Promise.all([
          loadFromSupabase(nextUid),
          fetchCheckpoints(),
          useSelfStudyStore.getState().hydrateFromSupabaseCheckpoint(nextUid),
        ]);
      }
      return;
    }

    // 1. Immediately block render so zero data of old user can flash
    setIsSwitching(true);

    // 2 & 3. Cancel in-flight APIs, kill mic/AudioContext/WS, revoke object URLs, wipe all Zustand stores & storage
    wipeClientStateForSwitch();
    currentUidRef.current = nextUid;
    setUser(nextProfile);

    if (!fromBroadcast) {
      broadcastAuthSync(nextProfile ? 'ACCOUNT_SWITCH' : 'SIGNED_OUT', nextUid);
    }

    if (!nextProfile) {
      navigateTo('tutor', { replace: true });
      setIsSwitching(false);
      return;
    }

    // 4. Only after full cleanup, hydrate new account exclusively from Cloud DB
    await Promise.all([
      loadFromSupabase(nextProfile.id),
      fetchCheckpoints(),
      restoreWorkspaceStateFromCloud(nextProfile.id),
      useSelfStudyStore.getState().hydrateFromSupabaseCheckpoint(nextProfile.id),
    ]);
    setIsSwitching(false);
  };

  useEffect(() => {
    const onOnline = () => {
      void flushPendingRetries();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushPendingRetries]);

  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
        channel.onmessage = async (ev: MessageEvent<{ type: string; userId: string | null }>) => {
          const payload = ev.data;
          if (!payload) return;
          if (payload.type === 'SIGNED_OUT') {
            await applyAccountTransition(null, true);
          } else if (
            payload.type === 'ACCOUNT_SWITCH' &&
            payload.userId &&
            payload.userId !== currentUidRef.current
          ) {
            if (supabase) {
              const { data } = await supabase.auth.getSession();
              const u = data.session?.user;
              if (u) {
                await applyAccountTransition(
                  {
                    id: u.id,
                    email: u.email || '',
                    fullName:
                      (u.user_metadata?.full_name as string | undefined) ||
                      (u.email || '').split('@')[0],
                  },
                  true
                );
              }
            }
          }
        };
      } catch {
        // Ignore BroadcastChannel error
      }
    }

    if (!supabase) {
      const localUser = getSavedLocalSession();
      if (localUser) {
        currentUidRef.current = localUser.id;
        setUser(localUser);
      }
      return () => {
        channel?.close();
      };
    }

    supabase.auth.getSession().then(({ data }) => {
      const u = data.session?.user;
      if (u) {
        void applyAccountTransition({
          id: u.id,
          email: u.email || '',
          fullName:
            (u.user_metadata?.full_name as string | undefined) || (u.email || '').split('@')[0],
        });
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      const u = session?.user;
      if (event === 'SIGNED_OUT' || !u) {
        void applyAccountTransition(null);
        return;
      }
      void applyAccountTransition({
        id: u.id,
        email: u.email || '',
        fullName:
          (u.user_metadata?.full_name as string | undefined) || (u.email || '').split('@')[0],
      });
    });

    return () => {
      listener.subscription.unsubscribe();
      channel?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (isSwitching) {
    return (
      <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-slate-50 p-4 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
          <span>Đang làm sạch phiên & đồng bộ tài khoản đám mây...</span>
        </div>
        <p className="text-xs text-slate-500">
          Cách ly dữ liệu an toàn trước khi nạp không gian học tập mới.
        </p>
      </div>
    );
  }

  return <>{children}</>;
};
