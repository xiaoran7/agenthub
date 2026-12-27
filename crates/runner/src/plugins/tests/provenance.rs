use super::*;

#[test]
fn build_plugins_view_projects_compatibility_provenance_and_omits_absent_fields() {
    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let reg_url = "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json";

    let reg = RegistryDocument {
        schema_version: 1,
        name: Some("Official".into()),
        generated_at: None,
        plugins: vec![
            RegistryPluginEntry {
                id: "rich_plugin".into(),
                name: "Rich Plugin".into(),
                display_name: Some("Rich Plugin Display".into()),
                version: "2.1.0".into(),
                category: "agent".into(),
                description: "Has full metadata".into(),
                author: Some("Tanner".into()),
                license: Some("MIT".into()),
                homepage: Some("https://example.com/rich-plugin".into()),
                min_runner_version: Some("2.9.0".into()),
                session_prefix: None,
                session_prefixes: vec![],
                icon: None,
                aliases: vec![],
                capabilities: PluginCapabilities::default(),
                runtime: None,
                files: vec![],
            },
            RegistryPluginEntry {
                id: "sparse_plugin".into(),
                name: "Sparse Plugin".into(),
                display_name: None,
                version: "1.0.0".into(),
                category: "agent".into(),
                description: "No optional metadata".into(),
                author: Some("   ".into()),
                license: None,
                homepage: None,
                min_runner_version: None,
                session_prefix: None,
                session_prefixes: vec![],
                icon: None,
                aliases: vec![],
                capabilities: PluginCapabilities::default(),
                runtime: None,
                files: vec![],
            },
            RegistryPluginEntry {
                id: "installed_fallback".into(),
                name: "Installed Fallback".into(),
                display_name: None,
                version: "1.5.0".into(),
                category: "agent".into(),
                description: "Catalog provides min_runner_version".into(),
                author: Some("Catalog Author".into()),
                license: Some("Apache-2.0".into()),
                homepage: Some("https://example.com/catalog".into()),
                min_runner_version: Some("2.8.80".into()),
                session_prefix: None,
                session_prefixes: vec![],
                icon: None,
                aliases: vec![],
                capabilities: PluginCapabilities::default(),
                runtime: None,
                files: vec![],
            },
        ],
    };

    let mut state = PluginStateFile::default();
    state.installed.insert(
        "installed_fallback".into(),
        InstalledPluginRecord {
            id: "installed_fallback".into(),
            version: "1.4.0".into(),
            enabled: false,
            install_dir: dir
                .path()
                .join("installed_fallback")
                .to_string_lossy()
                .into(),
            installed_at: "2026-12-26T00:00:00Z".into(),
            source_url: Some(reg_url.into()),
            runtime_status: "disabled".into(),
            error: None,
            allowed_workspaces: Vec::new(),
            manifest: PluginManifest {
                schema_version: 1,
                id: "installed_fallback".into(),
                name: "Installed Fallback".into(),
                display_name: None,
                version: "1.4.0".into(),
                category: "agent".into(),
                description: "Installed manifest without min_runner_version".into(),
                author: Some("Manifest Author".into()),
                license: Some("BSD-3-Clause".into()),
                homepage: Some("https://example.com/manifest".into()),
                min_runner_version: None,
                session_prefix: None,
                session_prefixes: vec![],
                icon: None,
                aliases: vec![],
                capabilities: PluginCapabilities::default(),
                runtime: PluginRuntimeSpec {
                    protocol: "acp".into(),
                    command: "node".into(),
                    args: vec!["adapter.mjs".into()],
                    binary_hints: vec![],
                    env: BTreeMap::new(),
                },
            },
        },
    );

    let views = manager.build_plugins_view(state, Some(reg), reg_url, false);
    assert_eq!(views.len(), 3);

    let rich = views.iter().find(|v| v.id == "rich_plugin").unwrap();
    let rich_json = serde_json::to_value(rich).unwrap();
    assert_eq!(rich_json["minRunnerVersion"], "2.9.0");
    assert_eq!(rich_json["author"], "Tanner");
    assert_eq!(rich_json["license"], "MIT");
    assert_eq!(rich_json["homepage"], "https://example.com/rich-plugin");
    assert_eq!(rich_json["sourceUrl"], reg_url);

    let sparse = views.iter().find(|v| v.id == "sparse_plugin").unwrap();
    let sparse_json = serde_json::to_value(sparse).unwrap();
    let sparse_obj = sparse_json.as_object().unwrap();
    assert!(!sparse_obj.contains_key("minRunnerVersion"));
    assert!(!sparse_obj.contains_key("author"));
    assert!(!sparse_obj.contains_key("license"));
    assert!(!sparse_obj.contains_key("homepage"));
    assert_eq!(sparse_json["sourceUrl"], reg_url);

    let installed = views.iter().find(|v| v.id == "installed_fallback").unwrap();
    let installed_json = serde_json::to_value(installed).unwrap();
    let installed_obj = installed_json.as_object().unwrap();
    assert_eq!(installed_json["version"], "1.5.0");
    assert_eq!(installed_json["installedVersion"], "1.4.0");
    assert!(!installed_obj.contains_key("minRunnerVersion"));
    assert_eq!(installed_json["author"], "Manifest Author");
    assert_eq!(installed_json["license"], "BSD-3-Clause");
    assert_eq!(installed_json["homepage"], "https://example.com/manifest");
    assert_eq!(installed_json["sourceUrl"], reg_url);
}

