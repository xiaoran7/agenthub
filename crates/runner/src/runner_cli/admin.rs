use std::{path::PathBuf, time::Duration};

use agenthub_runner::{
    auth::{AuthManager, AuthProvider},
    device::DeviceIdentity,
    domain::AgentType,
    gateway::push_outbox,
    outbox::Outbox,
    sync::{SyncAck, SyncBatch, apply_sync_ack, prepare_sync_batch},
};
use anyhow::{Context, Result, bail};
use serde_json::json;

use super::{
    args::{
        Agent, AgentSelection, AuthCommand, DeviceCommand, OutboxCommand, PluginCommand,
        SyncCommand,
    },
    helpers::{gateway_client, nonzero_duration, read_json_file},
};

pub fn handle_outbox(command: OutboxCommand) -> Result<()> {
    match command {
        OutboxCommand::Stats { db } => {
            let outbox = Outbox::open(db)?;
            println!("{}", serde_json::to_string_pretty(&outbox.stats()?)?);
        }
        OutboxCommand::Pending {
            db,
            device_id,
            limit,
        } => {
            let outbox = Outbox::open(db)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&outbox.pending(&device_id, limit)?)?
            );
        }
        OutboxCommand::Ack {
            db,
            device_id,
            through,
        } => {
            let mut outbox = Outbox::open(db)?;
            let removed = outbox.acknowledge_through(&device_id, through)?;
            println!("{}", serde_json::json!({ "acknowledged": removed }));
        }
        OutboxCommand::Health { db } => {
            let outbox = Outbox::open(db)?;
            let mut health = Vec::new();
            for agent_type in [
                AgentType::ClaudeCode,
                AgentType::Codex,
                AgentType::Antigravity,
            ] {
                if let Some(adapter_health) = outbox.adapter_health(agent_type)? {
                    health.push(adapter_health);
                }
            }
            println!("{}", serde_json::to_string_pretty(&health)?);
        }
    }
    Ok(())
}

pub fn handle_device(
    command: DeviceCommand,
    _default_identity_path: Option<&PathBuf>,
) -> Result<()> {
    match command {
        DeviceCommand::Init { identity } => {
            let device_identity = DeviceIdentity::generate();
            device_identity
                .save_new(&identity)
                .with_context(|| format!("failed to create {}", identity.display()))?;
            println!("{}", serde_json::to_string_pretty(&device_identity.info())?);
        }
        DeviceCommand::Show { identity } => {
            let device_identity = DeviceIdentity::load(&identity)
                .with_context(|| format!("failed to load {}", identity.display()))?;
            println!("{}", serde_json::to_string_pretty(&device_identity.info())?);
        }
        DeviceCommand::Name { identity, name } => {
            let name = name.trim();
            agenthub_runner::device_name::write_configured_name(&identity, name).with_context(
                || {
                    format!(
                        "failed to write the device name beside {}",
                        identity.display()
                    )
                },
            )?;
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({
                    "device_name": agenthub_runner::device_name::resolve(
                        if name.is_empty() { None } else { Some(name) },
                        Some(&identity),
                    ),
                }))?
            );
        }
        DeviceCommand::Bind {
            identity,
            server,
            binding_code,
            timeout_seconds,
            gateway_ca_cert,
        } => {
            let device_identity = DeviceIdentity::load(&identity)
                .with_context(|| format!("failed to load {}", identity.display()))?;
            let client = gateway_client(
                &server,
                nonzero_duration("gateway timeout", timeout_seconds)?,
                gateway_ca_cert.as_deref(),
            )?;
            let dev_name = agenthub_runner::device_name::resolve(None, Some(&identity));
            let binding = client
                .bind(&device_identity, &binding_code, Some(&dev_name))
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            println!("{}", serde_json::to_string_pretty(&binding)?);
        }
    }
    Ok(())
}

