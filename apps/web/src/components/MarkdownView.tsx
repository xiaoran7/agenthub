import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useClipboardCopy } from "../lib/useClipboardCopy";
import {
  splitMarkdownBlocks,
  normalizeLatexDelimiters,
} from "@xiaoran7/agenthub-remote-core/chat-ux";
import { ScrollableCodeRegion } from "./remote/ScrollableCodeRegion";
import { HighlightText, createRehypeHighlightPlugin } from "./HighlightText";

interface MarkdownViewProps {
  content: string;
  /** Appends a caret to the last block while the Agent is still writing. */
  streaming?: boolean;
  className?: string;
  highlightQuery?: string | undefined;
  isActiveMatch?: boolean | undefined;
}

/**
 * A copy button that confirms in place. Falls back to a hidden textarea when
 * the async clipboard API is unavailable (older browsers, non-secure origins).
 */
function CopyButton({ text }: { text: string }) {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2000,
    defaultAnnouncement: "已复制代码",
  });

  const handleCopy = useCallback(() => {
    void copy(text);
  }, [copy, text]);

  return (
    <button
      type="button"
      className={`remote-code-copy-btn ${copied ? "copied" : ""}`}
      onClick={() => void handleCopy()}
      title={copied ? "已复制到剪贴板" : "复制代码"}
      aria-label={copied ? "已复制" : "复制代码"}
    >
      {copied ? (
        <>
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            aria-hidden="true"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <span>已复制</span>
        </>
      ) : (
        <>
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
          <span>复制</span>
        </>
      )}
    </button>
  );
}

function CodeBlock({
  language,
  value,
  highlightQuery,
  isActiveMatch,
}: {
  language: string;
  value: string;
  highlightQuery?: string | undefined;
  isActiveMatch?: boolean | undefined;
}) {
  const regionLabel = language ? `代码块（${language}）` : "代码块";
  return (
    <div className="remote-code-block">
      <div className="remote-code-header">
        <span className="remote-code-lang">{language}</span>
        <CopyButton text={value} />
      </div>
      <ScrollableCodeRegion
        as="pre"
        className="remote-code-pre"
        label={regionLabel}
      >
        <code>
          <HighlightText
            text={value}
            query={highlightQuery}
            active={isActiveMatch}
          />
        </code>
      </ScrollableCodeRegion>
    </div>
  );
}

const RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/iu;

export function isSafeRasterDataUrl(value: string): boolean {
  return RASTER_DATA_IMAGE_RE.test(value.trim());
}

export function safeMarkdownUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (/^(?:https?:|mailto:)/iu.test(trimmed) || isSafeRasterDataUrl(trimmed)) {
    return trimmed;
  }
  return "";
}

function ExternalImageGate({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (loaded && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }
  if (failed) {
    return (
      <a href={src} target="_blank" rel="noopener noreferrer">
        {alt.trim() || src}（图片加载失败，点击新标签查看）
      </a>
    );
  }
  let host = "";
  try {
    host = new URL(src).host;
  } catch {
    host = src;
  }
  const label = alt.trim() ? `${alt.trim()} (${host})` : host;
  return (
    <button
      type="button"
      className="remote-md-ext-img-btn"
      onClick={() => setLoaded(true)}
      title={`点击加载外部图片：${src}`}
    >
      <span>外链图片 · {label}（点击加载）</span>
    </button>
  );
}

const REMARK_PLUGINS: NonNullable<
  React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
> = [remarkGfm, [remarkMath, { singleDollarTextMath: true }]];

const REHYPE_PLUGINS: NonNullable<
  React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]
> = [[rehypeKatex, { throwOnError: false, strict: false }]];

/** Renders the caret inline, so the streaming state never reflows the block. */
function Caret() {
  return <span className="remote-typing-cursor" aria-hidden="true" />;
}

const MARKDOWN_COMPONENTS: React.ComponentProps<
  typeof ReactMarkdown
