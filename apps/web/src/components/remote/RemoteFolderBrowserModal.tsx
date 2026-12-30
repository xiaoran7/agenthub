import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getCurrentItemAriaProps,
  getDisclosureAriaProps,
} from "../../lib/aria-state";
import { useDialogFocus } from "../../lib/dialog-focus";
import {
  remoteError,
  type RemoteRequest,
} from "@xiaoran7/agenthub-remote-core/fold";
import { validateNewFolderName } from "../../lib/remote-command-helpers";
import { useListboxNavigation } from "../../lib/useListboxNavigation";
import { FormFieldError, useFormFieldError } from "../FormFieldError";

export type FolderBrowserErrorTarget =
  "path" | "filter" | "mkdir" | "general" | null;

export const FOLDER_BROWSER_FILTER_DEBOUNCE_MS = 220;

const MAX_FS_PREFIX_LENGTH = 128;
const ASCII_CONTROL_RE = /[\x00-\x1f\x7f]/;

export function isValidFolderFilterPrefix(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return (
    trimmed.length <= MAX_FS_PREFIX_LENGTH &&
    !ASCII_CONTROL_RE.test(trimmed) &&
    !trimmed.includes("/") &&
    !trimmed.includes("\\")
  );
}

export interface RemoteFsEntry {
  name: string;
  path: string;
  has_children?: boolean;
}

export interface RemoteFsDirsResponse {
  ok: boolean;
  error?: string;
  current_path?: string;
  display_path?: string;
  parent_path?: string | null;
  home_path?: string | null;
  roots?: string[];
  entries?: RemoteFsEntry[];
  has_more?: boolean;
}

export interface RemoteFsMkdirResponse {
  ok: boolean;
  error?: string;
  created_path?: string;
}

export interface RemoteFsSelectResponse {
  ok: boolean;
  error?: string;
  workspace_id?: string;
  label?: string;
  display_path?: string;
}

export interface RemoteFolderBrowserModalProps {
  open: boolean;
  runnerId: string;
  runnerLabel: string;
  requestWithIdentity: RemoteRequest;
  onClose: () => void;
  onAuthorized: (result: {
    workspaceId: string;
    label: string;
    displayPath: string;
  }) => void;
}

function describeFsCode(code: string | undefined, fallback: string): string {
  if (!code) return fallback;
  return remoteError(new Error(code));
}

function isFilesystemRootPath(rawPath: string): boolean {
  const norm = rawPath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!norm) return false;
  return norm === "/" || /^[A-Za-z]:\/?$/.test(norm);
}

export interface FolderBrowserStatusOptions {
  searching?: boolean;
  activePrefix?: string;
}

export function getFolderBrowserStatusMessage(
  loading: boolean,
  entryCount: number,
  filteredCount: number,
  options?: FolderBrowserStatusOptions,
): string {
  const searching = Boolean(options?.searching);
  const activePrefix = options?.activePrefix?.trim() ?? "";
  if (searching && entryCount === 0) {
    return "正在搜索匹配的子文件夹…";
  }
  if (loading && entryCount === 0) {
    return "正在读取主机目录…";
  }
  if (filteredCount === 0) {
    if (activePrefix) {
      return `当前目录下没有匹配 "${activePrefix}" 的子文件夹。`;
    }
    return entryCount === 0
      ? "当前目录下没有子文件夹，可直接授权当前目录或新建文件夹。"
      : "没有匹配筛选条件的子文件夹。";
  }
  return "";
}