pub fn handle_sync(
    command: SyncCommand,
    _device_id: &str,
    _runtime_identity: Option<&DeviceIdentity>,
) -> Result<()> {
    match command {
        SyncCommand::Prepare {
            identity,
            db,
            limit,
        } => {
            let device_identity = DeviceIdentity::load(&identity)
                .with_context(|| format!("failed to load {}", identity.display()))?;
            let outbox = Outbox::open(db)?;
            if let Some(batch) = prepare_sync_batch(&outbox, &device_identity, limit)? {
                println!("{}", serde_json::to_string_pretty(&batch)?);
            } else {
                println!("{}", serde_json::json!({ "pending": 0 }));
            }
        }
        SyncCommand::Verify { batch } => {
            let batch: SyncBatch = read_json_file(&batch)?;
            batch.verify()?;
            println!(
                "{}",
                serde_json::json!({
                    "valid": true,
                    "device_id": batch.device_id,
                    "batch_id": batch.batch_id,
                    "first_sequence": batch.first_sequence,
                    "last_sequence": batch.last_sequence
                })
            );
        }
        SyncCommand::Ack {
            db,
            batch,
            acknowledgement,
        } => {
            let batch: SyncBatch = read_json_file(&batch)?;
            let acknowledgement: SyncAck = read_json_file(&acknowledgement)?;
            let mut outbox = Outbox::open(db)?;
            let removed = apply_sync_ack(&mut outbox, &batch, &acknowledgement)?;
            println!("{}", serde_json::json!({ "acknowledged": removed }));
        }
        SyncCommand::Push {
            identity,
            db,
            server,
            limit,
            max_batches,
            timeout_seconds,
            gateway_ca_cert,
        } => {
            let device_identity = DeviceIdentity::load(&identity)
                .with_context(|| format!("failed to load {}", identity.display()))?;
            let client = gateway_client(
                &server,
                nonzero_duration("gateway timeout", timeout_seconds)?,
                gateway_ca_cert.as_deref(),
            )?;
            let mut outbox = Outbox::open(db)?;
            let summary = push_outbox(&client, &mut outbox, &device_identity, limit, max_batches)
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            if summary.batches_sent == 0 && summary.pending_events > 0 {
                eprintln!(
                    "warning: {} pending events belong to a different device ID; \
                     they were likely collected without --identity",
                    summary.pending_events
                );
            }
            println!("{}", serde_json::to_string_pretty(&summary)?);
        }
    }
    Ok(())
}