#[test]
fn build_plugins_view_distinguishes_installed_and_catalog_min_runner_version() {
    let dir = tempfile::tempdir().unwrap();
    let manager = PluginManager::with_dir(dir.path().join("state"));
    let reg_url = "https://raw.githubusercontent.com/xiaoran7/agenthub-plugins/main/registry.json";

    let make_registry_entry =
        |id: &str, version: &str, min_runner: Option<&str>| RegistryPluginEntry {
            id: id.into(),
            name: id.into(),
            display_name: None,
            version: version.into(),
            category: "agent".into(),
            description: "Catalog target entry".into(),
            author: None,
            license: None,
            homepage: None,
            min_runner_version: min_runner.map(str::to_string),
            session_prefix: None,
            session_prefixes: vec![],
            icon: None,
            aliases: vec![],
            capabilities: PluginCapabilities::default(),
            runtime: None,
            files: vec![],
        };

    let make_installed_record =
        |id: &str, version: &str, min_runner: Option<&str>| InstalledPluginRecord {
            id: id.into(),
            version: version.into(),
            enabled: true,
            install_dir: dir.path().join(id).to_string_lossy().into(),
            installed_at: "2026-12-26T00:00:00Z".into(),
            source_url: Some(reg_url.into()),
            runtime_status: "ready".into(),
            error: None,
            allowed_workspaces: Vec::new(),
            manifest: PluginManifest {
                schema_version: 1,
                id: id.into(),
                name: id.into(),
                display_name: None,
                version: version.into(),
                category: "agent".into(),
                description: "Installed manifest".into(),
                author: None,
                license: None,
                homepage: None,
                min_runner_version: min_runner.map(str::to_string),
                session_prefix: None,
                session_prefixes: vec![],
                icon: None,
                aliases: vec![],
                capabilities: PluginCapabilities::default(),
                runtime: PluginRuntimeSpec {
                    protocol: "acp".into(),
                    command: "node".into(),
                    args: vec!["adapter.mjs".into()],
                    binary_hints: vec![],
                    env: BTreeMap::new(),
                },
            },
        };

    let reg = RegistryDocument {
        schema_version: 1,
        name: Some("Official".into()),
        generated_at: None,
        plugins: vec![
            make_registry_entry("installed_undeclared", "2.0.0", Some("3.0.0")),
            make_registry_entry("installed_older_min", "2.0.0", Some("3.0.0")),
            make_registry_entry("catalog_only_v2", "2.0.0", Some("3.0.0")),
        ],
    };

    let mut state = PluginStateFile::default();
    state.installed.insert(
        "installed_undeclared".into(),
        make_installed_record("installed_undeclared", "1.0.0", None),
    );
    state.installed.insert(
        "installed_older_min".into(),
        make_installed_record("installed_older_min", "1.0.0", Some("2.8.0")),
    );

    let views = manager.build_plugins_view(state, Some(reg), reg_url, false);

    // Installed v1 without min_runner_version must not inherit catalog v2's 3.0.0 requirement.
    let undeclared = views
        .iter()
        .find(|v| v.id == "installed_undeclared")
        .unwrap();
    let undeclared_json = serde_json::to_value(undeclared).unwrap();
    assert_eq!(undeclared_json["installedVersion"], "1.0.0");
    assert_eq!(undeclared_json["version"], "2.0.0");
    assert!(
        !undeclared_json
            .as_object()
            .unwrap()
            .contains_key("minRunnerVersion")
    );

    // Installed v1 declaring 2.8.0 keeps its own requirement instead of catalog v2's 3.0.0.
    let older_min = views
        .iter()
        .find(|v| v.id == "installed_older_min")
        .unwrap();
    let older_min_json = serde_json::to_value(older_min).unwrap();
    assert_eq!(older_min_json["installedVersion"], "1.0.0");
    assert_eq!(older_min_json["version"], "2.0.0");
    assert_eq!(older_min_json["minRunnerVersion"], "2.8.0");

    // Uninstalled catalog v2 still projects its 3.0.0 requirement for install compatibility checks.
    let catalog_only = views.iter().find(|v| v.id == "catalog_only_v2").unwrap();
    let catalog_only_json = serde_json::to_value(catalog_only).unwrap();
    assert_eq!(catalog_only_json["installed"], false);
    assert_eq!(catalog_only_json["version"], "2.0.0");
    assert_eq!(catalog_only_json["minRunnerVersion"], "3.0.0");
}
