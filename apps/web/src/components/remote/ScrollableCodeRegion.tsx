import type { ReactNode } from "react";

export interface ScrollableCodeRegionProps {
  as?: "pre" | "div";
  id?: string | undefined;
  label: string;
  className?: string;
  children: ReactNode;
}

export function ScrollableCodeRegion({
  as = "div",
  id,
  label,
  className,
  children,
}: ScrollableCodeRegionProps) {
  const classes = ["remote-scrollable-region", className ?? ""]
    .filter(Boolean)
    .join(" ");

  if (as === "pre") {
    return (
      <pre
        id={id}
        className={classes}
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        {children}
      </pre>
    );
  }

  return (
    <div
      id={id}
      className={classes}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}
