import type { PluginCategoryFilter } from "./plugin-catalog-model";

export interface PluginCatalogToolbarProps {
  query: string;
  onQueryChange: (next: string) => void;
  categoryFilter: PluginCategoryFilter;
  onCategoryFilterChange: (next: PluginCategoryFilter) => void;
  counts: Record<PluginCategoryFilter, number>;
}

const FILTER_OPTIONS: ReadonlyArray<{
  value: PluginCategoryFilter;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "agent", label: "智能体" },
  { value: "gateway", label: "网关" },
  { value: "tool", label: "工具" },
];

export function PluginCatalogToolbar({
  query,
  onQueryChange,
  categoryFilter,
  onCategoryFilterChange,
  counts,
}: PluginCatalogToolbarProps) {
  return (
    <div className="settings-plugin-toolbar">
      <div className="settings-plugin-search-wrap">
        <input
          type="search"
          className="settings-plugin-search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索插件名称、标识或功能…"
          aria-label="搜索插件"
        />
        {query.trim() !== "" && (
          <button
            type="button"
            className="secondary settings-plugin-search-clear"
            onClick={() => onQueryChange("")}
            aria-label="清空插件搜索"
          >
            清空
          </button>
        )}
      </div>
      <div
        className="settings-plugin-filters"
        role="group"
        aria-label="按插件类型筛选"
      >
        {FILTER_OPTIONS.map((option) => {
          const active = categoryFilter === option.value;
          return (
            <button
              key={option.value}
              type="button"
              className={`settings-plugin-filter-btn${active ? " active" : ""}`}
              aria-pressed={active}
              onClick={() => onCategoryFilterChange(option.value)}
            >
              <span>{option.label}</span>
              <span className="settings-plugin-filter-count">
                {counts[option.value]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
