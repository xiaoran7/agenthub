import { memo, useMemo, useState } from "react";
import { copyTextToClipboard } from "../../lib/clipboard";
import type { ConversationItem } from "@xiaoran7/agenthub-remote-core/fold";
import { buildWebTurnDiffRollup } from "../../lib/remote-ux-helpers";
import { CheckIcon, CopyIcon } from "../RemoteMessageCard";
import { ScrollableCodeRegion } from "./ScrollableCodeRegion";

export interface RemoteTurnDiffRollupProps {
  tools: readonly ConversationItem[];
}

export const RemoteTurnDiffRollup = memo(function RemoteTurnDiffRollup({
  tools,
}: RemoteTurnDiffRollupProps) {
  const rollup = useMemo(() => buildWebTurnDiffRollup(tools), [tools]);
  const [expanded, setExpanded] = useState(false);
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  if (!rollup) return null;

  const handleCopyDiff = (
    path: string,
    content: string,
    e: React.MouseEvent,
  ) => {
    e.stopPropagation();
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopiedPath(path);
      setTimeout(() => {
        setCopiedPath((cur) => (cur === path ? null : cur));
      }, 1800);
    });
  };

  return (
    <div className="remote-diff-rollup">
      <button
        type="button"
        className="remote-diff-rollup-bar"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className="remote-diff-rollup-left">
          <svg
            className={`remote-diff-rollup-chevron ${expanded ? "open" : ""}`}
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="9 6 15 12 9 18" />
          </svg>
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
          <span className="remote-diff-rollup-title">
            修改了 {rollup.files.length} 个文件
          </span>
        </span>
        <span className="remote-diff-badge">
          {rollup.totalAdditions > 0 && (
            <span className="diff-add">+{rollup.totalAdditions}</span>
          )}
          {rollup.totalDeletions > 0 && (
            <span className="diff-del">-{rollup.totalDeletions}</span>
          )}
        </span>
      </button>

      {expanded && (
        <div className="remote-diff-rollup-list">
          {rollup.files.map((file) => {
            const isOpen = openFilePath === file.path;
            const combinedRaw = file.chunks.map((c) => c.rawDiff).join("\n\n");
            return (
              <div className="remote-diff-rollup-file" key={file.path}>
                <div className="remote-diff-rollup-file-row">
                  <button
                    type="button"
                    className="remote-diff-rollup-file-btn"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpenFilePath((cur) =>
                        cur === file.path ? null : file.path,
                      )
                    }
                  >
                    <span className="remote-diff-rollup-fname">
                      {file.fileName}
                    </span>
                    {file.path !== file.fileName && (
                      <span
                        className="remote-diff-rollup-fpath"
                        title={file.path}
                      >
                        {file.path}
                      </span>
                    )}
                    {file.editCount > 1 && (
                      <span className="remote-diff-rollup-edits">
                        {file.editCount} 处
                      </span>
                    )}
                    <span className="remote-diff-badge">
                      {file.additions > 0 && (
                        <span className="diff-add">+{file.additions}</span>
                      )}
                      {file.deletions > 0 && (
                        <span className="diff-del">-{file.deletions}</span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="remote-card-mini-copy"
                    title="复制文件变更"
                    onClick={(e) => handleCopyDiff(file.path, combinedRaw, e)}
                  >
                    {copiedPath === file.path ? (
                      <span className="remote-copied-badge">
                        <CheckIcon size={12} />
                        <span>已复制</span>
                      </span>
                    ) : (
                      <span className="remote-copy-action">
                        <CopyIcon size={12} />
                        <span>复制</span>
                      </span>
                    )}
                  </button>
                </div>

                {isOpen && (
                  <ScrollableCodeRegion
                    as="div"
                    className="remote-diff-rollup-body"
                    label={`${file.path} 变更内容`}
                  >
                    {file.chunks.map((chunk, idx) =>
                      chunk.oldText || chunk.newText ? (
                        <div className="remote-diff-viewer" key={idx}>
                          {chunk.oldText && (
                            <div className="remote-diff-chunk del">
                              <div className="remote-diff-bar">
                                <span className="remote-diff-tag">
                                  - 变更前
                                </span>
                              </div>
                              <pre className="remote-diff-pre">
                                {chunk.oldText}
                              </pre>
                            </div>
                          )}
                          {chunk.newText && (
                            <div className="remote-diff-chunk add">
                              <div className="remote-diff-bar">
                                <span className="remote-diff-tag">
                                  + 变更后
                                </span>
                              </div>
                              <pre className="remote-diff-pre">
                                {chunk.newText}
                              </pre>
                            </div>
                          )}
                        </div>
                      ) : (
                        <pre className="remote-diff-pre" key={idx}>
                          {chunk.rawDiff}
                        </pre>
                      ),
                    )}
                  </ScrollableCodeRegion>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
