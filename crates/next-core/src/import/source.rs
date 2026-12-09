use std::path::{Path, PathBuf};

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
    fn refuses_paths_outside_temporary_directory_before_opening_sqlite() {
        let path = Path::new("/dev/null");
        assert!(matches!(read_registry(path), Err(Error::Invalid(_))));
    }

    #[test]
    fn refuses_a_protected_directory_and_symlink_to_it() {
        let home = tempfile::tempdir().unwrap();
        let protected = home.path().join(".zeron");
        std::fs::create_dir(&protected).unwrap();
        let profile = protected.join("profiles/local");
        std::fs::create_dir_all(&profile).unwrap();
        assert!(matches!(
            read_registry_with_home(&profile, home.path()),
            Err(Error::Invalid(_))
        ));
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
