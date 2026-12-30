import { Fragment } from "react";
import { splitHighlightSegments } from "../lib/transcript-find";

export interface HighlightTextProps {
  text: string;
  query?: string | undefined;
  active?: boolean | undefined;
}

export function HighlightText({
  text,
  query,
  active = false,
}: HighlightTextProps) {
  const trimmed = query?.trim();
  if (!trimmed || !text) {
    return <>{text}</>;
  }
  const segments = splitHighlightSegments(text, trimmed);
  if (segments.length === 1 && !segments[0]!.matched) {
    return <>{text}</>;
  }
  const markClass = active ? "remote-find-mark is-active" : "remote-find-mark";
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark
            key={index}
            className={markClass}
            data-find-active={active ? "true" : undefined}
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

interface HastTextNode {
  type: "text";
  value: string;
}

interface HastElementNode {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown> | undefined;
  children?: HastNode[] | undefined;
}

interface HastRootNode {
  type: "root";
  children?: HastNode[] | undefined;
}

type HastNode =
  HastTextNode | HastElementNode | HastRootNode | { type: string };

const SKIPPED_HAST_TAGS = new Set([
  "script",
  "style",
  "mark",
  "svg",
  "math",
  "pre",
]);

function hasSkippedClass(node: HastElementNode): boolean {
  const raw = node.properties?.className;
  if (Array.isArray(raw)) {
    return raw.some(
      (entry) =>
        typeof entry === "string" &&
        (entry === "katex" || entry.startsWith("katex-")),
    );
  }
  if (typeof raw === "string") {
    return raw.includes("katex");
  }
  return false;
}

function highlightHastChildren(
  children: HastNode[],
  needle: string,
  markClass: string,
  active: boolean,
): HastNode[] {
  const nextChildren: HastNode[] = [];
  for (const child of children) {
    if (child.type === "text" && "value" in child) {
      const value = child.value;
      const segments = splitHighlightSegments(value, needle);
      if (segments.length === 1 && !segments[0]!.matched) {
        nextChildren.push(child);
        continue;
      }
      for (const segment of segments) {
        if (segment.matched) {
          nextChildren.push({
            type: "element",
            tagName: "mark",
            properties: {
              className: markClass.split(" "),
              ...(active ? { "data-find-active": "true" } : {}),
            },
            children: [{ type: "text", value: segment.text }],
          });
        } else {
          nextChildren.push({ type: "text", value: segment.text });
        }
      }
      continue;
    }

    if (
      child.type === "element" &&
      "tagName" in child &&
      Array.isArray(child.children) &&
      !SKIPPED_HAST_TAGS.has(child.tagName) &&
      !hasSkippedClass(child)
    ) {
      child.children = highlightHastChildren(
        child.children,
        needle,
        markClass,
        active,
      );
    }
    nextChildren.push(child);
  }
  return nextChildren;
}

/**
 * Lightweight rehype plugin that wraps case-insensitive text matches in <mark>
 * without breaking Markdown, links, or KaTeX math trees.
 */
export function createRehypeHighlightPlugin(query: string, active: boolean) {
  const needle = query.trim();
  const markClass = active ? "remote-find-mark is-active" : "remote-find-mark";
  return () => (tree: HastRootNode) => {
    if (!needle || !Array.isArray(tree.children)) return;
    tree.children = highlightHastChildren(
      tree.children,
      needle,
      markClass,
      active,
    );
  };
}