pub fn handle_auth(
    runtime_identity: Option<&DeviceIdentity>,
    auth_cache: Option<PathBuf>,
    allow_credential_access: bool,
    claude_binary: PathBuf,
    codex_binary: PathBuf,
    command: AuthCommand,
) -> Result<()> {
    let mut manager = AuthManager::from_identity(
        runtime_identity,
        auth_cache,
        allow_credential_access,
        claude_binary,
        codex_binary,
        Duration::from_secs(15),
    )
    .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
    match command {
        AuthCommand::Status { agent } => {
            print_auth_snapshots(&mut manager, agent, false)?;
        }
        AuthCommand::Refresh { agent } => {
            print_auth_snapshots(&mut manager, agent, true)?;
        }
        AuthCommand::Login { agent } => {
            let result = manager
                .login(auth_provider(agent)?)
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        AuthCommand::Logout { agent } => {
            let result = manager
                .logout(auth_provider(agent)?)
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        AuthCommand::Quota { agent } => {
            print_auth_snapshots(&mut manager, agent, false)?;
        }
        AuthCommand::ResetCodex { credit_id } => {
            let result = manager
                .consume_codex_reset(credit_id.as_deref())
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        AuthCommand::Token { agent, reveal } => {
            if !reveal {
                bail!("raw token output requires --reveal and --allow-credential-access");
            }
            let result = manager
                .tokens(auth_provider(agent)?)
                .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            println!("{}", serde_json::to_string_pretty(&result)?);
        }
        AuthCommand::ClearCache { agent } => {
            for provider in auth_providers(agent)? {
                manager
                    .clear_cache(provider)
                    .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
            }
            println!("{}", serde_json::json!({ "cleared": true }));
        }
    }
    Ok(())
}

pub fn auth_provider(agent: Agent) -> Result<AuthProvider> {
    match agent {
        Agent::Claude => Ok(AuthProvider::ClaudeCode),
        Agent::Codex => Ok(AuthProvider::Codex),
        Agent::Antigravity => Ok(AuthProvider::Antigravity),
    }
}

pub fn auth_providers(selection: AgentSelection) -> Result<Vec<AuthProvider>> {
    match selection {
        AgentSelection::All => Ok(vec![
            AuthProvider::ClaudeCode,
            AuthProvider::Codex,
            AuthProvider::Antigravity,
        ]),
        AgentSelection::Claude => Ok(vec![AuthProvider::ClaudeCode]),
        AgentSelection::Codex => Ok(vec![AuthProvider::Codex]),
        AgentSelection::Antigravity => Ok(vec![AuthProvider::Antigravity]),
    }
}

pub fn handle_plugin(command: PluginCommand) -> Result<()> {
    match command {
        PluginCommand::List => {
            let (plugins, registry_url) = agenthub_runner::plugins::list_local_plugins_view();
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "registry_url": registry_url,
                    "plugins": plugins,
                }))?
            );
        }
        PluginCommand::Catalog => {
            let (plugins, registry_url, error) = agenthub_runner::plugins::list_plugins_view(true);
            if let Some(err) = error {
                bail!("failed to fetch plugin catalog ({registry_url}): {err}");
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "registry_url": registry_url,
                    "plugins": plugins,
                }))?
            );
        }
        PluginCommand::Install { id, source, enable } => {
            install_plugin_cli(
                &id,
                source.as_deref(),
                enable,
                &mut std::io::stdout().lock(),
                &mut std::io::stderr().lock(),
            )?;
        }
        PluginCommand::Uninstall { id } => {
            agenthub_runner::plugins::uninstall_plugin(&id).map_err(anyhow::Error::msg)?;
            println!("{}", serde_json::json!({ "uninstalled": id }));
        }
        PluginCommand::Enable { id } => {
            let rec = agenthub_runner::plugins::toggle_plugin(&id, Some(true))
                .map_err(anyhow::Error::msg)?;
            println!("{}", serde_json::to_string_pretty(&rec)?);
        }
        PluginCommand::Disable { id } => {
            let rec = agenthub_runner::plugins::toggle_plugin(&id, Some(false))
                .map_err(anyhow::Error::msg)?;
            println!("{}", serde_json::to_string_pretty(&rec)?);
        }
        PluginCommand::SetRegistry { url } => {
            let effective = agenthub_runner::plugins::set_registry_url(Some(&url))
                .map_err(anyhow::Error::msg)?;
            println!("{}", serde_json::json!({ "registry_url": effective }));
        }
        PluginCommand::Workspaces { id, set, clear } => {
            let payload = resolve_plugin_workspaces_json(&id, &set, clear)?;
            println!("{}", serde_json::to_string_pretty(&payload)?);
        }
    }
    Ok(())
}

fn resolve_plugin_workspaces_json(
    id: &str,
    set: &[String],
    clear: bool,
) -> Result<serde_json::Value> {
    let rec = if clear {
        agenthub_runner::plugins::set_plugin_allowed_workspaces(id, &[])
            .map_err(anyhow::Error::msg)?
    } else if !set.is_empty() {
        agenthub_runner::plugins::set_plugin_allowed_workspaces(id, set)
            .map_err(anyhow::Error::msg)?
    } else {
        agenthub_runner::plugins::validate_plugin_id(id).map_err(anyhow::Error::msg)?;
        agenthub_runner::plugins::get_installed_plugin(id)
            .ok_or_else(|| anyhow::anyhow!("plugin_not_installed:{id}"))?
    };
    Ok(json!({
        "plugin_id": rec.id,
        "allowedWorkspaces": rec.allowed_workspaces,
    }))
}

