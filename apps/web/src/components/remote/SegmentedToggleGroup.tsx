export interface SegmentedToggleOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedToggleGroupProps<T extends string> {
  label: string;
  options: ReadonlyArray<SegmentedToggleOption<T>>;
  value: T;
  onChange: (next: T) => void;
  size?: "md" | "sm";
  className?: string;
}

export function SegmentedToggleGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  size = "md",
  className,
}: SegmentedToggleGroupProps<T>) {
  const classes = [
    "ri-segmented",
    size === "sm" ? "ri-segmented-sm" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes} role="group" aria-label={label}>
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className={`ri-seg-btn${active ? " active" : ""}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
