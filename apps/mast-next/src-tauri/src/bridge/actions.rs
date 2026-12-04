//! Local write policy. This module never exposes a generic RPC method.
use std::{collections::HashMap, fs::{self, OpenOptions}, io::{self, Write}, path::{Path,PathBuf}, time::{Duration,Instant}};
use serde_json::json;
use mast_proto::{ResolveUserActionRequestParams, UserActionRequestView, WorkOutlineMutation};
use mast_proto::work_outline_user_actions::UserActionKind;
use sha2::{Digest,Sha256};

/// The only permitted write intents. Neither variant accepts an RPC name or JSON payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteOperation { DeliverReply, ResolveRequest }

pub fn write_method(operation:WriteOperation, busy:bool) -> &'static str {
    match operation {
        WriteOperation::DeliverReply if busy => mast_rpc::methods::QUEUE_MESSAGE,
        WriteOperation::DeliverReply => mast_rpc::methods::CONTINUE_CHAT_FOR_WORK_ITEM,
        WriteOperation::ResolveRequest => mast_rpc::methods::WORK_OUTLINE_MUTATE,
    }
}

pub fn request_revision(request:&UserActionRequestView) -> Result<String,serde_json::Error> {
    let bytes=serde_json::to_vec(request)?;
    Ok(format!("{:x}",Sha256::digest(bytes)))
}

pub struct DecisionIntent {
    pub operation_id:String,
    pub message:String,
    pub mutation:WorkOutlineMutation,
    pub destructive:bool,
}

pub fn decision_operation_id(request_id:&str, revision:&str, option_id:&str, note:Option<&str>) -> Result<String,serde_json::Error> {
    let input=serde_json::to_string(&(request_id,revision,option_id,note.unwrap_or("")))?;
    Ok(mast_proto::derive_id(&input,"mast-next-decision"))
}

pub fn prepare_decision(request:&UserActionRequestView, option_id:&str, note:Option<&str>, revision:&str) -> Result<DecisionIntent,String> {
    let supplied_note=note.unwrap_or("");
    if supplied_note.chars().count()>mast_proto::work_outline_user_actions::user_action_limits::MAX_NOTE_CHARS {return Err("The note is too long.".into())}
    let (outcome,message_outcome,selected,note,destructive_option) = match (request.effective_kind(),option_id) {
        (UserActionKind::Approve,"approved") => ("approved","approved",None,supplied_note.to_owned(),false),
        (UserActionKind::Approve,"declined") => ("declined","declined",None,supplied_note.to_owned(),true),
        (UserActionKind::Review,"approved") => ("approved","approved",None,supplied_note.to_owned(),false),
        (UserActionKind::Review,"changesRequested") => ("changesRequested","changesRequested",None,supplied_note.to_owned(),true),
        (UserActionKind::Choose,id) => {
            let option=request.options.iter().find(|o|o.id==id).ok_or("The option is no longer available.")?;
            let label=option.label.to_lowercase();
            let destructive=["merge","restart","stop","delete","drop","close","revert"].iter().any(|term|label.contains(term));
            ("done","chosen",Some(id.to_owned()),option.label.clone(),destructive)
        },
        (_,"dismissed") => ("dismissed","dismissed",None,supplied_note.to_owned(),true),
        (UserActionKind::Ask | UserActionKind::Handoff,"answered") if !supplied_note.trim().is_empty() => ("answered","answered",None,supplied_note.to_owned(),false),
        _ => return Err("This action is not available for the request.".into()),
    };
    let operation_id=decision_operation_id(&request.id,revision,option_id,Some(supplied_note)).map_err(|e|e.to_string())?;
    let values=match selected {Some(id)=>json!({"action":outcome,"optionId":id}),None=>json!({"action":outcome})};
    let mutation=WorkOutlineMutation::ResolveUserActionRequest(ResolveUserActionRequestParams {
        outcome:Some(outcome.into()),values:Some(values),via:Some("card".into()),user_action_request_id:request.id.clone(),note:(!note.is_empty()).then_some(note.clone()),answer:None,operation_id:mast_proto::derive_id(&operation_id,"reply-resolve"),
    });
    let label=match message_outcome {"approved"=>"Approved","declined"=>"Declined","changesRequested"=>"Changes requested","dismissed"=>"Dismissed","chosen"=>"Chosen",_=>"Answered"};
    let decision=if note.is_empty(){format!("{label} in Mast by you (request {})",request.id)}else{format!("{label} in Mast by you (request {}): {note}",request.id)};
    let message=mast_proto::user_reply_message(&request.text,&decision);
    Ok(DecisionIntent {operation_id,message,mutation,destructive:destructive_option})
}

