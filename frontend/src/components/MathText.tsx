import React from 'react';
import katex from 'katex';

interface MathTextProps {
  content: string;
  className?: string;
}

const CURRENCY_LIKE_RE = /^\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?(?:\s*(?:k|K|đ|VND|USD|usd))?$/;

/**
 * Render LaTeX safely with throwOnError: false so a single malformed formula
 * never crashes or blanks out the page.
 */
export function renderKatexHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return tex;
  }
}

/**
 * Split a line into plain text, inline code, bold/italic, and KaTeX math segments.
 * Currency strings like "$100" or "$50.000" are explicitly NOT treated as math.
 */
export function tokenizeMathAndInline(input: string): Array<
  | { type: 'text'; value: string }
  | { type: 'math'; value: string; display: boolean }
  | { type: 'code'; value: string }
> {
  const tokens: Array<
    | { type: 'text'; value: string }
    | { type: 'math'; value: string; display: boolean }
    | { type: 'code'; value: string }
  > = [];

  let i = 0;
  let buffer = '';

  const flushText = () => {
    if (buffer) {
      tokens.push({ type: 'text', value: buffer });
      buffer = '';
    }
  };

  while (i < input.length) {
    // Escaped dollar \$
    if (input[i] === '\\' && input[i + 1] === '$') {
      buffer += '$';
      i += 2;
      continue;
    }

    // Inline code `...`
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1) {
        flushText();
        tokens.push({ type: 'code', value: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Display math $$...$$
    if (input[i] === '$' && input[i + 1] === '$') {
      const end = input.indexOf('$$', i + 2);
      if (end !== -1) {
        flushText();
        tokens.push({ type: 'math', value: input.slice(i + 2, end), display: true });
        i = end + 2;
        continue;
      }
    }

    // Inline math $...$
    if (input[i] === '$') {
      const rest = input.slice(i + 1);
      // Currency guard: "$100", "$50.000", "$5.50" without closing math expression
      const currencyMatch = rest.match(/^(\d+(?:[.,]\d+)*(?:\s*(?:k|K|USD|VND|đ))?)(?=$|[\s,.;:!?)\]}])/);
      if (currencyMatch) {
        buffer += '$' + currencyMatch[1];
        i += 1 + currencyMatch[1].length;
        continue;
      }

      const end = input.indexOf('$', i + 1);
      if (end !== -1 && end > i + 1) {
        const candidate = input.slice(i + 1, end);
        // Reject if candidate starts with whitespace followed by currency/prose or spans multiple lines
        if (!candidate.includes('\n') && !CURRENCY_LIKE_RE.test(candidate.trim())) {
          flushText();
          tokens.push({ type: 'math', value: candidate, display: false });
          i = end + 1;
          continue;
        }
      }
    }

    buffer += input[i];
    i += 1;
  }

  flushText();
  return tokens;
}

function renderTextFormatting(text: string, keyPrefix: string): React.ReactNode[] {
  // Handle **bold** and *italic* cleanly
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={`${keyPrefix}-i-${idx}`} className="italic text-slate-700">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

/**
 * Convert escaped literal "\n" sequences emitted by some LLMs into real newlines
 * without corrupting LaTeX commands (\neq, \nu, \nabla, \neg, \ni, \notin, \natural, \nexists).
 */
export function normalizeMathMarkdown(input: string): string {
  return (input || '').replace(
    /\\n(?!(?:eq|u|abla|eg|i|otin|atural|exists|ewline|ot|less|gtr|leq|geq|mid|parallel|subset|supset|oindent|ormalsize)\b|[a-z])/g,
    '\n'
  );
}

function renderInlineContent(line: string, keyPrefix: string): React.ReactNode {
  const tokens = tokenizeMathAndInline(line);
  return tokens.map((tok, idx) => {
    if (tok.type === 'code') {
      return (
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-700"
        >
          {tok.value}
        </code>
      );
    }
    if (tok.type === 'math') {
      const html = renderKatexHtml(tok.value, tok.display);
      return tok.display ? (
        <span
          key={`${keyPrefix}-m-${idx}`}
          className="my-2 block overflow-x-auto py-1 text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <span
          key={`${keyPrefix}-m-${idx}`}
          className="inline-block align-middle"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    return <React.Fragment key={`${keyPrefix}-tx-${idx}`}>{renderTextFormatting(tok.value, `${keyPrefix}-${idx}`)}</React.Fragment>;
  });
}

export const MathText: React.FC<MathTextProps> = ({ content, className = '' }) => {
  if (!content) return null;

  const normalized = normalizeMathMarkdown(content);

  // Handle multi-line $$...$$ blocks first
  const blocks = normalized.split(/(\$\$[\s\S]*?\$\$)/g);

  return (
    <div className={`space-y-1.5 leading-relaxed ${className}`}>
      {blocks.map((block, bIdx) => {
        if (block.startsWith('$$') && block.endsWith('$$') && block.length > 4) {
          const tex = block.slice(2, -2);
          return (
            <div
              key={`blk-${bIdx}`}
              className="my-2 overflow-x-auto py-1 text-center"
              dangerouslySetInnerHTML={{ __html: renderKatexHtml(tex, true) }}
            />
          );
        }

        const lines = block.split('\n');
        return lines.map((line, lIdx) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={`ln-${bIdx}-${lIdx}`} className="h-1" />;

          if (/^-{3,}$/.test(trimmed)) {
            return <hr key={`ln-${bIdx}-${lIdx}`} className="my-2 border-slate-200" />;
          }
          if (trimmed.startsWith('### ')) {
            return (
              <h4 key={`ln-${bIdx}-${lIdx}`} className="mt-2 text-sm font-bold text-slate-900">
                {renderInlineContent(trimmed.slice(4), `${bIdx}-${lIdx}`)}
              </h4>
            );
          }
          if (trimmed.startsWith('## ')) {
            return (
              <h3 key={`ln-${bIdx}-${lIdx}`} className="mt-2 text-base font-bold text-slate-900">
                {renderInlineContent(trimmed.slice(3), `${bIdx}-${lIdx}`)}
              </h3>
            );
          }
          if (trimmed.startsWith('# ')) {
            return (
              <h2 key={`ln-${bIdx}-${lIdx}`} className="mt-1 text-base font-extrabold text-slate-900">
                {renderInlineContent(trimmed.slice(2), `${bIdx}-${lIdx}`)}
              </h2>
            );
          }
          if (/^[-*]\s+/.test(trimmed)) {
            return (
              <div key={`ln-${bIdx}-${lIdx}`} className="flex items-start gap-2 pl-1">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                <div className="min-w-0 flex-1">
                  {renderInlineContent(trimmed.replace(/^[-*]\s+/, ''), `${bIdx}-${lIdx}`)}
                </div>
              </div>
            );
          }
          if (/^\d+\.\s+/.test(trimmed)) {
            const numMatch = trimmed.match(/^(\d+\.)\s+(.*)$/);
            if (numMatch) {
              return (
                <div key={`ln-${bIdx}-${lIdx}`} className="flex items-start gap-2 pl-1">
                  <span className="shrink-0 font-semibold text-indigo-700">{numMatch[1]}</span>
                  <div className="min-w-0 flex-1">
                    {renderInlineContent(numMatch[2], `${bIdx}-${lIdx}`)}
                  </div>
                </div>
              );
            }
          }
          return (
            <p key={`ln-${bIdx}-${lIdx}`} className="break-words">
              {renderInlineContent(line, `${bIdx}-${lIdx}`)}
            </p>
          );
        });
      })}
    </div>
  );
};
