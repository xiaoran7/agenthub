use super::*;

const MAX_PROMPT_ATTACHMENTS: usize = 16;
const MAX_TOTAL_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;

pub(super) struct PreparedPromptInput {
    pub(super) effective_text: String,
    pub(super) display_text: String,
    pub(super) image_blocks: Vec<Value>,
    pub(super) preview_images: Vec<Value>,
    pub(super) codex_extra_inputs: Vec<Value>,
}

fn write_private_attachment(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(bytes)?;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes)
    }
}

pub(super) fn validate_prompt_payload(
    text: &str,
    attachments: &[PromptAttachment],
) -> Result<(), NativeError> {
    if (text.trim().is_empty() && attachments.is_empty()) || text.len() > 512 * 1024 {
        return Err(NativeError::rejected("invalid_prompt"));
    }
    if attachments.len() > MAX_PROMPT_ATTACHMENTS {
        return Err(NativeError::rejected("too_many_attachments"));
    }
    let total_attachment_bytes: usize = attachments
        .iter()
        .try_fold(0usize, |acc, att| acc.checked_add(att.data.len()))
        .unwrap_or(usize::MAX);
    if total_attachment_bytes > MAX_TOTAL_ATTACHMENT_BYTES {
        return Err(NativeError::rejected("attachments_too_large"));
    }
    if text.trim_start().starts_with('/') {
        return Err(NativeError::rejected("slash_not_supported"));
    }
    Ok(())
}

pub(super) fn prepare_prompt_input(
    hub_id: &str,
    client_cmd_id: &str,
    text: &str,
    attachments: &[PromptAttachment],
) -> Result<PreparedPromptInput, NativeError> {
    validate_prompt_payload(text, attachments)?;

    let mut preview_images: Vec<Value> = Vec::new();
    let mut non_preview_names: Vec<String> = Vec::new();
    let mut decoded_attachments: Vec<Option<Vec<u8>>> = Vec::with_capacity(attachments.len());
    for att in attachments {
        let is_base64 = att.encoding.as_deref() == Some("base64");
        let decoded = if is_base64 {
            decode_base64_bytes(&att.data)
        } else {
            None
        };
        let verified_mime = decoded
            .as_deref()
            .filter(|_| crate::conversation::images::is_supported_image_mime(&att.media_type))
            .and_then(crate::conversation::images::sniff_image_magic_mime);
        let added_preview = verified_mime.is_some()
            && preview_images.len() < crate::conversation::images::MAX_IMAGES_PER_MESSAGE
            && crate::conversation::images::build_image_entry(
                verified_mime.unwrap_or(&att.media_type),
                &att.data,
                Some(&att.name),
            )
            .map(|entry| {
                preview_images.push(entry);
                true
            })
            .unwrap_or(false);
        if !added_preview {
            non_preview_names.push(format!("[附件: {}]", att.name));
        }
        decoded_attachments.push(decoded);
    }
    let display_text = if non_preview_names.is_empty() {
        text.to_owned()
    } else {
        let names = non_preview_names.join(" ");
        if text.trim().is_empty() {
            names
        } else {
            format!("{names}\n{text}")
        }
    };

    let mut effective_text = text.to_owned();
    let mut image_blocks: Vec<Value> = Vec::new();
    let mut codex_extra_inputs: Vec<Value> = Vec::new();

    if !attachments.is_empty() {
        let attach_base = crate::collectors::home_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join(".agenthub")
            .join("tmp")
            .join("attachments");
        let attach_dir = attach_base.join(hub_id);
        let _ = std::fs::create_dir_all(&attach_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&attach_base, std::fs::Permissions::from_mode(0o700));
            let _ = std::fs::set_permissions(&attach_dir, std::fs::Permissions::from_mode(0o700));
        }
        if let Ok(entries) = std::fs::read_dir(&attach_dir) {
            let cutoff =
                std::time::SystemTime::now().checked_sub(std::time::Duration::from_secs(24 * 3600));
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file()
                    && let Some(cutoff_ts) = cutoff
                    && entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .is_ok_and(|mtime| mtime < cutoff_ts)
                {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        let cmd_prefix: String = client_cmd_id
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(12)
            .collect();
        let cmd_prefix = if cmd_prefix.is_empty() {
            "turn".to_string()
        } else {
            cmd_prefix
        };
        let mut attachment_notes = Vec::new();
        for (idx, att) in attachments.iter().enumerate() {
            let safe_name: String = att
                .name
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                        c
                    } else {
                        '_'
                    }
                })
                .take(96)
                .collect();
            let file_name = if safe_name.is_empty() {
                format!("{cmd_prefix}_attachment_{idx}")
            } else {
                format!("{cmd_prefix}_{idx}_{safe_name}")
            };
            let file_path = attach_dir.join(&file_name);
            let is_base64 = att.encoding.as_deref() == Some("base64");
            if is_base64 {
                let decoded_bytes = decoded_attachments.get(idx).and_then(|opt| opt.as_deref());
                let saved_ok = decoded_bytes
                    .is_some_and(|bytes| write_private_attachment(&file_path, bytes).is_ok());
                let verified_mime = decoded_bytes
                    .filter(|_| {
                        crate::conversation::images::is_supported_image_mime(&att.media_type)
                    })
                    .and_then(crate::conversation::images::sniff_image_magic_mime);
                if let Some(clean_mime) = verified_mime {
                    image_blocks.push(json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": clean_mime,
                            "data": att.data.trim(),
                        }
                    }));
                    if saved_ok {
                        codex_extra_inputs.push(json!({
                            "type": "localImage",
                            "path": file_path.to_string_lossy(),
                        }));
                    }
                }
                if saved_ok {
                    attachment_notes.push(format!(
                        "[附件 {}: {} (已保存至本地临时路径: {})]",
                        att.name,
                        att.media_type,
                        file_path.display()
                    ));
                } else {
                    attachment_notes.push(format!("[附件 {}: {}]", att.name, att.media_type));
                }
            } else {
                let saved_ok = write_private_attachment(&file_path, att.data.as_bytes()).is_ok();
                if att.data.len() <= 64 * 1024 {
                    attachment_notes.push(format!(
                        "[附件 {} ({})]:\n```\n{}\n```",
                        att.name,
                        file_path.display(),
                        att.data
                    ));
                } else if saved_ok {
                    attachment_notes.push(format!(
                        "[附件 {}: 已保存至本地临时路径 {}]",
                        att.name,
                        file_path.display()
                    ));
                }
            }
        }
        if !attachment_notes.is_empty() {
            let prefix = attachment_notes.join("\n\n");
            effective_text = if effective_text.trim().is_empty() {
                prefix
            } else {
                format!("{prefix}\n\n{effective_text}")
            };
        }
    }

    Ok(PreparedPromptInput {
        effective_text,
        display_text,
        image_blocks,
        preview_images,
        codex_extra_inputs,
    })
}
