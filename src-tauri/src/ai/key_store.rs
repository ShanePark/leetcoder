use reqwest::header::HeaderValue;
use serde_json::{json, Value};
use std::fmt;
use std::fs;
use std::io::ErrorKind;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tempfile::NamedTempFile;

use super::AiProvider;

static CREDENTIALS_LOCK: Mutex<()> = Mutex::new(());
const UNREADABLE: &str = "The saved API key could not be read. Save the key again.";

/// An API key. It deliberately implements neither `Serialize` nor `Display`, so
/// it can only leave this type through `expose`.
pub(super) struct ApiKey(String);

impl ApiKey {
    pub(super) fn new(raw: &str) -> Result<Self, String> {
        // Keys never contain whitespace, so a space or line break can only come
        // from copying, including a key wrapped across lines.
        let key: String = raw.split_whitespace().collect();
        if key.is_empty() {
            return Err("Enter an API key.".to_string());
        }
        // Rejecting this here keeps every later header construction infallible
        // in practice, and the message never repeats the input.
        if HeaderValue::from_str(&key).is_err() {
            return Err("The API key contains invalid characters.".to_string());
        }
        Ok(Self(key))
    }

    pub(super) fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for ApiKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ApiKey(<redacted>)")
    }
}

fn key_path(config_dir: &Path, provider: AiProvider) -> PathBuf {
    config_dir.join(match provider {
        AiProvider::Anthropic => "ai-credentials.json",
        AiProvider::OpenAi => "ai-credentials-openai.json",
    })
}

// JSON parse errors may quote the input, so they never leave this boundary.
pub(super) fn load(config_dir: &Path, provider: AiProvider) -> Result<Option<ApiKey>, String> {
    let _guard = CREDENTIALS_LOCK
        .lock()
        .map_err(|_| UNREADABLE.to_string())?;
    let bytes = match fs::read(key_path(config_dir, provider)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(UNREADABLE.to_string()),
    };
    let document: Value = serde_json::from_slice(&bytes).map_err(|_| UNREADABLE.to_string())?;
    let raw = document
        .get(provider.id())
        .and_then(|entry| entry.get("apiKey"))
        .and_then(Value::as_str)
        .ok_or_else(|| UNREADABLE.to_string())?;
    ApiKey::new(raw)
        .map(Some)
        .map_err(|_| UNREADABLE.to_string())
}

pub(super) fn save(config_dir: &Path, provider: AiProvider, key: &ApiKey) -> Result<(), String> {
    let _guard = CREDENTIALS_LOCK
        .lock()
        .map_err(|_| UNREADABLE.to_string())?;
    let failed = |error: std::io::Error| format!("Could not save the API key: {error}");
    fs::create_dir_all(config_dir).map_err(failed)?;
    let document = json!({ provider.id(): { "kind": "apiKey", "apiKey": key.expose() } });
    let mut temporary = NamedTempFile::new_in(config_dir).map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(failed)?;
    }
    temporary
        .write_all(document.to_string().as_bytes())
        .map_err(failed)?;
    temporary.flush().map_err(failed)?;
    temporary
        .persist(key_path(config_dir, provider))
        .map_err(|error| failed(error.error))?;
    Ok(())
}

pub(super) fn clear(config_dir: &Path, provider: AiProvider) -> Result<(), String> {
    let _guard = CREDENTIALS_LOCK
        .lock()
        .map_err(|_| UNREADABLE.to_string())?;
    match fs::remove_file(key_path(config_dir, provider)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove the API key: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_keys_are_saved_replaced_and_removed_independently() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        save(
            path,
            AiProvider::Anthropic,
            &ApiKey::new("claude-secret").unwrap(),
        )
        .unwrap();
        save(
            path,
            AiProvider::OpenAi,
            &ApiKey::new("openai-secret").unwrap(),
        )
        .unwrap();
        save(
            path,
            AiProvider::OpenAi,
            &ApiKey::new("openai-replacement").unwrap(),
        )
        .unwrap();
        assert_eq!(
            load(path, AiProvider::Anthropic).unwrap().unwrap().expose(),
            "claude-secret"
        );
        assert_eq!(
            load(path, AiProvider::OpenAi).unwrap().unwrap().expose(),
            "openai-replacement"
        );
        clear(path, AiProvider::Anthropic).unwrap();
        clear(path, AiProvider::Anthropic).unwrap();
        assert!(load(path, AiProvider::Anthropic).unwrap().is_none());
        assert_eq!(
            load(path, AiProvider::OpenAi).unwrap().unwrap().expose(),
            "openai-replacement"
        );
    }

    #[test]
    fn existing_claude_file_is_read_without_migration_or_network() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join("ai-credentials.json"),
            br#"{"anthropic":{"kind":"apiKey","apiKey":"legacy-secret"}}"#,
        )
        .unwrap();
        assert_eq!(
            load(root.path(), AiProvider::Anthropic)
                .unwrap()
                .unwrap()
                .expose(),
            "legacy-secret"
        );
        assert!(load(root.path(), AiProvider::OpenAi).unwrap().is_none());
    }

    #[test]
    fn malformed_key_files_cannot_echo_the_secret_in_errors() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            key_path(root.path(), AiProvider::OpenAi),
            b"secret-invalid-json",
        )
        .unwrap();
        let error = load(root.path(), AiProvider::OpenAi).unwrap_err();
        assert_eq!(error, UNREADABLE);
        assert!(!error.contains("secret-invalid-json"));
    }

    #[cfg(unix)]
    #[test]
    fn new_and_replaced_provider_files_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        for provider in [AiProvider::Anthropic, AiProvider::OpenAi] {
            for key in ["first-secret", "second-secret"] {
                save(root.path(), provider, &ApiKey::new(key).unwrap()).unwrap();
                let mode = fs::metadata(key_path(root.path(), provider))
                    .unwrap()
                    .permissions()
                    .mode();
                assert_eq!(mode & 0o777, 0o600);
            }
        }
    }
}
