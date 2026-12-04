use std::{collections::HashMap, fs::{self, OpenOptions}, io::{self, Write}, path::{Path,PathBuf}, time::{Duration,Instant}};
use serde_json::json;

pub struct WritePolicy { directory: Option<PathBuf>, read_only: bool, observed:Option<String>, confirmations:HashMap<String,(String,Instant)> }

impl WritePolicy {
    /// Missing, unreadable, or invalid settings always leave writes disabled.
    pub fn load(directory: PathBuf) -> Self {
        let observed = fs::read_to_string(directory.join("write-policy.json")).ok();
        let read_only = match observed.as_ref() {
            Some(text) => serde_json::from_str::<serde_json::Value>(text).ok()
                .and_then(|value|value.get("readOnly").and_then(|v|v.as_bool())).unwrap_or(true),
            None => true,
        };
        Self {directory:Some(directory),read_only,observed,confirmations:HashMap::new()}
    }
    /// Tests and unconfigured hosts stay read-only and cannot enable writes.
    pub fn disabled() -> Self { Self {directory:None,read_only:true,observed:None,confirmations:HashMap::new()} }
    fn refresh(&mut self) {
        let observed=self.directory.as_ref().and_then(|directory|fs::read_to_string(directory.join("write-policy.json")).ok());
        if observed != self.observed {
            self.read_only=observed.as_ref().and_then(|text|serde_json::from_str::<serde_json::Value>(text).ok()).and_then(|v|v.get("readOnly").and_then(|v|v.as_bool())).unwrap_or(true);
            self.observed=observed;
            self.confirmations.clear();
        }
    }
    pub fn read_only(&mut self) -> bool {self.refresh();self.read_only}
    pub fn require_writable(&mut self) -> Result<(), &'static str> {
        self.refresh();
        if self.read_only {Err("Mast Next is read-only.")} else {Ok(())}
    }
    pub fn set_read_only(&mut self, value: bool) -> io::Result<()> {
        self.refresh();
        if value == self.read_only {return Ok(())}
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        self.audit(&json!({"event":"readOnlyChanged","readOnly":value,"via":"mast-next"}))?;
        let temporary = directory.join("write-policy.pending");
        let target = directory.join("write-policy.json");
        let mut file = OpenOptions::new().write(true).create(true).truncate(true).open(&temporary)?;
        let version=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(io::Error::other)?.as_nanos().to_string();
        let text=serde_json::to_string(&json!({"readOnly":value,"version":version}))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(temporary,target)?;
        self.read_only=value;
        self.observed=Some(text);
        self.confirmations.clear();
        Ok(())
    }
    pub fn confirm(&mut self, request_id:&str, operation_id:&str, destructive:bool) -> bool {
        if !destructive {self.confirmations.remove(request_id);return true}
        let accepted=self.confirmations.get(request_id).is_some_and(|(id,at)|id==operation_id && at.elapsed()<=Duration::from_secs(60));
        if accepted {self.confirmations.remove(request_id);} else {self.confirmations.insert(request_id.into(),(operation_id.into(),Instant::now()));}
        accepted
    }
    pub fn has_event(&self, event:&str, operation_id:&str) -> io::Result<bool> {
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let data=match fs::read_to_string(directory.join("actions.jsonl")) {Ok(data)=>data,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(false),Err(e)=>return Err(e)};
        for line in data.lines() {
            let value:serde_json::Value=serde_json::from_str(line).map_err(|_|io::Error::other("Invalid audit record"))?;
            if value["event"]==event && value["operationId"]==operation_id {return Ok(true)}
        }
        Ok(false)
    }
    pub fn pending_reply(&self, request_id:&str) -> io::Result<Option<String>> {
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let data=match fs::read_to_string(directory.join("actions.jsonl")) {Ok(data)=>data,Err(e) if e.kind()==io::ErrorKind::NotFound=>return Ok(None),Err(e)=>return Err(e)};
        let mut pending=None;
        for line in data.lines() {
            let value:serde_json::Value=serde_json::from_str(line).map_err(|_|io::Error::other("Invalid audit record"))?;
            if value["requestId"]!=request_id {continue}
            let Some(operation)=value["operationId"].as_str() else {continue};
            match value["event"].as_str() {
                Some("queueSending"|"replySent")=>pending=Some(operation.to_owned()),
                Some("decisionResolved") if pending.as_deref()==Some(operation)=>pending=None,
                _=>{},
            }
        }
        Ok(pending)
    }
    pub fn audit(&self, entry:&serde_json::Value) -> io::Result<()> {
        let directory = self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        fs::create_dir_all(directory)?;
        let path = directory.join("actions.jsonl");
        let mut file=OpenOptions::new().create(true).append(true).open(path)?;
        let mut record=entry.clone();
        let object=record.as_object_mut().ok_or_else(||io::Error::other("Invalid audit entry"))?;
        let at=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(io::Error::other)?.as_millis();
        object.insert("at".into(),json!(at));
        object.insert("source".into(),json!("mast-next"));
        serde_json::to_writer(&mut file,&record)?;
        writeln!(file)?;
        file.sync_all()
    }
    pub fn directory(&self) -> Option<&Path> {self.directory.as_deref()}
    pub fn lock_directory(directory:&Path) -> io::Result<fs::File> {
        fs::create_dir_all(directory)?;
        let file=OpenOptions::new().read(true).write(true).create(true).truncate(false).open(directory.join("write-policy.lock"))?;
        file.lock()?;
        Ok(file)
    }
}