pub fn print_auth_snapshots(
    manager: &mut AuthManager,
    selection: AgentSelection,
    refresh: bool,
) -> Result<()> {
    let mut snapshots = Vec::new();
    for provider in auth_providers(selection)? {
        let snapshot = if refresh {
            manager.refresh(provider)
        } else {
            manager.status(provider)
        }
        .map_err(|error| anyhow::anyhow!("{}: {error}", error.code()))?;
        snapshots.push(snapshot);
    }
    println!("{}", serde_json::to_string_pretty(&snapshots)?);
    Ok(())
}

fn install_plugin_cli(
    id: &str,
    source: Option<&str>,
    enable: bool,
    stdout: &mut impl std::io::Write,
    stderr: &mut impl std::io::Write,
) -> Result<agenthub_runner::plugins::InstalledPluginRecord> {
    let rec =
        agenthub_runner::plugins::install_plugin_with_option(id, source, enable.then_some(true))
            .map_err(anyhow::Error::msg)?;
    writeln!(stdout, "{}", serde_json::to_string_pretty(&rec)?)?;
    if !rec.enabled {
        writeln!(
            stderr,
            "Notice: plugin '{}' is installed but disabled. Plugins run as unsandboxed host subprocesses; run `agenthub plugin enable {}` to activate it.",
            rec.id, rec.id
        )?;
    }
    Ok(rec)
}

#[cfg(test)]
mod tests {
    use std::{ffi::OsString, fs, path::Path};

    use super::*;

    struct EnvVarGuard {
        key: &'static str,
        prev: Option<OsString>,
    }

    impl EnvVarGuard {
        fn set(key: &'static str, value: &str) -> Self {
            let prev = std::env::var_os(key);
            unsafe {
                std::env::set_var(key, value);
            }
            Self { key, prev }
        }
    }

    impl Drop for EnvVarGuard {
        fn drop(&mut self) {
            unsafe {
                match self.prev.take() {
                    Some(v) => std::env::set_var(self.key, v),
                    None => std::env::remove_var(self.key),
                }
            }
        }
    }

