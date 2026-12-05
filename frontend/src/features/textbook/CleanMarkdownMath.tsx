import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

interface HastTextNode {
  type: 'text';
  value?: string;
}

interface HastElementNode {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

interface HastRootNode {
  type: 'root';
  children?: HastNode[];
}

type HastNode = HastRootNode | HastElementNode | HastTextNode | { type: string; children?: HastNode[] };

function readClasses(props?: Record<string, unknown>): string[] {
  if (!props) return [];
  const raw = props.className;
  if (Array.isArray(raw)) {
    return raw.map((c) => String(c));
  }
  if (typeof raw === 'string') {
    return raw.split(/\s+/).filter(Boolean);
  }
  return [];
}

function collectText(node: HastNode): string {
  if (node.type === 'text') {
    return (node as HastTextNode).value || '';
  }
  const children = (node as { children?: HastNode[] }).children;
  if (!Array.isArray(children)) return '';
  return children.map(collectText).join('');
}

function findAnnotationLatex(node: HastNode): string | null {
  if (node.type === 'element') {
    const el = node as HastElementNode;
    if (
      el.tagName === 'annotation' &&
      el.properties?.encoding === 'application/x-tex'
    ) {
      return collectText(el).trim();
    }
  }
  const children = (node as { children?: HastNode[] }).children;
  if (!Array.isArray(children)) return null;
  for (const child of children) {
    const found = findAnnotationLatex(child);
    if (found !== null) return found;
  }
  return null;
}

function walkHastForRawLatex(node: HastNode, insideDisplayMath = false): void {
  if (node.type === 'element') {
    const el = node as HastElementNode;
    const classes = readClasses(el.properties);
    const isDisplay = classes.includes('katex-display');
    const isKatex = classes.includes('katex');

    if (isDisplay) {
      const rawLatex = findAnnotationLatex(el);
      el.properties = el.properties || {};
      if (rawLatex !== null) {
        el.properties['data-raw-latex'] = rawLatex;
      }
      el.properties['data-math-display'] = 'true';
      el.properties.className = Array.from(
        new Set([...classes, 'max-w-full', 'overflow-x-auto', 'py-1'])
      );
      if (Array.isArray(el.children)) {
        el.children.forEach((child) => walkHastForRawLatex(child, true));
      }
      return;
    }

    if (isKatex && !insideDisplayMath) {
      const rawLatex = findAnnotationLatex(el);
      el.properties = el.properties || {};
      if (rawLatex !== null) {
        el.properties['data-raw-latex'] = rawLatex;
      }
      el.properties['data-math-display'] = 'false';
      return;
    }
  }

  const children = (node as { children?: HastNode[] }).children;
  if (Array.isArray(children)) {
    children.forEach((child) => walkHastForRawLatex(child, insideDisplayMath));
  }
}

/**
 * Custom rehype plugin running after rehype-katex:
 * extracts original LaTeX from KaTeX's `<annotation encoding="application/x-tex">`
 * and attaches `data-raw-latex` + `data-math-display` to each rendered math container.
 */
export function rehypeAttachRawLatex() {
  return (tree: HastRootNode) => {
    walkHastForRawLatex(tree, false);
  };
}

/**
 * Extract selected text from the DOM while recovering original `$...$` / `$$...$$`
 * LaTeX from `[data-raw-latex]` or KaTeX `<annotation encoding="application/x-tex">` nodes.
 */
export function extractSelectionWithRawLatex(selection: Selection | null): string {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return '';
  }

  try {
    const range = selection.getRangeAt(0);
    const container = document.createElement('div');
    container.appendChild(range.cloneContents());

    const readLatex = (el: Element): string => {
      const attr = el.getAttribute('data-raw-latex');
      if (attr && attr.trim()) return attr.trim();
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      return ann?.textContent?.trim() || '';
    };

    // 1. Replace display math blocks first (outer `.katex-display` removes inner `.katex`)
    const displayNodes = Array.from(
      container.querySelectorAll('[data-math-display="true"], .katex-display')
    );
    displayNodes.forEach((el) => {
      const raw = readLatex(el);
      if (raw) {
        const textNode = document.createTextNode(`\n$$${raw}$$\n`);
        el.parentNode?.replaceChild(textNode, el);
      }
    });

    // 2. Replace inline math elements
    const inlineNodes = Array.from(
      container.querySelectorAll('[data-raw-latex], .katex')
    );
    inlineNodes.forEach((el) => {
      if (!container.contains(el)) return;
      const raw = readLatex(el);
      if (raw) {
        const textNode = document.createTextNode(`$${raw}$`);
        el.parentNode?.replaceChild(textNode, el);
      }
    });

    const extracted = (container.textContent || '')
      .normalize('NFC')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (extracted) return extracted;
  } catch {
    // Fallback cleanly to selection string
  }

  return (selection.toString() || '').normalize('NFC').trim();
}

export interface CleanMarkdownMathProps {
  content: string;
  className?: string;
}

/**
 * Safely renders cleaned textbook Markdown + KaTeX math using
 * `react-markdown` + `remark-math` + `rehype-katex` (`throwOnError: false`).
 * Never uses raw `dangerouslySetInnerHTML`, so expressions like `f'(x) < 0`
 * or `f'(x) > 0` are never misparsed as HTML tags.
 */
export const CleanMarkdownMath: React.FC<CleanMarkdownMathProps> = ({
  content,
  className = '',
}) => {
  // Ensure single-line `$$...$$` on its own line parses as true display math in remark-math
  const normalized = (content || '')
    .normalize('NFC')
    .replace(/\\n(?![a-zA-Z])/g, '\n')
    .replace(/(^|\n)[ \t]*\$\$([^\n]+?)\$\$[ \t]*(?=\n|$)/g, (_, prefix: string, expr: string) => {
      return `${prefix}$$\n${expr.trim()}\n$$`;
    });

  return (
    <div className={`text-sm leading-relaxed text-slate-800 break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }], rehypeAttachRawLatex]}
        components={{
          p: ({ children }) => <p className="my-1.5 leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="my-1.5 space-y-1.5">{children}</ul>,
          ol: ({ children }) => (
            <ol className="my-1.5 list-decimal space-y-1.5 pl-5">{children}</ol>
          ),
          li: ({ children }) => (
            <li className="flex items-start gap-2">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
              <div className="min-w-0 flex-1">{children}</div>
            </li>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-900">{children}</strong>
          ),
          table: ({ children }) => (
            <div className="my-2 max-w-full overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border-b border-slate-200 px-2 py-1.5 font-semibold text-slate-700">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-slate-100 px-2 py-1.5 text-slate-700">{children}</td>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
};