export function RemoteFolderBrowserModal({
  open,
  runnerId,
  runnerLabel,
  requestWithIdentity,
  onClose,
  onAuthorized,
}: RemoteFolderBrowserModalProps) {
  const titleId = useId();
  const mkdirFormId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open, dialogRef);

  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [creatingDir, setCreatingDir] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState("");
  const [filterText, setFilterText] = useState("");
  const [appliedPrefix, setAppliedPrefix] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [currentPath, setCurrentPath] = useState("");
  const [displayPath, setDisplayPath] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [homePath, setHomePath] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [entries, setEntries] = useState<RemoteFsEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [errorTarget, setErrorTarget] =
    useState<FolderBrowserErrorTarget>(null);
  const fieldError = useFormFieldError(error || undefined);
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchingRef = useRef(false);

  const clearError = useCallback(() => {
    setError("");
    setErrorTarget(null);
  }, []);

  const setScopedError = useCallback(
    (message: string, target: FolderBrowserErrorTarget) => {
      setError(message);
      setErrorTarget(message ? target : null);
    },
    [],
  );

  const cancelPendingFilterSearch = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const busy = selecting || creatingDir;
  const isRootDir = isFilesystemRootPath(currentPath);

  const loadDirectory = useCallback(
    async (
      targetPath?: string,
      options?: {
        errorSource?: "path" | "filter" | "general";
        prefix?: string;
        preserveFilter?: boolean;
        searching?: boolean;
      },
    ) => {
      if (!runnerId) return;
      cancelPendingFilterSearch();
      const errorSource = options?.errorSource ?? "general";
      const preserveFilter = Boolean(options?.preserveFilter);
      const isPrefixSearch = Boolean(options?.searching);
      const trimmedPath = targetPath?.trim() ?? "";
      const trimmedPrefix = options?.prefix?.trim() ?? "";

      if (trimmedPrefix !== "" && !isValidFolderFilterPrefix(trimmedPrefix)) {
        abortRef.current?.abort();
        loadSeqRef.current += 1;
        searchingRef.current = false;
        setSearching(false);
        setLoading(false);
        setScopedError(
          describeFsCode("invalid_fs_prefix", "目录筛选前缀无效。"),
          "filter",
        );
        return;
      }

      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = (loadSeqRef.current += 1);
      if (isPrefixSearch) {
        searchingRef.current = true;
        setSearching(true);
        setLoading(false);
      } else {
        searchingRef.current = false;
        setSearching(false);
        setLoading(true);
      }
      clearError();

      const params = new URLSearchParams();
      if (trimmedPath !== "") params.set("path", trimmedPath);
      if (trimmedPrefix !== "") params.set("prefix", trimmedPrefix);
      const qs = params.toString();
      const query = qs ? `?${qs}` : "";

      try {
        const res = await requestWithIdentity<RemoteFsDirsResponse>(
          `/runners/${encodeURIComponent(runnerId)}/fs/dirs${query}`,
          undefined,
          15_000,
          undefined,
          ac.signal,
        );
        if (seq !== loadSeqRef.current) return;
        if (!res.ok) {
          const resolvedTarget: FolderBrowserErrorTarget =
            res.error === "invalid_fs_prefix"
              ? "filter"
              : errorSource === "filter"
                ? "general"
                : errorSource;
          setScopedError(
            describeFsCode(res.error, "无法读取该目录"),
            resolvedTarget,
          );
          return;
        }
        const resolvedCurrent = res.current_path ?? trimmedPath;
        const resolvedDisplay = res.display_path || resolvedCurrent;
        setCurrentPath(resolvedCurrent);
        setDisplayPath(resolvedDisplay);
        setPathInput(resolvedDisplay);
        setParentPath(res.parent_path ?? null);
        if (res.home_path !== undefined) setHomePath(res.home_path ?? null);
        if (Array.isArray(res.roots)) setRoots(res.roots);
        setEntries(Array.isArray(res.entries) ? res.entries : []);
        setHasMore(Boolean(res.has_more));
        if (preserveFilter) {
          setAppliedPrefix(trimmedPrefix);
        } else {
          setFilterText("");
          setAppliedPrefix("");
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        if (
          ac.signal.aborted ||
          (err instanceof Error &&
            (err.name === "AbortError" || err.message === "request_aborted"))
        ) {
          return;
        }
        const errCode = err instanceof Error ? err.message : "";
        const resolvedTarget: FolderBrowserErrorTarget =
          errCode === "invalid_fs_prefix"
            ? "filter"
            : errorSource === "filter"
              ? "general"
              : errorSource;
        setScopedError(remoteError(err), resolvedTarget);
      } finally {
        if (seq === loadSeqRef.current) {
          searchingRef.current = false;
          setSearching(false);
          setLoading(false);
        }
      }
    },
    [
      runnerId,
      requestWithIdentity,
      cancelPendingFilterSearch,
      clearError,
      setScopedError,
    ],
  );

  useEffect(() => {
    if (!open || !runnerId) {
      cancelPendingFilterSearch();
      abortRef.current?.abort();
      searchingRef.current = false;
      setSearching(false);
      setLoading(false);
      setMkdirOpen(false);
      setNewDirName("");
      setFilterText("");
      setAppliedPrefix("");
      clearError();
      return;
    }
    void loadDirectory();
    return () => {
      cancelPendingFilterSearch();
      abortRef.current?.abort();
    };
  }, [open, runnerId, loadDirectory, cancelPendingFilterSearch, clearError]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (!busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, busy, onClose]);

  const handleFilterChange = (nextValue: string) => {
    setFilterText(nextValue);
    if (errorTarget === "filter") clearError();
    cancelPendingFilterSearch();
    const wasSearching = searchingRef.current;
    if (wasSearching) {
      abortRef.current?.abort();
      loadSeqRef.current += 1;
      searchingRef.current = false;
      setSearching(false);
    }
    if (!open || !runnerId || !currentPath) return;
    const nextTrimmed = nextValue.trim();
    if (nextTrimmed === appliedPrefix && !wasSearching) return;
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void loadDirectory(currentPath, {
        prefix: nextValue,
        errorSource: "filter",
        preserveFilter: true,
        searching: true,
      });
    }, FOLDER_BROWSER_FILTER_DEBOUNCE_MS);
  };

  const { getOptionProps } = useListboxNavigation({
    count: entries.length,
    disabled: busy,
    resetKey: entries,
    selectedIndex: null,
  });

  const handleCreateFolder = async () => {
    if (!currentPath || creatingDir) return;
    const validationError = validateNewFolderName(newDirName);
    if (validationError) {
      setScopedError(validationError, "mkdir");
      return;
    }
    setCreatingDir(true);
    clearError();
    try {
      const res = await requestWithIdentity<RemoteFsMkdirResponse>(
        `/runners/${encodeURIComponent(runnerId)}/fs/mkdir`,
        { path: currentPath, name: newDirName.trim() },
        15_000,
      );
      if (!res.ok) {
        setScopedError(describeFsCode(res.error, "新建文件夹失败"), "mkdir");
        return;
      }
      setNewDirName("");
      setMkdirOpen(false);
      await loadDirectory(res.created_path || currentPath);
    } catch (err) {
      setScopedError(remoteError(err), "mkdir");
    } finally {
      setCreatingDir(false);
    }
  };

  const handleAuthorizeCurrent = async () => {
    if (!currentPath || selecting) return;
    setSelecting(true);
    clearError();
    try {
      const res = await requestWithIdentity<RemoteFsSelectResponse>(
        `/runners/${encodeURIComponent(runnerId)}/fs/select`,
        { path: currentPath },
        15_000,
      );
      if (!res.ok || !res.workspace_id) {
        setScopedError(
          describeFsCode(res.error, "授权工作区目录失败"),
          "general",
        );
        return;
      }
      onAuthorized({
        workspaceId: res.workspace_id,
        label: res.label || res.display_path || displayPath || currentPath,
        displayPath: res.display_path || displayPath || currentPath,
      });
    } catch (err) {
      setScopedError(remoteError(err), "general");
    } finally {
      setSelecting(false);
    }
  };

  if (!open) return null;

  const directoryStatusMessage = getFolderBrowserStatusMessage(
    loading,
    entries.length,
    entries.length,
    {
      searching,
      activePrefix: appliedPrefix,
    },
  );
  const hasMoreNote = hasMore
    ? entries.length > 0
      ? `目录项过多，仅展示前 ${entries.length} 项，可输入关键字筛选。`
      : "仅展示前部分目录项，可输入关键字筛选。"
    : "";
  const listStatusAnnouncement = searching
    ? "正在搜索匹配的子文件夹…"
    : directoryStatusMessage || hasMoreNote;

  const modal = (
    <div
      className="remote-modal-backdrop remote-fs-backdrop"
      role="presentation"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="remote-fs-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="remote-fs-header">
          <div>
            <h2 id={titleId} className="remote-fs-title">
              浏览主机目录
            </h2>
            <p className="remote-fs-subtitle">
              {runnerLabel} · 选择或新建项目目录并授权给 AgentHub
            </p>
          </div>
          <button
            type="button"
            className="remote-modal-close"
            aria-label="关闭目录浏览器"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            ×
          </button>
        </header>

        <form
          className="remote-fs-pathbar"
          onSubmit={(event) => {
            event.preventDefault();
            if (pathInput.trim()) {
              void loadDirectory(pathInput.trim(), { errorSource: "path" });
            }
          }}
        >
          <input
            type="text"
            className="remote-fs-input"
            value={pathInput}
            onChange={(event) => {
              setPathInput(event.target.value);
              if (errorTarget === "path") clearError();
            }}
            placeholder="输入主机绝对路径跳转…"
            aria-label="当前主机路径"
            {...fieldError.inputProps(errorTarget === "path")}
          />
          <button
            type="submit"
            className="remote-fs-btn"
            disabled={loading || busy || !pathInput.trim()}
          >
            前往
          </button>
          <button
            type="button"
            className="remote-fs-btn"
            disabled={loading || busy}
            onClick={() =>
              void loadDirectory(currentPath || undefined, {
                prefix: filterText,
                preserveFilter: true,
                errorSource: filterText.trim() ? "filter" : "general",
              })
            }
          >
            刷新
          </button>
        </form>

        <div className="remote-fs-quickbar">
          <div className="remote-fs-nav-pills">
            {parentPath && (
              <button
                type="button"
                className="remote-fs-pill"
                disabled={loading || busy}
                onClick={() => void loadDirectory(parentPath)}
              >
                上级目录
              </button>
            )}
            {homePath && (
              <button
                type="button"
                className={`remote-fs-pill ${currentPath === homePath ? "active" : ""}`}
                {...getCurrentItemAriaProps(
                  currentPath === homePath,
                  "location",
                )}
                disabled={loading || busy}
                onClick={() => void loadDirectory(homePath)}
              >
                主目录
              </button>
            )}
            {roots.map((rootPath) => (
              <button
                key={rootPath}
                type="button"
                className={`remote-fs-pill ${currentPath === rootPath ? "active" : ""}`}
                {...getCurrentItemAriaProps(
                  currentPath === rootPath,
                  "location",
                )}
                disabled={loading || busy}
                onClick={() => void loadDirectory(rootPath)}
              >
                {rootPath}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="remote-fs-btn"
            {...getDisclosureAriaProps(mkdirOpen, mkdirFormId)}
            disabled={loading || busy || !currentPath || isRootDir}
            onClick={() => {
              setMkdirOpen((prev) => !prev);
              clearError();
            }}
          >
            {mkdirOpen ? "取消新建" : "新建文件夹"}
          </button>
        </div>

        {mkdirOpen && (
          <form
            id={mkdirFormId}
            className="remote-fs-mkdir"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateFolder();
            }}
          >
            <input
              type="text"
              className="remote-fs-input"
              value={newDirName}
              onChange={(event) => {
                setNewDirName(event.target.value);
                if (errorTarget === "mkdir") clearError();
              }}
              placeholder="输入新文件夹名称…"
              aria-label="新文件夹名称"
              autoFocus
              {...fieldError.inputProps(errorTarget === "mkdir")}
            />
            <button
              type="submit"
              className="remote-primary remote-fs-mkdir-submit"
              disabled={creatingDir || !newDirName.trim()}
            >
              {creatingDir ? "创建中…" : "创建并进入"}
            </button>
          </form>
        )}

        <div className="remote-fs-filter">
          <input
            type="search"
            className="remote-fs-input"
            value={filterText}
            disabled={loading || busy || !currentPath}
            onChange={(event) => handleFilterChange(event.target.value)}
            placeholder="按关键字筛选子文件夹（输入 . 查找隐藏目录）…"
            aria-label="筛选子文件夹"
            {...fieldError.inputProps(errorTarget === "filter")}
          />
          {searching && (
            <span className="remote-fs-filter-status" aria-hidden="true">
              搜索中…
            </span>
          )}
        </div>

        <FormFieldError
          id={fieldError.id}
          message={error || undefined}
          className="remote-fs-error"
        />

        <div
          className="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {listStatusAnnouncement}
        </div>

        {directoryStatusMessage ? (
          <div className="remote-fs-list">
            <div className="remote-fs-empty">{directoryStatusMessage}</div>
          </div>
        ) : (
          <div
            className="remote-fs-list"
            role="listbox"
            aria-label="子目录列表"
            aria-busy={searching || undefined}
          >
            {entries.map((entry, idx) => (
              <button
                key={entry.path}
                type="button"
                className="remote-fs-item"
                disabled={busy}
                {...getOptionProps(idx)}
                onClick={() => void loadDirectory(entry.path)}
              >
                <svg
                  className="remote-fs-folder-icon"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                <span className="remote-fs-item-name">{entry.name}</span>
                <svg
                  className="remote-fs-chevron"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            ))}
          </div>
        )}
        {hasMore && <div className="remote-fs-more-note">{hasMoreNote}</div>}

        <footer className="remote-fs-footer">
          <div className="remote-fs-current" title={displayPath || currentPath}>
            <span className="remote-fs-current-label">当前目录：</span>
            <code>{displayPath || currentPath || "未选择"}</code>
          </div>
          <div className="remote-modal-actions">
            <button
              type="button"
              className="remote-modal-cancel"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              className="remote-primary remote-modal-submit"
              disabled={busy || loading || !currentPath || isRootDir}
              onClick={() => void handleAuthorizeCurrent()}
            >
              {selecting
                ? "正在授权…"
                : isRootDir
                  ? "请进入具体文件夹"
                  : "选择此目录"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modal, document.body)
    : modal;
}
