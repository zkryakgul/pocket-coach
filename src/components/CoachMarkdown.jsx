import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const markdownComponents = {
  h1: ({ children }) => (
    <h3 className="text-[15px] font-extrabold text-ink mt-3.5 mb-1.5 first:mt-0 tracking-tight">
      {children}
    </h3>
  ),
  h2: ({ children }) => (
    <h3 className="text-[14.5px] font-extrabold text-accent-ink mt-3.5 mb-1.5 first:mt-0 tracking-tight">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h4 className="text-[13.5px] font-bold text-info-ink mt-3 mb-1 first:mt-0">
      {children}
    </h4>
  ),
  h4: ({ children }) => (
    <h5 className="text-[13px] font-bold text-ink mt-2.5 mb-1 first:mt-0">
      {children}
    </h5>
  ),
  p: ({ children }) => (
    <p className="text-[13.5px] text-ink-2 leading-[1.65] my-2 first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-bold text-ink">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="italic text-ink-2">{children}</em>
  ),
  ul: ({ children }) => (
    <ul className="my-2 space-y-1.5 pl-4 list-disc marker:text-accent-ink text-[13.5px] text-ink-2 leading-[1.6]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 space-y-1.5 pl-5 list-decimal marker:text-accent-ink marker:font-bold text-[13.5px] text-ink-2 leading-[1.6]">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-3 border-accent bg-accent/10 rounded-r-xl px-3 py-2 text-[13px] text-accent-ink/95">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-line" />,
  code: ({ inline, className, children, ...props }) => {
    const isBlock = Boolean(className) || String(children).includes('\n');
    if (!inline && isBlock) {
      return (
        <pre className="my-2.5 rounded-xl bg-bg border border-line p-3 overflow-x-auto text-xs font-mono text-accent-ink">
          <code className={className} {...props}>
            {children}
          </code>
        </pre>
      );
    }
    return (
      <code
        className="px-1.5 py-0.5 rounded-md bg-bg border border-line-strong/80 text-accent-ink font-mono text-[12px] font-semibold"
        {...props}
      >
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-xl border border-line bg-bg/60">
      <table className="w-full text-left border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-surface/90 text-accent-ink border-b border-line">
      {children}
    </thead>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 font-bold whitespace-nowrap">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 border-t border-line/70 text-ink-2 align-top">
      {children}
    </td>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent-ink underline underline-offset-2 hover:text-accent-ink"
    >
      {children}
    </a>
  ),
};

export default function CoachMarkdown({ content }) {
  return (
    <div className="coach-md break-words">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {content || ''}
      </ReactMarkdown>
    </div>
  );
}
