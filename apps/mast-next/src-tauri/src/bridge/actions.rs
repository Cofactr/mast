//! Local write policy. This module never exposes a generic RPC method.
use std::{fs::{self, OpenOptions}, io::{self, Write}, path::{Path,PathBuf}};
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

pub fn prepare_decision(request:&UserActionRequestView, option_id:&str, note:Option<&str>) -> Result<DecisionIntent,String> {
    let supplied_note=note.unwrap_or("").trim();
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
        (UserActionKind::Ask | UserActionKind::Handoff,"answered") if !supplied_note.is_empty() => ("answered","answered",None,supplied_note.to_owned(),false),
        _ => return Err("This action is not available for the request.".into()),
    };
    let fingerprint=request_revision(request).map_err(|e|e.to_string())?;
    let input=serde_json::to_string(&(request.id.as_str(),fingerprint,option_id,&note)).map_err(|e|e.to_string())?;
    let operation_id=mast_proto::derive_id(&input,"mast-next-decision");
    let values=match selected {Some(id)=>json!({"action":outcome,"optionId":id}),None=>json!({"action":outcome})};
    let mutation=WorkOutlineMutation::ResolveUserActionRequest(ResolveUserActionRequestParams {
        outcome:Some(outcome.into()),values:Some(values),via:Some("mast-next".into()),user_action_request_id:request.id.clone(),note:(!note.is_empty()).then_some(note.clone()),answer:None,operation_id:mast_proto::derive_id(&operation_id,"reply-resolve"),
    });
    let label=match message_outcome {"approved"=>"Approved","declined"=>"Declined","changesRequested"=>"Changes requested","dismissed"=>"Dismissed","chosen"=>"Chosen",_=>"Answered"};
    let decision=if note.is_empty(){format!("{label} in Mast by you (request {})",request.id)}else{format!("{label} in Mast by you (request {}): {note}",request.id)};
    let message=mast_proto::user_reply_message(&request.text,&decision);
    Ok(DecisionIntent {operation_id,message,mutation,destructive:destructive_option})
}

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
            let intent=prepare_decision(&request,action,Some(note)).unwrap();
            assert_eq!(intent.destructive,destructive);
            let suffix=if note.is_empty(){String::new()}else{format!(": {note}")};
            assert_eq!(intent.message,format!("Re: \"Ship?\": {label} in Mast by you (request request-a){suffix}"));
            let value=serde_json::to_value(&intent.mutation).unwrap();
            let mut expected=json!({"op":"resolveUserActionRequest","outcome":outcome,"values":{"action":outcome},"via":"mast-next","userActionRequestId":"request-a","operationId":mast_proto::derive_id(&intent.operation_id,"reply-resolve")});
            if !note.is_empty(){expected["note"]=json!(note)}
            assert_eq!(value,expected);
            assert!(intent.operation_id.len()<=64);
            assert_eq!(intent.operation_id,prepare_decision(&request,action,Some(note)).unwrap().operation_id);
        }
        let request:UserActionRequestView=serde_json::from_value(json!({"id":"request-a","text":"Pick?","kind":"choose","options":[{"id":"one","label":"Merge branch"}]})).unwrap();
        let intent=prepare_decision(&request,"one",None).unwrap();
        let value=serde_json::to_value(&intent.mutation).unwrap();
        assert_eq!(value["outcome"],"done");assert_eq!(value["values"],json!({"action":"done","optionId":"one"}));
        assert_eq!(intent.message,"Re: \"Pick?\": Chosen in Mast by you (request request-a): Merge branch");
        assert!(intent.destructive);
        assert!(prepare_decision(&request,"missing",None).is_err());
    }
}
