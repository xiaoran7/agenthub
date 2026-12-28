//! Read-only bridge between installed `gateway`-category plugins and Claude
//! gateway discovery / migration notice suppression.

use crate::plugins::{InstalledPluginRecord, is_gateway_category, list_installed_enabled};

/// Returns IDs of enabled `gateway`-category plugins from a caller-supplied
/// slice of plugin records.
pub fn enabled_gateway_plugin_ids_from(records: &[InstalledPluginRecord]) -> Vec<String> {
    records
        .iter()
        .filter(|rec| rec.enabled && is_gateway_category(&rec.manifest.category))
        .map(|rec| rec.id.clone())
        .collect()
}

/// Returns IDs of all currently installed and enabled `gateway`-category plugins.
pub fn enabled_gateway_plugin_ids() -> Vec<String> {
    enabled_gateway_plugin_ids_from(&list_installed_enabled())
}

/// Returns `true` when at least one `gateway`-category plugin is installed and enabled.
pub fn has_enabled_gateway_plugin() -> bool {
    list_installed_enabled()
        .iter()
        .any(|record| is_gateway_category(&record.manifest.category))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::claude_gateway::magpie_migration_notice_for;
    use crate::plugins::{PluginCapabilities, PluginManifest, PluginRuntimeSpec};

    fn make_record(id: &str, category: &str, enabled: bool) -> InstalledPluginRecord {
        InstalledPluginRecord {
            id: id.to_string(),
            version: "1.0.0".to_string(),
            enabled,
            install_dir: format!("/tmp/{id}"),
            installed_at: "2026-01-01T00:00:00Z".to_string(),
            source_url: None,
            runtime_status: "ready".to_string(),
            error: None,
            allowed_workspaces: Vec::new(),
            manifest: PluginManifest {
                schema_version: 1,
                id: id.to_string(),
                name: id.to_string(),
                display_name: None,
                version: "1.0.0".to_string(),
                category: category.to_string(),
                description: String::new(),
                author: None,
                license: None,
                homepage: None,
                min_runner_version: None,
                session_prefix: None,
                session_prefixes: Vec::new(),
                icon: None,
                aliases: Vec::new(),
                capabilities: PluginCapabilities::default(),
                runtime: PluginRuntimeSpec {
                    protocol: "acp".to_string(),
                    command: "node".to_string(),
                    args: vec!["index.js".to_string()],
                    binary_hints: Vec::new(),
                    env: BTreeMap::new(),
                },
            },
        }
    }

    #[test]
    fn enabled_gateway_plugin_ids_filters_by_category_and_enabled_state() {
        let records = vec![
            make_record("magpie", "gateway", true),
            make_record("custom-gw", "GATEWAY", true),
            make_record("disabled-gw", "gateway", false),
            make_record("osmat", "agent", true),
            make_record("lint-tool", "tool", true),
        ];

        let ids = enabled_gateway_plugin_ids_from(&records);
        assert_eq!(ids, vec!["magpie", "custom-gw"]);
    }

    #[test]
    fn notice_suppressed_only_when_gateway_plugin_is_enabled() {
        let only_non_gateway = vec![
            make_record("osmat", "agent", true),
            make_record("helper", "tool", true),
            make_record("magpie", "gateway", false),
        ];
        let has_gw = !enabled_gateway_plugin_ids_from(&only_non_gateway).is_empty();
        assert!(!has_gw);
        assert!(
            magpie_migration_notice_for(true, false, has_gw).is_some(),
            "disabled gateway or non-gateway plugins must still emit migration notice"
        );

        let with_enabled_gw = vec![
            make_record("osmat", "agent", true),
            make_record("magpie", "gateway", true),
        ];
        let has_gw = !enabled_gateway_plugin_ids_from(&with_enabled_gw).is_empty();
        assert!(has_gw);
        assert_eq!(
            magpie_migration_notice_for(true, false, has_gw),
            None,
            "enabled gateway plugin must suppress migration notice"
        );
    }
}
