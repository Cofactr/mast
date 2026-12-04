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
    fn recovery_ledger(&self)->io::Result<HashMap<String,(String,bool)>> {
        let path=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?.join("recovery-operations.json");
        match fs::read(path) {Ok(bytes)=>serde_json::from_slice(&bytes).map_err(io::Error::other),Err(e) if e.kind()==io::ErrorKind::NotFound=>Ok(HashMap::new()),Err(e)=>Err(e)}
    }
    fn save_recovery_ledger(&self,ledger:&HashMap<String,(String,bool)>)->io::Result<()> {
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let pending=directory.join("recovery-operations.pending");
        let mut file=OpenOptions::new().write(true).create(true).truncate(true).open(&pending)?;
        serde_json::to_writer(&mut file,ledger)?;file.sync_all()?;fs::rename(pending,directory.join("recovery-operations.json"))
    }
    /// Called under the cross-process policy lock; a pending entry fails closed after a crash.
    pub fn recovery_status(&self,id:&str,intent:&str)->io::Result<Option<bool>> {
        match self.recovery_ledger()?.get(id) {Some((stored,done)) if stored==intent=>Ok(Some(*done)),Some(_)=>Err(io::Error::other("Operation ID was already used for a different action")),None=>Ok(None)}
    }
    pub fn record_recovery(&self,id:&str,intent:&str,done:bool)->io::Result<()> {
        let mut ledger=self.recovery_ledger()?;ledger.insert(id.to_owned(),(intent.to_owned(),done));self.save_recovery_ledger(&ledger)
    }
    fn extension_ledger(&self)->io::Result<HashMap<String,(String,bool,serde_json::Value)>> {
        let path=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?.join("extension-operations.json");
        match fs::read(path) {Ok(bytes)=>serde_json::from_slice(&bytes).map_err(io::Error::other),Err(e) if e.kind()==io::ErrorKind::NotFound=>Ok(HashMap::new()),Err(e)=>Err(e)}
    }
    pub fn extension_status(&self,id:&str,kind:&str)->io::Result<Option<Option<serde_json::Value>>> {
        match self.extension_ledger()?.get(id) {Some((stored,done,value)) if stored==kind=>Ok(Some(if *done {Some(value.clone())} else {None})),Some(_)=>Err(io::Error::other("Operation ID was already used for another command")),None=>Ok(None)}
    }
    pub fn record_extension(&self,id:&str,kind:&str,value:Option<serde_json::Value>)->io::Result<()> {
        let mut ledger=self.extension_ledger()?;let done=value.is_some();ledger.insert(id.to_owned(),(kind.to_owned(),done,value.unwrap_or(serde_json::Value::Null)));
        let directory=self.directory.as_ref().ok_or_else(||io::Error::other("Write policy storage is unavailable"))?;
        let pending=directory.join("extension-operations.pending");let mut file=OpenOptions::new().write(true).create(true).truncate(true).open(&pending)?;
        serde_json::to_writer(&mut file,&ledger)?;file.sync_all()?;fs::rename(pending,directory.join("extension-operations.json"))
    }
    pub fn lock_directory(directory:&Path) -> io::Result<fs::File> {
        fs::create_dir_all(directory)?;
        let file=OpenOptions::new().read(true).write(true).create(true).truncate(false).open(directory.join("write-policy.lock"))?;
        file.lock()?;
        Ok(file)
    }
}

