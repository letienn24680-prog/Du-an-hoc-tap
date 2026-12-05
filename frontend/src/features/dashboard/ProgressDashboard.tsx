import React, { useMemo } from 'react';
import {
  Flame,
  ClipboardCheck,
  Target,
  AlertTriangle,
  BookOpen,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { calculateStreak, getLocalDateString, safeDivide } from '../../lib/dateUtils';
import { useProgressStore } from '../../store/useProgressStore';

export const ProgressDashboard: React.FC = () => {
  const { attempts, mistakes, studyDates } = useProgressStore();
  const todayStr = getLocalDateString();

  const streak = useMemo(() => calculateStreak(studyDates, todayStr), [studyDates, todayStr]);
  const totalExams = attempts.length;

  const avgAccuracyPercent = useMemo(() => {
    const totalEarned = attempts.reduce((acc, a) => acc + a.score, 0);
    const totalMax = attempts.reduce((acc, a) => acc + a.maxScore, 0);
    return Math.round(safeDivide(totalEarned, totalMax, 0) * 1000) / 10;
  }, [attempts]);

  const dueCount = useMemo(
    () => mistakes.filter((m) => m.nextReviewAt <= todayStr).length,
    [mistakes, todayStr]
  );

  // Accuracy chart by Subject/Chapter
  const chartData = useMemo(() => {
    const map = new Map<string, { name: string; earned: number; max: number; exams: number }>();
    for (const a of attempts) {
      const key = a.subject || 'Chưa phân loại';
      const curr = map.get(key) || { name: key, earned: 0, max: 0, exams: 0 };
      curr.earned += a.score;
      curr.max += a.maxScore;
      curr.exams += 1;
      map.set(key, curr);
    }
    return Array.from(map.values()).map((entry) => ({
      name: entry.name,
      accuracy: Math.round(safeDivide(entry.earned, entry.max, 0) * 100),
      exams: entry.exams,
    }));
  }, [attempts]);

  // Top 3 weakest SGK sections by mistake wrongCount
  const topWeakSections = useMemo(() => {
    const grouped = new Map<
      string,
      { subject: string; chapter: string; totalWrong: number; items: number }
    >();
    for (const m of mistakes) {
      const ch = m.chapter || 'Kiến thức chung';
      const key = `${m.subject}::${ch}`;
      const curr = grouped.get(key) || {
        subject: m.subject,
        chapter: ch,
        totalWrong: 0,
        items: 0,
      };
      curr.totalWrong += m.wrongCount;
      curr.items += 1;
      grouped.set(key, curr);
    }
    return Array.from(grouped.values())
      .sort((a, b) => b.totalWrong - a.totalWrong)
      .slice(0, 3);
  }, [mistakes]);

  const hasAnyData = attempts.length > 0 || mistakes.length > 0;

  return (
    <div className="space-y-4">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Flame className="h-4 w-4 text-orange-500" />
            <span>Chuỗi ngày học</span>
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{streak} ngày</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <ClipboardCheck className="h-4 w-4 text-indigo-600" />
            <span>Tổng đề đã làm</span>
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{totalExams}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Target className="h-4 w-4 text-emerald-600" />
            <span>Tỷ lệ đúng TB</span>
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{avgAccuracyPercent}%</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <span>Đến hạn ôn</span>
          </div>
          <p className="mt-1.5 text-2xl font-bold text-slate-900">{dueCount} câu</p>
        </div>
      </div>

      {!hasAnyData ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <BookOpen className="mx-auto h-9 w-9 text-indigo-500" />
          <h3 className="mt-2 text-sm font-bold text-slate-900">
            Chưa có dữ liệu — Hãy chọn 1 đoạn SGK để bắt đầu
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            Khi bạn làm đề ở tab <strong>Đề ôn</strong> hoặc luyện <strong>Feynman</strong>, biểu
            đồ tiến độ và danh sách phần hay sai sẽ tự động cập nhật tại đây.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {/* Recharts BarChart */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-bold text-slate-900">Tỷ lệ đúng theo Môn học (%)</h3>
            {chartData.length > 0 ? (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(v: number) => [`${v}%`, 'Tỷ lệ đúng']} />
                    <Bar dataKey="accuracy" fill="#4f46e5" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="py-12 text-center text-xs text-slate-500">
                Chưa có bài thi nào được nộp.
              </p>
            )}
          </div>

          {/* Top 3 Weakest SGK Sections */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-bold text-slate-900">
              Top 3 phần SGK hay sai nhất cần ôn lại ngay
            </h3>
            {topWeakSections.length > 0 ? (
              <div className="space-y-2.5">
                {topWeakSections.map((sec, idx) => (
                  <div
                    key={`${sec.subject}-${sec.chapter}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-amber-100 bg-amber-50/60 p-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-amber-900">
                        #{idx + 1} • {sec.subject}
                      </p>
                      <p className="truncate text-xs text-slate-700">{sec.chapter}</p>
                    </div>
                    <span className="shrink-0 rounded-lg bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-700">
                      {sec.totalWrong} lượt sai
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-12 text-center text-xs text-slate-500">
                Tuyệt vời! Hiện chưa có phần SGK nào bị sai lặp lại.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
