import React, { useEffect } from 'react';
import { CommandBar } from '../features/textbook/CommandBar';
import { MyTextbooksDrawer } from '../features/textbook/MyTextbooksDrawer';
import { supabase } from '../lib/supabase';
import { useAppStore } from '../store/useAppStore';
import { useTextbookStore } from '../store/useTextbookStore';
import type { WorkspaceTab } from '../types';
import { AccountSwitchGuard } from './AccountSwitchGuard';
import { AuthGateScreen, AuthModal } from './AuthModal';
import { Header } from './Header';
import { MobileBottomBar } from './MobileBottomBar';
import { Sidebar } from './Sidebar';

interface AppShellProps {
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const {
    user,
    activeTab,
    navigateTo,
  } = useAppStore();

  // Persist user_workspace_state active tab to Cloud for cross-device resume
  useEffect(() => {
    if (!supabase || !user) return;
    const id = window.setTimeout(() => {
      void supabase
        ?.from('user_workspace_state')
        .upsert(
          {
            user_id: user.id,
            active_tab: activeTab,
            active_pdf_page: useTextbookStore.getState().currentPdfPage || 1,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id' }
        );
    }, 1500);
    return () => window.clearTimeout(id);
  }, [activeTab, user]);

  // Sync browser Back/Forward button (popstate) with activeTab
  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      const stateTab = (ev.state as { tab?: WorkspaceTab } | null)?.tab;
      const pathTab = window.location.pathname.replace(/^\/+/, '').split('/')[0] as WorkspaceTab;
      const next = stateTab || pathTab || 'tutor';
      if (['tutor', 'resume', 'textbook', 'exam', 'studio', 'dashboard'].includes(next)) {
        navigateTo(next, { fromPopState: true, replace: true });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [navigateTo]);

  return (
    <AccountSwitchGuard>
      {/* Strict Account-Only Auth Gate: NO Guest Mode */}
      {!user ? (
        <AuthGateScreen />
      ) : (
        <div className="flex h-[100dvh] w-full overflow-hidden bg-slate-50">
          <Sidebar />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <Header />
            <CommandBar />

            <main className="min-h-0 flex-1 overflow-hidden bg-slate-50">{children}</main>

            <MobileBottomBar />
          </div>

          <AuthModal />
          <MyTextbooksDrawer />
        </div>
      )}
    </AccountSwitchGuard>
  );
};
