import { useState } from "react";
import type { ProviderKind } from "../../lib/session-tree";

export interface AgentBrandIconProps {
  agent: ProviderKind | "all" | string;
  size?: number;
  className?: string;
  eager?: boolean;
}

const AGENT_ICON_FILE: Record<string, { file: string; mono?: boolean }> = {
  claude: { file: "claudecode-color.svg" },
  claude_code: { file: "claudecode-color.svg" },
  coding_assistant: { file: "claudecode-color.svg" },
  claude_desktop: { file: "claude-color.svg" },
  codex: { file: "codex-color.svg" },
  codex_app_server: { file: "codex-color.svg" },
  antigravity: { file: "antigravity-color.svg" },
  deepseek_harness: { file: "deepseek-color.svg" },
  deepseek: { file: "deepseek-color.svg" },
  gemini_cli: { file: "geminicli-color.svg" },
  gemini: { file: "geminicli-color.svg" },
  grok_build: { file: "grok.svg", mono: true },
  grok: { file: "grok.svg", mono: true },
  zcode: { file: "zcode.png" },
  opencode: { file: "zcode.png" },
};

export function AgentBrandIcon({
  agent,
  size = 16,
  className = "",
  eager = false,
}: AgentBrandIconProps) {
  const [failedFile, setFailedFile] = useState<string | null>(null);
  const key = String(agent || "")
    .trim()
    .toLowerCase();

  if (key === "all" || key === "") {
    return (
      <span
        className={`remote-agent-icon-slot all ${className}`.trim()}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="11" y="3" width="6" height="6" rx="1.5" />
          <rect x="3" y="11" width="6" height="6" rx="1.5" />
          <rect x="11" y="11" width="6" height="6" rx="1.5" />
        </svg>
      </span>
    );
  }

  const spec = AGENT_ICON_FILE[key];
  if (spec && failedFile !== spec.file) {
    return (
      <span
        className={`remote-agent-icon-slot ${className}`.trim()}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <img
          src={`/icons/${spec.file}`}
          width={size}
          height={size}
          alt=""
          decoding="async"
          loading={eager ? "eager" : "lazy"}
          onError={() => setFailedFile(spec.file)}
          className={`remote-agent-icon-img${spec.mono ? " mono" : ""}`}
        />
      </span>
    );
  }

  return (
    <span
      className={`remote-agent-icon-slot fallback ${className}`.trim()}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
        <path d="M12 12 20 7.5M12 12v9M12 12 4 7.5" />
      </svg>
    </span>
  );
}
