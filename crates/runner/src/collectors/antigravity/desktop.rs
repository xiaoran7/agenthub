//! Windows Antigravity Desktop ships the Hub server alongside the Electron app.
//! Only an interactive request may start it. A live desktop stays user-owned.

use std::{
    io,
    os::windows::ffi::OsStrExt,
    path::Path,
    process::{Child, Command, Stdio},
    ptr, thread,
    time::{Duration, Instant},
};

use super::{
    AntigravityDaemonEndpoint, invalidate_antigravity_daemon_caches,
    models::load_started_server_models, read_daemon_endpoints,
};
use crate::collectors::{ChildJob, configure_process_group, home_dir};

const SERVER: &str = "resources/bin/language_server.exe";

pub(crate) fn is_installed(root: &Path) -> bool {
    root.join("Antigravity.exe").is_file() && root.join(SERVER).is_file()
}

// The server's own version identifies the engine, not the installed desktop
// release. Like Desktop, pass the actual product version on every cold start.
fn desktop_version(exe: &Path) -> io::Result<String> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VS_FIXEDFILEINFO, VerQueryValueW,
    };
    let path: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut info = ptr::null_mut();
    let mut len = 0;
    // SAFETY: path and the root sub-block are nul terminated. The version
    // buffer owns the returned pointer until the fixed fields are copied.
    let version = unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), ptr::null_mut());
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut bytes = vec![0u8; size as usize];
        if GetFileVersionInfoW(path.as_ptr(), 0, size, bytes.as_mut_ptr().cast()) == 0
            || VerQueryValueW(
                bytes.as_ptr().cast(),
                windows_sys::w!("\\"),
                &mut info,
                &mut len,
            ) == 0
            || len < size_of::<VS_FIXEDFILEINFO>() as u32
            || info.is_null()
        {
            return Err(io::Error::other("Missing Antigravity file version"));
        }
        info.cast::<VS_FIXEDFILEINFO>().read_unaligned()
    };
    let major_minor = version.dwProductVersionMS;
    let patch = version.dwProductVersionLS >> 16;
    Ok(format!(
        "{}.{}.{patch}",
        major_minor >> 16,
        major_minor & 0xffff
    ))
}

pub(crate) struct DesktopServer {
    child: Child,
    _job: ChildJob,
    pub(crate) endpoint: AntigravityDaemonEndpoint,
}

impl DesktopServer {
    pub(crate) fn start(root: &Path) -> io::Result<Self> {
        let home = home_dir()
            .ok_or_else(|| io::Error::other("Antigravity home not found"))?
            .join(".gemini/antigravity");
        let token = uuid::Uuid::new_v4().to_string();
        let version = desktop_version(&root.join("Antigravity.exe"))?;
        let mut command = Command::new(root.join(SERVER));
        command
            .args([
                "--standalone",
                "--override_ide_name=antigravity",
                "--override_ide_version",
                &version,
                "--override_user_agent_name=antigravity",
                "--subclient_type=hub",
                "--app_data_dir=antigravity",
                "--csrf_token",
                &token,
                "--exit_on_stdin_close",
            ])
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        configure_process_group(&mut command);
        let mut child = command.spawn()?;
        let job = ChildJob::attach(&child).inspect_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
        })?;

        // Only accept the descriptor written by this launch. Old Hub files can
        // survive a crash, and the user's desktop can start independently.
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline {
            if child.try_wait()?.is_some() {
                return Err(io::Error::other("Antigravity exited during startup"));
            }
            if let Some(endpoint) = read_daemon_endpoints(&home)
                .into_iter()
                .find(|ep| ep.csrf_token == token)
            {
                invalidate_antigravity_daemon_caches();
                let server = Self {
                    child,
                    _job: job,
                    endpoint,
                };
                load_started_server_models(&server.endpoint)?;
                return Ok(server);
            }
            thread::sleep(Duration::from_millis(150));
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    pub(crate) fn is_running(&mut self) -> io::Result<bool> {
        self.child.try_wait().map(|exit| exit.is_none())
    }
}

impl Drop for DesktopServer {
    fn drop(&mut self) {
        // EOF lets the server flush storage and remove its discovery file.
        // Closing the job also reaps descendants if shutdown stalls.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_millis(750);
        while Instant::now() < deadline && matches!(self.child.try_wait(), Ok(None)) {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_a_complete_desktop_install_is_launchable() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Antigravity");
        fs::create_dir_all(root.join("resources/bin")).unwrap();
        fs::write(root.join("conversation_summaries.db"), []).unwrap();
        assert!(!is_installed(&root));
        fs::write(root.join("Antigravity.exe"), []).unwrap();
        assert!(!is_installed(&root));
        fs::write(root.join(SERVER), []).unwrap();
        assert!(is_installed(&root));
        assert!(!crate::collectors::is_antigravity_cli_available(
            &root.join("Antigravity.exe")
        ));
    }
}
