import React from 'react';
import { Volume2, Mic, Loader2, Pause } from 'lucide-react';

export type TutorVisualState = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VoiceAvatarProps {
  state: TutorVisualState;
  audioLevel: number; // 0..1
  compact?: boolean;
}

const STATE_INFO: Record<
  TutorVisualState,
  { label: string; ringColor: string; bgColor: string; badgeClass: string }
> = {
  idle: {
    label: 'Tạm dừng',
    ringColor: 'border-slate-300',
    bgColor: 'bg-slate-100 text-slate-600',
    badgeClass: 'bg-slate-100 text-slate-700',
  },
  listening: {
    label: 'Đang nghe',
    ringColor: 'border-emerald-400',
    bgColor: 'bg-emerald-600 text-white',
    badgeClass: 'bg-emerald-100 text-emerald-800',
  },
  thinking: {
    label: 'Đang suy nghĩ',
    ringColor: 'border-amber-400',
    bgColor: 'bg-amber-500 text-white',
    badgeClass: 'bg-amber-100 text-amber-800',
  },
  speaking: {
    label: 'Đang giảng',
    ringColor: 'border-indigo-500',
    bgColor: 'bg-indigo-600 text-white',
    badgeClass: 'bg-indigo-100 text-indigo-800',
  },
};

export const VoiceAvatar: React.FC<VoiceAvatarProps> = ({
  state,
  audioLevel,
  compact = false,
}) => {
  const meta = STATE_INFO[state];
  const scale = 1 + Math.min(0.45, audioLevel * 0.45);

  if (compact) {
    return (
      <div className="flex items-center gap-2.5">
        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
          <div
            style={{ transform: `scale(${scale})` }}
            className={`absolute inset-0 rounded-full border-2 transition-transform duration-75 ${meta.ringColor} ${
              state === 'idle' ? 'opacity-40' : 'opacity-85'
            }`}
          />
          <div
            style={{ transform: `scale(${1 + audioLevel * 0.18})` }}
            className={`relative flex h-9 w-9 items-center justify-center rounded-full shadow-sm transition-transform duration-75 ${meta.bgColor}`}
          >
            {state === 'listening' && <Mic className="h-4 w-4" />}
            {state === 'thinking' && <Loader2 className="h-4 w-4 animate-spin" />}
            {state === 'speaking' && <Volume2 className="h-4 w-4" />}
            {state === 'idle' && <Pause className="h-4 w-4" />}
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-slate-500">Gia sư AI</p>
          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}>
            {meta.label}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-2">
      <div className="relative flex h-24 w-24 items-center justify-center">
        {/* Reactive outer sound wave ring */}
        <div
          style={{ transform: `scale(${scale})` }}
          className={`absolute inset-0 rounded-full border-4 transition-transform duration-75 ${meta.ringColor} ${
            state === 'idle' ? 'opacity-40' : 'opacity-80'
          }`}
        />
        <div
          style={{ transform: `scale(${1 + audioLevel * 0.22})` }}
          className={`relative flex h-16 w-16 items-center justify-center rounded-full shadow-md transition-transform duration-75 ${meta.bgColor}`}
        >
          {state === 'listening' && <Mic className="h-7 w-7" />}
          {state === 'thinking' && <Loader2 className="h-7 w-7 animate-spin" />}
          {state === 'speaking' && <Volume2 className="h-7 w-7" />}
          {state === 'idle' && <Pause className="h-6 w-6" />}
        </div>
      </div>

      <span className={`mt-2 rounded-full px-3 py-0.5 text-[11px] font-bold ${meta.badgeClass}`}>
        {meta.label}
      </span>
    </div>
  );
};
