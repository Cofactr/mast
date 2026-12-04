//! Workspace search scoped to the selected chat's project and ticket.
use super::NextBridge;
use ts_rs::TS;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(rename_all="camelCase")]
pub struct SearchRequest { pub chat_id:String, #[serde(flatten)] pub kind:SearchKind }
#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[serde(tag="kind", rename_all="camelCase", rename_all_fields="camelCase")]
pub enum SearchKind {
    Files {query:String},
    Content {query:String, #[serde(default)] #[ts(as = "Option<_>", optional)] case_sensitive:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] whole_word:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] regex:bool, #[serde(default)] #[ts(as = "Option<_>", optional)] include:Vec<String>, #[serde(default)] #[ts(as = "Option<_>", optional)] exclude:Vec<String>, #[ts(optional = nullable)] changed_files:Option<Vec<String>>},
    Symbols {query:String},
    History {query:String, #[serde(default)] #[ts(as = "Option<_>", optional)] cursor:usize},
}

impl NextBridge {
    pub async fn workspace_search(&self, request:SearchRequest)->Result<mpsc::Receiver<Value>,String> {
        let global=self.global()?;
        let chat=global.chats.iter().find(|chat|chat.id==request.chat_id).ok_or("Chat is unavailable")?;
        let project_id=chat.project_id.as_deref().ok_or("Chat has no project")?;
        let snapshot=self.project(project_id)?;
        let run_id=snapshot.node_executions.iter().find(|execution|execution.chat.as_ref().is_some_and(|reference|reference.chat_id==chat.id)).map(|execution|execution.run_id.as_str());
        let mut run=run_id.and_then(|id|snapshot.runs.iter().find(|run|run.id==id));
        let mut checkout=None;
        let mut visited=std::collections::HashSet::new();
        while let Some(current)=run {
            if !visited.insert(current.id.as_str()) {break}
            if let Some(value)=&current.checkout {checkout=Some(value.path.clone());break}
            run=current.parent_run_id.as_ref().and_then(|id|snapshot.runs.iter().find(|run|&run.id==id));
        }
        let checkout=checkout.or_else(||chat.ticket_id.as_ref().and_then(|ticket| snapshot.runs.iter().rev().find(|run|run.ticket_id.as_ref()==Some(ticket) && run.checkout.is_some())).and_then(|run|run.checkout.as_ref()).map(|checkout|checkout.path.clone())).or(snapshot.project.execution_root).ok_or("No workspace available")?;
        let kind=serde_json::from_value(serde_json::to_value(request.kind).map_err(|error|error.to_string())?).map_err(|error|error.to_string())?;
        let mut source=self.runtime.workspace_search(&request.chat_id,&checkout,kind).await?;
        let (sender,receiver)=mpsc::channel(16);
        tokio::spawn(async move {loop {tokio::select! { _=sender.closed()=>break, frame=source.recv()=>match frame {Some(frame)=>if sender.send(json!({"frame":frame})).await.is_err(){break},None=>break} }}});
        Ok(receiver)
    }
}
