//! Local write policy. This module never exposes a generic RPC method.
use std::{fs::{self, OpenOptions}, io::{self, Write}, path::{Path,PathBuf}};
use serde_json::json;

pub struct WritePolicy { directory: Option<PathBuf>, read_only: bool }

impl WritePolicy {
    /// Missing, unreadable, or invalid settings always leave writes disabled.
    pub fn load(directory: PathBuf) -> Self {
        let read_only = match fs::read_to_string(directory.join("write-policy.json")) {
            Ok(text) => serde_json::from_str::<serde_json::Value>(&text).ok()
                .and_then(|value|value.get("readOnly").and_then(|v|v.as_bool())).unwrap_or(true),
            Err(_) => true,
        };
        Self {directory:Some(directory),read_only}
    }
    /// Tests and unconfigured hosts stay read-only and cannot enable writes.
    pub fn disabled() -> Self { Self {directory:None,read_only:true} }
    pub fn read_only(&self) -> bool {self.read_only}
    pub fn require_writable(&self) -> Result<(), &'static str> {
        if self.read_only {Err("Mast Next is read-only.")} else {Ok(())}
    }
    pub fn set_read_only(&mut self, value: bool) -> io::Result<()> {
        if value == self.read_only {return Ok(())}
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        self.audit(&json!({"event":"readOnlyChanged","readOnly":value,"via":"mast-next"}))?;
        let temporary = directory.join("write-policy.pending");
        let target = directory.join("write-policy.json");
        let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(&temporary)?;
        serde_json::to_writer(&mut file,&json!({"readOnly":value}))?;
        file.sync_all()?;
        fs::rename(temporary,target)?;
        self.read_only=value;
        Ok(())
    }
    pub fn audit(&self, entry:&serde_json::Value) -> io::Result<()> {
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        let path = directory.join("actions.jsonl");
        let mut file=OpenOptions::new().create(true).append(true).open(path)?;
        serde_json::to_writer(&mut file,entry)?;
        writeln!(file)?;
        file.sync_all()
    }
    pub fn directory(&self) -> Option<&Path> {self.directory.as_deref()}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defaults_to_read_only_and_persists_changes() {
        let dir=tempfile::tempdir().unwrap();
        let mut policy=WritePolicy::load(dir.path().to_owned());
        assert!(policy.require_writable().is_err());
        policy.set_read_only(false).unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).require_writable().is_ok());
        policy.set_read_only(true).unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).read_only());
        assert_eq!(fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().lines().count(),2);
    }
    #[test]
    fn invalid_settings_fail_closed() {
        let dir=tempfile::tempdir().unwrap();
        fs::write(dir.path().join("write-policy.json"),"invalid").unwrap();
        assert!(WritePolicy::load(dir.path().to_owned()).read_only());
    }
}