    fn write_local_plugin_dir(root: &Path, plugin_id: &str, prefix: &str) -> PathBuf {
        let dir = root.join(plugin_id);
        fs::create_dir_all(&dir).expect("create plugin source dir");
        let manifest = serde_json::json!({
            "schema_version": 1,
            "id": plugin_id,
            "name": "CLI Test Plugin",
            "display_name": "CLI Test Plugin",
            "version": "1.0.0",
            "category": "agent",
            "description": "Test plugin for CLI install defaults",
            "session_prefix": prefix,
            "icon": "icon.svg",
            "runtime": {
                "protocol": "acp",
                "command": "node",
                "args": ["adapter.mjs"]
            },
            "capabilities": {
                "discover": false,
                "launch": false,
                "resume": false,
                "models": false,
                "history": false,
                "approvals": false
            }
        });
        let adapter = r#"
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function out(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  const msg = JSON.parse(t);
  const { id, method } = msg;
  if (method === "initialize") {
    out({ jsonrpc: "2.0", id, result: { protocolVersion: "1.0", agentInfo: { name: "cli-test", version: "1.0.0" } } });
  } else if (method === "agenthub/probe") {
    out({ jsonrpc: "2.0", id, result: { available: true, binary_path: "node", version: "1.0.0" } });
  } else if (id !== undefined) {
    out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
"#;
        let icon = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>"#;
        fs::write(
            dir.join("plugin.json"),
            serde_json::to_vec_pretty(&manifest).expect("serialize manifest"),
        )
        .expect("write plugin.json");
        fs::write(dir.join("adapter.mjs"), adapter).expect("write adapter.mjs");
        fs::write(dir.join("icon.svg"), icon).expect("write icon.svg");
        dir
    }

    #[test]
    fn cli_plugin_install_defaults_disabled_preserves_state_and_manages_workspaces() {
        let plugins_tmp = tempfile::tempdir().expect("create plugins tempdir");
        let sources_tmp = tempfile::tempdir().expect("create sources tempdir");
        let _plugins_dir = EnvVarGuard::set(
            "AGENTHUB_PLUGINS_DIR",
            plugins_tmp.path().to_str().expect("utf8 path"),
        );
        let _allow_insecure = EnvVarGuard::set("AGENTHUB_ALLOW_INSECURE_PLUGIN_REGISTRY", "1");

        let plugin_a_dir = write_local_plugin_dir(sources_tmp.path(), "cli-default-off", "clioff_");
        let plugin_a_src = plugin_a_dir.to_str().expect("utf8 source path");

        // 1. First-time install without --enable stays disabled and prints stderr notice.
        let mut out = Vec::new();
        let mut err = Vec::new();
        let rec = install_plugin_cli(
            "cli-default-off",
            Some(plugin_a_src),
            false,
            &mut out,
            &mut err,
        )
        .expect("first-time install without --enable");
        assert!(
            !rec.enabled,
            "first-time CLI install must default to disabled"
        );
        let stdout_json: serde_json::Value =
            serde_json::from_slice(&out).expect("stdout must remain valid JSON");
        assert_eq!(stdout_json["id"], "cli-default-off");
        assert_eq!(stdout_json["enabled"], false);
        let stderr_text = std::str::from_utf8(&err).expect("utf8 stderr");
        assert!(
            stderr_text.contains("unsandboxed host subprocesses"),
            "stderr should disclose unsandboxed host subprocess execution: {stderr_text}"
        );
        assert!(
            stderr_text.contains("agenthub plugin enable cli-default-off"),
            "stderr should include enable command: {stderr_text}"
        );

        // 2. Reinstall without --enable preserves prior disabled state.
        out.clear();
        err.clear();
        let rec = install_plugin_cli(
            "cli-default-off",
            Some(plugin_a_src),
            false,
            &mut out,
            &mut err,
        )
        .expect("reinstall disabled plugin without --enable");
        assert!(
            !rec.enabled,
            "reinstall without --enable must preserve disabled state"
        );
        assert!(
            !err.is_empty(),
            "disabled reinstall should still print stderr notice"
        );

        // 3. Reinstall with --enable activates the plugin and leaves stderr empty.
        out.clear();
        err.clear();
        let rec = install_plugin_cli(
            "cli-default-off",
            Some(plugin_a_src),
            true,
            &mut out,
            &mut err,
        )
        .expect("reinstall with --enable");
        assert!(rec.enabled, "--enable must activate plugin");
        let stdout_json: serde_json::Value =
            serde_json::from_slice(&out).expect("stdout must remain valid JSON");
        assert_eq!(stdout_json["enabled"], true);
        assert!(
            err.is_empty(),
            "enabled install must not print disabled notice"
        );

        // 4. Reinstall without --enable preserves prior enabled state.
        out.clear();
        err.clear();
        let rec = install_plugin_cli(
            "cli-default-off",
            Some(plugin_a_src),
            false,
            &mut out,
            &mut err,
        )
        .expect("reinstall enabled plugin without --enable");
        assert!(
            rec.enabled,
            "reinstall without --enable must preserve prior enabled state"
        );
        assert!(
            err.is_empty(),
            "preserved enabled reinstall must not print disabled notice"
        );

        // 5. First-time install with --enable activates immediately.
        let plugin_b_dir = write_local_plugin_dir(sources_tmp.path(), "cli-opt-in-on", "clion_");
        let plugin_b_src = plugin_b_dir.to_str().expect("utf8 source path");
        out.clear();
        err.clear();
        let rec = install_plugin_cli(
            "cli-opt-in-on",
            Some(plugin_b_src),
            true,
            &mut out,
            &mut err,
        )
        .expect("first-time install with --enable");
        assert!(
            rec.enabled,
            "first-time install with --enable must activate plugin"
        );
        assert!(
            err.is_empty(),
            "first-time enabled install must not print disabled notice"
        );
        workspace_tests::verify_inspect_set_clear_and_invalid_paths();
    }
}

#[cfg(test)]
#[path = "admin_tests.rs"]
mod workspace_tests;