/// Mirror the registry's user-actor provenance and value limits before delivering a reply.
pub fn validate_resolve(mutation:&WorkOutlineMutation) -> Result<(),String> {
    let WorkOutlineMutation::ResolveUserActionRequest(params)=mutation else {return Err("Only request resolution is allowed.".into())};
    if params.via.as_deref()!=Some("card") || params.answer.is_some() {return Err("Invalid resolution provenance.".into())}
    let id=&params.user_action_request_id;
    if id.is_empty() || id.len()>256 || !id.bytes().all(|b|b.is_ascii_alphanumeric() || b"_.:@/-".contains(&b)) || params.operation_id.is_empty() || params.operation_id.len()>64 {return Err("Invalid resolution identifier.".into())}
    if !matches!(params.outcome.as_deref(),Some("approved"|"declined"|"changesRequested"|"done"|"answered"|"dismissed")) {return Err("Invalid resolution outcome.".into())}
    if params.note.as_deref().is_some_and(|n|n.chars().count()>mast_proto::work_outline_user_actions::user_action_limits::MAX_NOTE_CHARS) {return Err("The note is too long.".into())}
    if params.values.as_ref().is_some_and(|v|v.to_string().len()>4000) {return Err("Resolution values are too large.".into())}
    Ok(())
}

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
    #[test]
    fn decision_payloads_and_messages_match_gpui() {
        for (kind,action,note,outcome,label,destructive) in [
            ("approve","approved","","approved","Approved",false),
            ("approve","declined","","declined","Declined",true),
            ("review","approved","","approved","Approved",false),
            ("review","changesRequested","Fix tests","changesRequested","Changes requested",true),
            ("ask","answered","Answer","answered","Answered",false),
            ("notice","dismissed","","dismissed","Dismissed",true),
        ] {
            let request:UserActionRequestView=serde_json::from_value(json!({"id":"request-a","text":"Ship?","kind":kind})).unwrap();
            let intent=prepare_decision(&request,action,Some(note),"revision").unwrap();
            validate_resolve(&intent.mutation).unwrap();
            assert_eq!(intent.destructive,destructive);
            let suffix=if note.is_empty(){String::new()}else{format!(": {note}")};
            assert_eq!(intent.message,format!("Re: \"Ship?\": {label} in Mast by you (request request-a){suffix}"));
            let value=serde_json::to_value(&intent.mutation).unwrap();
            let mut expected=json!({"op":"resolveUserActionRequest","outcome":outcome,"values":{"action":outcome},"via":"card","userActionRequestId":"request-a","operationId":mast_proto::derive_id(&intent.operation_id,"reply-resolve")});
            if !note.is_empty(){expected["note"]=json!(note)}
            assert_eq!(value,expected);
            assert!(intent.operation_id.len()<=64);
            assert_eq!(intent.operation_id,prepare_decision(&request,action,Some(note),"revision").unwrap().operation_id);
        }
        let request:UserActionRequestView=serde_json::from_value(json!({"id":"request-a","text":"Pick?","kind":"choose","options":[{"id":"one","label":"Merge branch"}]})).unwrap();
        let intent=prepare_decision(&request,"one",None,"revision").unwrap();
        let value=serde_json::to_value(&intent.mutation).unwrap();
        assert_eq!(value["outcome"],"done");assert_eq!(value["values"],json!({"action":"done","optionId":"one"}));
        assert_eq!(intent.message,"Re: \"Pick?\": Chosen in Mast by you (request request-a): Merge branch");
        assert!(intent.destructive);
        assert!(prepare_decision(&request,"missing",None,"revision").is_err());
        let mut invalid=intent.mutation.clone();
        if let WorkOutlineMutation::ResolveUserActionRequest(params)=&mut invalid {params.via=Some("mast-next".into())}
        assert!(validate_resolve(&invalid).is_err());
    }
    #[test]
    fn destructive_confirmation_requires_same_intent_twice() {
        let dir=tempfile::tempdir().unwrap();let mut policy=WritePolicy::load(dir.path().to_owned());
        assert!(!policy.confirm("r","first",true));
        assert!(!policy.confirm("r","second",true));
        assert!(policy.confirm("r","second",true));
        assert!(!policy.confirm("r","second",true));
    }
    #[test]
    fn switch_changes_in_another_process_invalidate_confirmation() {
        let dir=tempfile::tempdir().unwrap();let mut first=WritePolicy::load(dir.path().into());let mut second=WritePolicy::load(dir.path().into());
        first.set_read_only(false).unwrap();assert!(second.require_writable().is_ok());
        assert!(!second.confirm("r","op",true));
        first.set_read_only(true).unwrap();assert!(second.require_writable().is_err());
        first.set_read_only(false).unwrap();assert!(second.require_writable().is_ok());
        assert!(!second.confirm("r","op",true));
    }
}
