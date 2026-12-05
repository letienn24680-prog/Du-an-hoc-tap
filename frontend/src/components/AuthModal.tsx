import React, { useState } from 'react';
import { X, ShieldCheck, BookOpen, Sparkles } from 'lucide-react';
import {
  hasAnyLocalAccount,
  loginLocalAccount,
  registerLocalAccount,
} from '../lib/localAuth';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { useAppStore } from '../store/useAppStore';

interface AuthFormCardProps {
  isGate?: boolean;
  onClose?: () => void;
}

const AuthFormCard: React.FC<AuthFormCardProps> = ({ isGate = false, onClose }) => {
  const { setUser, setAuthModalOpen, navigateTo } = useAppStore();
  const [mode, setMode] = useState<'login' | 'signup'>(() =>
    hasAnyLocalAccount() ? 'login' : 'signup'
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      if (supabase && isSupabaseConfigured) {
        if (mode === 'signup') {
          const { data, error: signUpErr } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
              data: { full_name: fullName.trim() || email.split('@')[0] },
            },
          });
          if (signUpErr) throw signUpErr;
          if (data.user && data.session) {
            setUser({
              id: data.user.id,
              email: data.user.email || email,
              fullName: fullName.trim() || email.split('@')[0],
            });
            setAuthModalOpen(false);
            navigateTo('tutor', { replace: true });
          } else {
            setMessage('Đã gửi email xác nhận! Hãy kiểm tra hộp thư để kích hoạt tài khoản.');
          }
        } else {
          const { data, error: signInErr } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          });
          if (signInErr) throw signInErr;
          if (data.user) {
            setUser({
              id: data.user.id,
              email: data.user.email || email,
              fullName:
                (data.user.user_metadata?.full_name as string | undefined) ||
                (data.user.email || 'Học sinh').split('@')[0],
            });
            setAuthModalOpen(false);
            navigateTo('tutor', { replace: true });
          }
        }
      } else {
        // Persistent Local Account session (SHA-256 hashed in browser storage)
        const profile =
          mode === 'signup'
            ? await registerLocalAccount(fullName, email, password)
            : await loginLocalAccount(email, password);
        setUser(profile);
        setAuthModalOpen(false);
        navigateTo('tutor', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Xác thực thất bại. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setMessage(null);
    if (!supabase || !isSupabaseConfigured) {
      setError('Cần cấu hình Supabase (VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY) để đăng nhập Google.');
      return;
    }
    setLoading(true);
    try {
      const { error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin },
      });
      if (oauthErr) throw oauthErr;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể đăng nhập bằng Google.');
      setLoading(false);
    }
  };

  return (
    <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            {isGate ? <BookOpen className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {mode === 'signup' ? 'Đăng ký tài khoản StudySGK AI' : 'Đăng nhập StudySGK AI'}
            </h2>
            <p className="text-[11px] text-slate-500">
              {isGate
                ? 'Đăng ký hoặc đăng nhập để mở không gian học Vấn đáp AI'
                : 'Đăng nhập để lưu tiến độ & kho lỗi sai cá nhân'}
            </p>
          </div>
        </div>

        {!isGate && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Mode Tabs */}
      <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-bold">
        <button
          type="button"
          onClick={() => {
            setMode('signup');
            setError(null);
            setMessage(null);
          }}
          className={`rounded-lg py-2 transition ${
            mode === 'signup' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
          }`}
        >
          Đăng ký mới
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('login');
            setError(null);
            setMessage(null);
          }}
          className={`rounded-lg py-2 transition ${
            mode === 'login' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
          }`}
        >
          Đăng nhập
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        {mode === 'signup' && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Họ và tên</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Nguyễn Minh Anh"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500"
            />
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">Email</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="hocsinh@example.com"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-700">Mật khẩu</label>
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Ít nhất 6 ký tự"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500"
          />
        </div>

        {error && (
          <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>
        )}
        {message && (
          <div className="rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {message}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          <span>
            {loading
              ? 'Đang xử lý...'
              : mode === 'signup'
                ? 'Đăng ký & Đồng bộ đám mây'
                : 'Đăng nhập & Đồng bộ đám mây'}
          </span>
        </button>

        {isSupabaseConfigured && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGoogleLogin()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <span>Tiếp tục với Google (Cloud Sync)</span>
          </button>
        )}
      </form>

      <p className="mt-4 text-center text-[11px] text-slate-500">
        100% dữ liệu SGK, bài làm dở và lỗi sai được gắn cứng vào tài khoản Supabase — đồng bộ trên mọi thiết bị.
      </p>
    </div>
  );
};

export const AuthGateScreen: React.FC = () => {
  return (
    <div className="flex h-[100dvh] w-full flex-col items-center justify-center overflow-y-auto bg-gradient-to-br from-indigo-50 via-white to-slate-100 p-4">
      <div className="mb-4 text-center">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700">
          <Sparkles className="h-3.5 w-3.5" />
          StudySGK AI — Gia sư ôn tập SGK thông minh
        </span>
      </div>
      <AuthFormCard isGate />
    </div>
  );
};

export const AuthModal: React.FC = () => {
  const { authModalOpen, setAuthModalOpen } = useAppStore();
  if (!authModalOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
      <AuthFormCard onClose={() => setAuthModalOpen(false)} />
    </div>
  );
};
