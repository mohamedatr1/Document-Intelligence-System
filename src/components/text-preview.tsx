"use client";

import { useEffect, useMemo, useRef } from "react";
import type { TableHighlight } from "@/components/table-preview";

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function TextPreviewPanel({
  text,
  highlights = [],
}: {
  text: string;
  highlights?: TableHighlight[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => text.split("\n"), [text]);
  const snippets = useMemo(
    () => highlights.map((h) => collapse(h.snippet)).filter((s) => s.length > 0),
    [highlights],
  );
  const highlightedLines = useMemo(() => {
    if (!snippets.length) return new Set<number>();
    const result = new Set<number>();
    lines.forEach((line, index) => {
      const value = collapse(line);
      if (!value) return;
      if (snippets.some((snippet) => value === snippet || value.includes(snippet) || (snippet.length >= 20 && snippet.includes(value)))) {
        result.add(index);
      }
    });
    return result;
  }, [lines, snippets]);

  const highlightKey = useMemo(() => [...highlightedLines].sort((a, b) => a - b).join(","), [highlightedLines]);

  useEffect(() => {
    if (!highlightKey) return;
    const container = containerRef.current;
    if (!container) return;
    const element = container.querySelector<HTMLElement>('[data-text-highlight="true"]');
    if (!element) return;
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    if (elementRect.top < containerRect.top || elementRect.bottom > containerRect.bottom) {
      element.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [highlightKey]);

  return (
    <div className="mx-auto w-full max-w-4xl rounded-md border border-ink-200 bg-white p-4">
      <p className="mb-2 text-[0.7rem] font-semibold uppercase tracking-wider text-ink-400">
        Extracted text preview
      </p>
      <div
        ref={containerRef}
        className="whitespace-pre-wrap break-words font-mono text-[0.78rem] leading-relaxed text-ink-800"
      >
        {lines.map((line, index) => {
          const highlighted = highlightedLines.has(index);
          return (
            <div
              key={index}
              data-text-highlight={highlighted ? "true" : undefined}
              className={
                highlighted
                  ? "relative rounded bg-[#e4f0eb] px-1 shadow-[inset_0_0_0_2px_#1f6f5c]"
                  : undefined
              }
            >
              {line || "\u00a0"}
              {highlighted ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full bg-[#1f6f5c] ring-2 ring-white shadow"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
