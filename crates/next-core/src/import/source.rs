use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, Result};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Registry {
    pub v: u32,
    #[serde(default)]
    pub pending: Value,
    pub rows: Vec<RegistryRow>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RegistryRow {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub deleted: bool,
    pub fields: Value,
}

static TEMPORARY_SEQUENCE: AtomicU64 = AtomicU64::new(0);
struct TemporaryDirectory(PathBuf);
impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Copy an explicitly selected Mast profile with SQLite's online backup, then read the copy.
pub fn read_mast_registry(profile: &Path) -> Result<Registry> {
    use std::os::unix::fs::DirBuilderExt;
    let sequence = TEMPORARY_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let directory =
        std::env::temp_dir().join(format!("mast-import-{}-{sequence}", std::process::id()));
    std::fs::DirBuilder::new().mode(0o700).create(&directory)?;
    let temporary = TemporaryDirectory(directory);
    let source = std::fs::canonicalize(profile.join("docs.sqlite3"))?;
    if profile.join("docs.sqlite3-wal").exists() && !profile.join("docs.sqlite3-shm").exists() {
        return Err(Error::Invalid("Mast's database has a write-ahead log without shared memory; the backup cannot be made read-only".into()));
    }
    let mut uri = String::from("file:");
    for byte in source.to_string_lossy().bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri.push_str("?mode=ro");
    let backup = temporary.0.join("docs.sqlite3");
    let destination = backup
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let result = std::process::Command::new("sqlite3")
        .args([
            "-readonly",
            "-batch",
            &uri,
            &format!(".backup \"{destination}\""),
        ])
        .output()?;
    if !result.status.success() {
        return Err(Error::Invalid("could not back up Mast's database".into()));
    }
    if let Some(root) = profile.parent().and_then(Path::parent) {
        let registry = root.join("local-profile.json");
        if registry.is_file() {
            std::fs::copy(registry, temporary.0.join("local-profile.json"))?;
        }
    }
    read_registry(&backup)
}

/// Open only a previously exported SQLite backup inside the system temporary directory.
/// Canonicalization occurs before opening so symlinks cannot bypass the boundary.
pub fn read_registry(backup: impl AsRef<Path>) -> Result<Registry> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| Error::Invalid("HOME is not set".into()))?;
    read_registry_with_home(backup.as_ref(), &home)
}

fn read_registry_with_home(backup: &Path, home: &Path) -> Result<Registry> {
    let backup = std::fs::canonicalize(backup)?;
    let temporary = std::fs::canonicalize(std::env::temp_dir())?;
    let private_tmp = std::fs::canonicalize(PathBuf::from("/private/tmp")).ok();
    refuse_protected(&backup, home)?;
    if !backup.is_file()
        || !(backup.starts_with(&temporary)
            || private_tmp
                .as_ref()
                .is_some_and(|root| backup.starts_with(root)))
    {
        return Err(Error::Invalid(
            "backup must be a file in the system temporary directory".into(),
        ));
    }
    let db = Connection::open_with_flags(&backup, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let bytes: Vec<u8> = db.query_row(
        "SELECT bytes FROM snapshots WHERE doc_id='registry1'",
        [],
        |row| row.get(0),
    )?;
    let registry: Registry = serde_json::from_slice(&bytes)?;
    let pending = match &registry.pending {
        Value::Null => false,
        Value::Array(values) => !values.is_empty(),
        Value::Object(values) => !values.is_empty(),
        Value::Bool(value) => *value,
        _ => true,
    };
    if registry.v != 1 || pending {
        return Err(Error::Invalid("unsupported or incomplete registry".into()));
    }
    Ok(registry)
}

fn refuse_protected(backup: &Path, home: &Path) -> Result<()> {
    for name in [".zeron", ".claude", ".codex"] {
        let root = home.join(name);
        let root = std::fs::canonicalize(&root).unwrap_or(root);
        if backup.starts_with(root) {
            return Err(Error::Invalid("protected path refused".into()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_backup_and_rejects_incomplete_registry() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("backup.sqlite");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE snapshots (doc_id TEXT, bytes BLOB)")
            .unwrap();
        db.execute(
            "INSERT INTO snapshots VALUES ('registry1', ?1)",
            [br#"{"v":1,"rows":[],"pending":[]}"#.as_slice()],
        )
        .unwrap();
        assert!(read_registry(&path).unwrap().rows.is_empty());
        db.execute(
            "UPDATE snapshots SET bytes=?1",
            [br#"{"v":1,"rows":[],"pending":[{}]}"#.as_slice()],
        )
        .unwrap();
        assert!(read_registry(&path).is_err());
    }

    #[test]
    fn online_backup_reads_source_without_modifying_it() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("docs.sqlite3");
        {
            let db = Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE snapshots (doc_id TEXT, bytes BLOB)")
                .unwrap();
            db.execute(
                "INSERT INTO snapshots VALUES ('registry1', ?1)",
                [br#"{"v":1,"rows":[]}"#.as_slice()],
            )
            .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let entries = || {
            std::fs::read_dir(directory.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        let names = entries();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        assert!(
            read_mast_registry(directory.path())
                .unwrap()
                .rows
                .is_empty()
        );
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(before, std::fs::read(path).unwrap());
        assert_eq!(names, entries());
    }

    #[test]
    fn online_backup_includes_uncheckpointed_wal_without_creating_files() {
        let directory = tempfile::tempdir().unwrap();
        let db = Connection::open(directory.path().join("docs.sqlite3")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE snapshots (doc_id TEXT, bytes BLOB)").unwrap();
        db.execute(
            "INSERT INTO snapshots VALUES ('registry1', ?1)",
            [br#"{"v":1,"rows":[]}"#.as_slice()],
        )
        .unwrap();
        let entries = || {
            std::fs::read_dir(directory.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        let names = entries();
        assert!(
            read_mast_registry(directory.path())
                .unwrap()
                .rows
                .is_empty()
        );
        assert_eq!(names, entries());
    }

    #[test]
    fn refuses_to_create_shared_memory_beside_the_source() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("docs.sqlite3"), b"placeholder").unwrap();
        std::fs::write(directory.path().join("docs.sqlite3-wal"), b"placeholder").unwrap();
        assert!(matches!(
            read_mast_registry(directory.path()),
            Err(Error::Invalid(_))
        ));
        assert!(!directory.path().join("docs.sqlite3-shm").exists());
    }

    #[test]
    fn refuses_paths_outside_temporary_directory_before_opening_sqlite() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        assert!(matches!(read_registry(path), Err(Error::Invalid(_))));
    }

    #[test]
    fn refuses_a_protected_directory_and_symlink_to_it() {
        let home = tempfile::tempdir().unwrap();
        let protected = home.path().join(".zeron");
        std::fs::create_dir(&protected).unwrap();
        let backup = protected.join("backup.sqlite");
        std::fs::write(&backup, b"not a database").unwrap();
        let path = std::fs::canonicalize(&backup).unwrap();
        assert!(matches!(
            read_registry_with_home(&path, home.path()),
            Err(Error::Invalid(_))
        ));
        #[cfg(unix)]
        {
            let link = home.path().join("link.sqlite");
            std::os::unix::fs::symlink(&backup, &link).unwrap();
            assert!(matches!(
                read_registry_with_home(&link, home.path()),
                Err(Error::Invalid(_))
            ));
        }
    }
}
