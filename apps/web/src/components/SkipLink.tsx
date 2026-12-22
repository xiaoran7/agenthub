import type { MouseEvent } from "react";

export interface SkipLinkProps {
  targetId: string;
  label?: string | undefined;
  className?: string | undefined;
}

export function SkipLink({
  targetId,
  label = "跳到主内容",
  className,
}: SkipLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById(targetId);
    if (target) {
      event.preventDefault();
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
