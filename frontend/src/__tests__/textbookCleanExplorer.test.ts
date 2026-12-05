// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CleanMarkdownMath,
  extractSelectionWithRawLatex,
} from '../features/textbook/CleanMarkdownMath';
import {
  computeSmartInitialCollapsedChapters,
  extractVolumeLabel,
  isTheoryLessonVisible,
  makeChapterCollapseKey,
} from '../features/textbook/TextbookCleanExplorer';
import { useCleanerStore } from '../store/useCleanerStore';

describe('TextbookCleanExplorer helpers & markdown/LaTeX preservation', () => {
  beforeEach(() => {
    useCleanerStore.getState().resetStore();
  });

  it('filters out exercise-only, chapter-review, and experiential sections while keeping theory lessons', () => {
    expect(isTheoryLessonVisible('Bài 1: Tính đơn điệu và cực trị của hàm số')).toBe(true);
    expect(isTheoryLessonVisible('Bài tập cuối chương I')).toBe(false);
    expect(isTheoryLessonVisible('Bài tập cuối chương 3')).toBe(false);
    expect(isTheoryLessonVisible('Ôn tập chương I')).toBe(false);
    expect(isTheoryLessonVisible('Ôn tập chương 4: Nguyên hàm và tích phân')).toBe(false);
    expect(isTheoryLessonVisible('Bài tập ôn tập chương 2')).toBe(false);
    expect(isTheoryLessonVisible('Hoạt động thực hành trải nghiệm: Khảo sát hàm số')).toBe(false);
    expect(isTheoryLessonVisible('Hoạt động thực hành và trải nghiệm')).toBe(false);
  });

  it('extracts Tập 1 / Tập 2 volume markers cleanly', () => {
    expect(extractVolumeLabel('Chương 1 (Tập 1): Ứng dụng đạo hàm')).toBe('Tập 1');
    expect(extractVolumeLabel('Tập 2 - Chương 4: Nguyên hàm và tích phân')).toBe('Tập 2');
    expect(extractVolumeLabel('Chương 2: Tọa độ trong không gian')).toBeNull();
  });

  it('computes smart initial collapse: opens all if <= 4 chapters, preserves active chapter if > 4', () => {
    const fourChapters = [1, 2, 3, 4].map((i) => ({
      key: makeChapterCollapseKey('book1', i),
      lessons: [{ id: `l_${i}_1` }, { id: `l_${i}_2` }],
    }));
    expect(computeSmartInitialCollapsedChapters(fourChapters, [])).toEqual([]);

    const sixChapters = [1, 2, 3, 4, 5, 6].map((i) => ({
      key: makeChapterCollapseKey('book1', i),
      lessons: [{ id: `l_${i}_1` }, { id: `l_${i}_2` }, { id: `l_${i}_3` }, { id: `l_${i}_4` }],
    }));

    const collapsed = computeSmartInitialCollapsedChapters(sixChapters, ['l_3_2']);
    expect(collapsed).not.toContain('book1::ch_3');
    expect(collapsed).toContain('book1::ch_2');
    expect(collapsed).toContain('book1::ch_5');
  });

  it('persists collapsedChapterIds across overview -> detail -> overview screen switches and resets cleanly', () => {
    const store = useCleanerStore.getState();
    store.toggleChapterCollapsed('book1::ch_2');
    store.toggleChapterCollapsed('book1::ch_4');
    expect(useCleanerStore.getState().collapsedChapterIds).toEqual([
      'book1::ch_2',
      'book1::ch_4',
    ]);

    useCleanerStore.getState().setExplorerScreen('detail');
    expect(useCleanerStore.getState().explorerScreen).toBe('detail');
    expect(useCleanerStore.getState().collapsedChapterIds).toEqual([
      'book1::ch_2',
      'book1::ch_4',
    ]);

    useCleanerStore.getState().setExplorerScreen('overview');
    expect(useCleanerStore.getState().collapsedChapterIds).toEqual([
      'book1::ch_2',
      'book1::ch_4',
    ]);

    useCleanerStore.getState().resetStore();
    expect(useCleanerStore.getState().collapsedChapterIds).toEqual([]);
    expect(useCleanerStore.getState().explorerScreen).toBe('overview');
  });

  it('renders inequalities like f\'(x) < 0 and f\'(x) > 0 via react-markdown + rehype-katex with data-raw-latex', () => {
    const md =
      "Nếu $f'(x) < 0$ với mọi $x \\in K$ thì nghịch biến, và nếu $f'(x) > 0$ thì đồng biến.\n\n$$\\int_a^b f(x)\\,dx = F(b) - F(a)$$";
    const html = renderToStaticMarkup(React.createElement(CleanMarkdownMath, { content: md }));

    expect(html).toContain('nghịch biến');
    expect(html).toContain('đồng biến');
    expect(html).toContain('data-raw-latex');
    expect(html).toContain("f&#x27;(x) &lt; 0");
    expect(html).toContain('overflow-x-auto');
  });

  it('recovers original raw LaTeX ($...$ and $$...$$) from DOM selection instead of fragmented KaTeX spans', () => {
    document.body.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <p>
        Nếu <span class="katex" data-raw-latex="f'(x) &lt; 0" data-math-display="false"><span class="katex-html">f ′ ( x ) &lt; 0</span></span> thì nghịch biến:
      </p>
      <span class="katex-display" data-raw-latex="\\int_a^b f(x)\\,dx" data-math-display="true"><span class="katex"><span class="katex-html">∫ a b f(x) dx</span></span></span>
    `;
    document.body.appendChild(wrapper);

    const range = document.createRange();
    range.selectNodeContents(wrapper);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    const extracted = extractSelectionWithRawLatex(sel);
    expect(extracted).toContain("$f'(x) < 0$");
    expect(extracted).toContain('$$\\int_a^b f(x)\\,dx$$');
  });
});
