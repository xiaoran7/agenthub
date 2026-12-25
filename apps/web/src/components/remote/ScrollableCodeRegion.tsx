import type { ReactNode } from "react";

export interface ScrollableCodeRegionProps {
  as?: "pre" | "div";
  label: string;
  className?: string;
  children: ReactNode;
}

export function ScrollableCodeRegion({
  as = "div",
  label,
  className,
  children,
}: ScrollableCodeRegionProps) {
  const classes = ["remote-scrollable-region", className ?? ""]
    .filter(Boolean)
    .join(" ");

  if (as === "pre") {
    return (
      <pre className={classes} role="region" aria-label={label} tabIndex={0}>
        {children}
      </pre>
    );
  }

  return (
    <div className={classes} role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
