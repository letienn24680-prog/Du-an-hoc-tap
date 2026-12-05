import { describe, expect, it } from 'vitest';
import { normalizeMathMarkdown, tokenizeMathAndInline } from '../components/MathText';
import {
  getSavedLocalSession,
  loginLocalAccount,
  registerLocalAccount,
} from '../lib/localAuth';
import { STORAGE_KEYS } from '../lib/storage';
import { useAppStore } from '../store/useAppStore';
import { useExamStore } from '../store/useExamStore';
import { useProgressStore } from '../store/useProgressStore';
import { useTextbookStore } from '../store/useTextbookStore';

describe('MathText currency guard and logout data purge', () => {
  it('treats $100 and $50.000 as literal text, not KaTeX math', () => {
    const tokens = tokenizeMathAndInline('Giá sách $100 và công thức $x^2 + 1$ hoặc $50.000đ.');
    const mathTokens = tokens.filter((t) => t.type === 'math');
    expect(mathTokens).toHaveLength(1);
    expect(mathTokens[0].value).toBe('x^2 + 1');
  });

  it('normalizes literal \\n sequences without corrupting LaTeX \\neq or \\nu', () => {
    const raw = '# Tiêu đề\\n\\nĐiều kiện $x \\neq 0$ và $\\nu > 1$.';
    const normalized = normalizeMathMarkdown(raw);
    expect(normalized).toBe('# Tiêu đề\n\nĐiều kiện $x \\neq 0$ và $\\nu > 1$.');

    const withUpperCase = 'Câu 1\\nCho hai điểm $A(1;2)$ và $x \\neq 0$';
    expect(normalizeMathMarkdown(withUpperCase)).toBe('Câu 1\nCho hai điểm $A(1;2)$ và $x \\neq 0$');
  });

  it('logoutAndPurge resets Zustand state and clears personal localStorage keys', async () => {
    useAppStore.getState().setUser({ id: 'u1', email: 'a@b.com', fullName: 'Minh Anh' });
    useTextbookStore.getState().addSnippet({
      sourceType: 'paste_text',
      subject: 'Toán 12',
      chapter: 'C1',
      lesson: 'B1',
      text: 'Đoạn kiến thức cá nhân',
      label: 'Test',
    });
    useProgressStore.getState().recordStudyActivityToday();
    window.localStorage.setItem(STORAGE_KEYS.EXAM_DRAFT, '{"test":1}');
    window.sessionStorage.setItem('temp_session', 'abc');

    await useAppStore.getState().logoutAndPurge();

    expect(useAppStore.getState().user).toBeNull();
    expect(useAppStore.getState().loggedOutInSession).toBe(true);
    expect(useAppStore.getState().activeTab).toBe('tutor');
    expect(useTextbookStore.getState().cart).toHaveLength(0);
    expect(useExamStore.getState().currentExam).toBeNull();
    expect(useProgressStore.getState().studyDates).toHaveLength(0);
    expect(window.localStorage.getItem(STORAGE_KEYS.TEXTBOOK_CART)).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEYS.EXAM_DRAFT)).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBeNull();
    expect(window.sessionStorage.getItem('temp_session')).toBeNull();
  });

  it('defaults to tutor, tracks page history with goBack(), and persists local auth across logout/login', async () => {
    const app = useAppStore.getState();
    expect(app.activeTab).toBe('tutor');

    app.navigateTo('textbook');
    expect(useAppStore.getState().activeTab).toBe('textbook');
    app.navigateTo('exam');
    expect(useAppStore.getState().activeTab).toBe('exam');

    app.goBack();
    expect(useAppStore.getState().activeTab).toBe('textbook');
    app.goBack();
    expect(useAppStore.getState().activeTab).toBe('tutor');

    const reg = await registerLocalAccount('Minh Anh', 'minhanh@example.com', 'secret123');
    expect(reg.email).toBe('minhanh@example.com');
    expect(getSavedLocalSession()?.email).toBe('minhanh@example.com');

    await useAppStore.getState().logoutAndPurge();
    expect(getSavedLocalSession()).toBeNull();

    const relogin = await loginLocalAccount('minhanh@example.com', 'secret123');
    expect(relogin.fullName).toBe('Minh Anh');
    expect(getSavedLocalSession()?.email).toBe('minhanh@example.com');
  });
});