>["components"] = {
  pre({ children }) {
    // The <pre> is what identifies a fenced code block; the language
    // rides on the inner <code> as a `language-*` class.
    const child = React.Children.toArray(children)[0];
    if (!React.isValidElement<React.ComponentProps<"code">>(child)) {
      return <pre>{children}</pre>;
    }
    const language =
      /(?:^|\s)language-(\S+)/.exec(child.props.className ?? "")?.[1] ?? "text";
    const value = String(child.props.children ?? "").replace(/\n$/, "");
    return <CodeBlock language={language} value={value} />;
  },
  a({ children, href }) {
    const safeExternal =
      typeof href === "string" && /^(?:https?:|mailto:)/iu.test(href.trim());
    if (!safeExternal) {
      return (
        <code className="remote-md-file-ref" title={href}>
          {children}
        </code>
      );
    }
    return (
      <a
        className="remote-md-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    );
  },
  img({ alt, src }) {
    const trimmed = typeof src === "string" ? src.trim() : "";
    if (isSafeRasterDataUrl(trimmed)) {
      return (
        <img
          src={trimmed}
          alt={alt ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      );
    }
    if (/^https?:\/\//iu.test(trimmed)) {
      return <ExternalImageGate src={trimmed} alt={alt ?? ""} />;
    }
    const label = (alt && alt.trim()) || trimmed;
    return label ? <code className="remote-md-file-ref">{label}</code> : null;
  },
  table({ children }) {
    return (
      <div
        className="remote-md-table-wrapper"
        role="region"
        aria-label="数据表格"
        tabIndex={0}
      >
        <table className="remote-md-table">{children}</table>
      </div>
    );
  },
};

/**
 * Markdown rendering for Agent output.
 *
 * Built on react-markdown + remark-gfm so the grammar matches CommonMark and
 * the GFM extensions: ordered lists keep their numbers, nested lists keep their
 * depth, tables and task lists render structurally, and images are real images.
 * The caret is appended to the last child of the last block rather than
 * injected into the AST, which keeps the streamed text byte-identical to what
 * the Provider sent.
 */
/** Strips standalone HTML comment sentinel lines/blocks (e.g. `<!-- GOAL_COMPLETE -->`) outside CommonMark fenced and 4-space indented code blocks. */
export function stripStandaloneHtmlComments(raw: string): string {
  if (!raw.includes("<!--")) return raw;
  const lines = raw.split("\n");
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let inCommentBlock = false;
  for (const line of lines) {
    const leadingSpaces = line.match(/^ */)?.[0].length ?? 0;
    const withoutLead = line.slice(leadingSpaces);
    if (inCommentBlock) {
      if (/-->$/.test(line.trim())) {
        inCommentBlock = false;
      }
      continue;
    }
    if (leadingSpaces <= 3) {
      const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(withoutLead);
      if (fenceMatch) {
        const marker = fenceMatch[1]!;
        const rest = fenceMatch[2]!;
        const ch = marker[0] as "`" | "~";
        if (fenceChar === null) {
          if (ch === "~" || !rest.includes("`")) {
            fenceChar = ch;
            fenceLen = marker.length;
          }
          out.push(line);
          continue;
        }
        if (
          ch === fenceChar &&
          marker.length >= fenceLen &&
          rest.trim() === ""
        ) {
          fenceChar = null;
          fenceLen = 0;
          out.push(line);
          continue;
        }
      }
    }
    if (fenceChar !== null || leadingSpaces >= 4) {
      out.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (/^<!--(?:(?!-->).)*-->$/.test(trimmed)) {
      continue;
    }
    if (trimmed.startsWith("<!--") && !trimmed.includes("-->")) {
      inCommentBlock = true;
      continue;
    }
    out.push(line);
  }
  return out.join("\n").trimEnd();
}

const MemoizedMarkdownBlock = React.memo(function MemoizedMarkdownBlock({
  source,
  highlightQuery,
  isActiveMatch = false,
}: {
  source: string;
  highlightQuery?: string | undefined;
  isActiveMatch?: boolean | undefined;
}) {
  const normalized = useMemo(
    () => normalizeLatexDelimiters(stripStandaloneHtmlComments(source)),
    [source],
  );
  const trimmedQuery = highlightQuery?.trim() ?? "";
  const rehypePlugins = useMemo(() => {
    if (!trimmedQuery) return REHYPE_PLUGINS;
    return [
      ...REHYPE_PLUGINS,
      createRehypeHighlightPlugin(trimmedQuery, isActiveMatch),
    ];
  }, [trimmedQuery, isActiveMatch]);
  const components = useMemo(() => {
    if (!trimmedQuery) return MARKDOWN_COMPONENTS;
    return {
      ...MARKDOWN_COMPONENTS,
      pre({ children }: React.ComponentProps<"pre">) {
        const child = React.Children.toArray(children)[0];
        if (!React.isValidElement<React.ComponentProps<"code">>(child)) {
          return <pre>{children}</pre>;
        }
        const language =
          /(?:^|\s)language-(\S+)/.exec(child.props.className ?? "")?.[1] ??
          "text";
        const value = String(child.props.children ?? "").replace(/\n$/, "");
        return (
          <CodeBlock
            language={language}
            value={value}
            highlightQuery={trimmedQuery}
            isActiveMatch={isActiveMatch}
          />
        );
      },
    };
  }, [trimmedQuery, isActiveMatch]);
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={safeMarkdownUrlTransform}
    >
      {normalized}
    </ReactMarkdown>
  );
});

export const MarkdownView = React.memo(function MarkdownView({
  content,
  streaming = false,
  className = "",
  highlightQuery,
  isActiveMatch = false,
}: MarkdownViewProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [showCaret, setShowCaret] = useState(streaming);
  // Freeze already-closed top-level Markdown blocks consistently across
  // streaming and settled states so finishing a turn never remounts DOM nodes.
  const blocks = useMemo(() => splitMarkdownBlocks(content), [content]);

  // The caret belongs to whatever block currently ends the message. Re-applying
  // it on every content change keeps it correct as blocks are appended, and
  // dropping it once the turn finishes keeps the final text clean.
  useEffect(() => {
    if (!streaming) {
      setShowCaret(false);
      return;
    }
    const body = bodyRef.current;
    if (body === null) {
      setShowCaret(true);
      return;
    }
    // Walk to the last rendered block; if it is a code block the caret would
    // sit inside the <pre>, so fall back to after the whole body.
    const rendered = body.children;
    const last = rendered.item(rendered.length - 1);
    setShowCaret(last !== null && last.tagName !== "PRE");
  }, [content, streaming]);

  return (
    <div
      className={`remote-md-content ${className}`}
      ref={bodyRef}
      data-streaming={streaming ? "true" : undefined}
    >
      {blocks.length > 0 ? (
        blocks.map((block, idx) => (
          <MemoizedMarkdownBlock
            key={idx}
            source={block}
            highlightQuery={highlightQuery}
            isActiveMatch={isActiveMatch}
          />
        ))
      ) : (
        <MemoizedMarkdownBlock
          source={content}
          highlightQuery={highlightQuery}
          isActiveMatch={isActiveMatch}
        />
      )}
      {showCaret && <Caret />}
    </div>
  );
});
