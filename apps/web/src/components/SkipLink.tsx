import type { MouseEvent } from "react";

export interface SkipLinkProps {
  targetId: string;
  label?: string | undefined;
  className?: string | undefined;
}

export function canFocusSkipTarget(
  target: HTMLElement | null,
): target is HTMLElement {
  if (!target) return false;
  if (target.inert || target.hasAttribute("inert")) return false;
  if (
    typeof target.closest === "function" &&
    target.closest("[inert]") !== null
  ) {
    return false;
  }
  return true;
}

export function SkipLink({
  targetId,
  label = "跳到主内容",
  className,
}: SkipLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    event.preventDefault();
    if (canFocusSkipTarget(target)) {
      target.focus();
    }
  };

  return (
    <a
      className={className ? `skip-link ${className}` : "skip-link"}
      href={`#${targetId}`}
      onClick={handleClick}
    >
      {label}
    </a>
  );
}
