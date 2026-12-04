//! Artifact writes use the loaded revision. Batch writes retry once only after an
//! ambiguous transport error and a fresh snapshot proves the revision unchanged
//! and the requested changes absent. Unversioned writes never retry: a fresh
//! snapshot confirms the result or the bridge reports an unknown outcome.
//! Notifications run only after confirmation and use a deterministic message ID.
use futures::StreamExt;
use mast_rpc::{methods, RpcError};
use serde_json::{json, Value};

use super::{subscribe, Bridge};

/// Parse content using the same readers used by the engine and GPUI.
pub fn parse_artifact_content(value: Value) -> Result<Value, String> {
    let content: mast_proto::ArtifactContentReply = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
    let questions = mast_proto::extract_questions(content.kind, &content.content);
    let mut parsed = json!({"content":value,"questions":questions,"sheet":null,"plan":null,"options":null});
    match content.kind {
        mast_proto::ArtifactKind::DecisionSheet => {
            let sheet = mast_proto::decision_sheet::DecisionSheet::parse(&content.content)?;
            let rows: Vec<_> = sheet.decision_rows().iter().map(|row| json!({
                "id":row.id,"title":row.title,"status":{"state":row.status.state,"date":row.status.date},
                "recommendation":row.recommendation,"question":row.question,"optional":row.optional,
                "options":row.options.iter().map(|option|json!({"id":option.id,"label":option.label,"detail":option.detail})).collect::<Vec<_>>(),
                "recommendedOption":row.recommended_option
            })).collect();
            parsed["sheet"] = json!({"title":sheet.title,"rows":rows});
        },
        mast_proto::ArtifactKind::Plan => {
            let plan = mast_proto::plan::Plan::parse(&content.content)?;
            parsed["plan"] = serde_json::to_value(plan).map_err(|e|e.to_string())?;
        },
        mast_proto::ArtifactKind::Options => {
            let options=mast_proto::artifacts::OptionsManifest::parse(&content.content).map_err(|e|e.to_string())?;
            parsed["options"]=serde_json::to_value(options).map_err(|e|e.to_string())?;
        },
        _ => {},
    }
    Ok(parsed)
}

impl Bridge {
    pub async fn parsed_artifact_content(&self, artifact_id:&str) -> Result<Value, String> {
        parse_artifact_content(self.artifact_content(artifact_id).await.map_err(|e|e.to_string())?)
    }

    pub async fn artifact_drift(&self, artifact_id:&str, target_device_id:Option<&str>) -> Result<Value, RpcError> {
        if artifact_id.trim().is_empty() {return Err(RpcError::Failed("artifactId is required".into()))}
        let client=self.client.read().await.clone();
        let params=mast_proto::ArtifactDriftParams {artifact_id:artifact_id.into(),target_device_id:target_device_id.map(str::to_owned)};
        client.call(methods::ARTIFACT_DRIFT,serde_json::to_value(params).map_err(|e|RpcError::Failed(e.to_string()))?).await
    }

    pub async fn watch_artifacts(&self, space_id:String) -> Result<futures::stream::BoxStream<'static, Value>, RpcError> {
        if space_id.trim().is_empty() {return Err(RpcError::Failed("spaceId is required".into()))}
        let client=self.client.read().await.clone();
        let stream=subscribe(&client,methods::WATCH_ARTIFACTS,json!({"spaceId":space_id})).await?;
        Ok(futures::stream::unfold(stream, |mut stream| async move {stream.recv().await.map(|value|(value,stream))}).boxed())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply, RpcService};
    use std::sync::Arc;

    struct FakeEngine;
    #[async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            match method {
                methods::WATCH_ARTIFACTS => {assert_eq!(params["spaceId"],"space"); Ok(RpcReply::Stream(futures::stream::iter(vec![json!({"spaceId":"space","revision":1,"artifacts":[]})]).boxed()))},
                methods::ARTIFACT_DRIFT => {assert_eq!(params["artifactId"],"artifact");Ok(RpcReply::Value(json!({"artifactId":"artifact","commitsSince":2,"since":1})))},
                methods::ARTIFACT_CONTENT => Ok(RpcReply::Value(json!({"artifactId":"artifact","kind":"markdown","content":"> [!question] Q-1 · Choose a path\n> blocking: true"}))),
                methods::WATCH_SPACES | methods::WATCH_CHATS | methods::WATCH_SESSIONS | methods::WATCH_DEVICES => Ok(RpcReply::Stream(futures::stream::pending().boxed())),
                _=>Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }
    #[tokio::test]
    async fn reads_artifacts_drift_and_questions_from_fake_engine() {
        let bridge=Bridge::start(Arc::new(mast_rpc::memory_client(Arc::new(FakeEngine)))).await.unwrap();
        let mut stream=bridge.watch_artifacts("space".into()).await.unwrap();
        assert_eq!(stream.next().await.unwrap()["spaceId"],"space");
        assert_eq!(bridge.artifact_drift("artifact",None).await.unwrap()["commitsSince"],2);
        let parsed=bridge.parsed_artifact_content("artifact").await.unwrap();
        assert_eq!(parsed["questions"][0]["id"],"Q-1");
    }
    #[test]
    fn parses_options_manifest() {
        let manifest=json!({"title":"Example","options":[{"id":"a","label":"First","path":"first.html"}]});
        let parsed=parse_artifact_content(json!({"artifactId":"artifact","kind":"options","content":manifest.to_string()})).unwrap();
        assert_eq!(parsed["options"]["options"][0]["id"],"a");
    }
    #[test]
    fn parses_decision_sheet_rows() {
        let sheet=include_str!("../../../../../docs/artifact-kit/decision-sheet-example.json");
        let parsed=parse_artifact_content(json!({"artifactId":"artifact","kind":"decisionSheet","content":sheet})).unwrap();
        assert!(!parsed["sheet"]["rows"].as_array().unwrap().is_empty());
    }
    #[test]
    fn parses_structured_plan_and_rejects_invalid_sheet() {
        let plan=json!({"kind":"plan","title":"Example","summary":"Summary"});
        let parsed=parse_artifact_content(json!({"artifactId":"artifact","kind":"plan","content":plan.to_string()})).unwrap();
        assert_eq!(parsed["plan"]["title"],"Example");
        assert!(parse_artifact_content(json!({"artifactId":"artifact","kind":"decisionSheet","content":"{}"})).is_err());
    }
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all="camelCase", rename_all_fields="camelCase", tag="kind")]
pub enum ArtifactMutation {
    SubmitSheet { decisions:Vec<mast_proto::decision_sheet::SheetDecisionDraft> },
    AnswerQuestions { answers:Vec<mast_proto::artifacts::PlanQuestionDraft> },
    AnswerQuestion { question_id:String, question_text:String, answer:String },
    PickOption { option_id:Option<String>, label:String, note:Option<String> },
    AddComment { anchor:mast_proto::artifacts::CommentAnchor, quote:String, text:String },
    ResolveComment { comment_id:String, resolved:bool },
}
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all="camelCase")]
pub struct ArtifactAction {
    pub space_id:String, pub artifact_id:String, pub revision:u32, pub operation_id:String,
    pub drift:Option<mast_proto::ArtifactDriftReply>,
    pub mutation:ArtifactMutation,
}
fn failure(code:&str, message:impl ToString)->Value {json!({"code":code,"message":message.to_string()})}
fn stale()->Value {failure("stale","The artifact changed. Refresh and review it again.")}
fn unknown()->Value {failure("unknown","Mast couldn't confirm this saved. Check and try again.")}
fn wire_action(action:&ArtifactAction)->(&'static str,Value,bool) {
    let id=&action.artifact_id;
    match &action.mutation {
        ArtifactMutation::SubmitSheet {decisions} => (methods::ARTIFACT_SUBMIT_SHEET_DECISIONS,json!({"artifactId":id,"revision":action.revision,"decisions":decisions}),true),
        ArtifactMutation::AnswerQuestions {answers} => (methods::ARTIFACT_ANSWER_QUESTIONS,json!({"artifactId":id,"revision":action.revision,"answers":answers}),true),
        ArtifactMutation::AnswerQuestion {question_id,answer,..} => (methods::ARTIFACT_ANSWER_QUESTION,json!({"artifactId":id,"questionId":question_id,"answer":answer}),false),
        ArtifactMutation::PickOption {option_id,label,note} => (methods::ARTIFACT_PICK_OPTION,serde_json::to_value(mast_proto::ArtifactPickOptionParams {artifact_id:id.clone(),option_id:option_id.clone(),label:label.clone(),note:note.clone()}).unwrap(),false),
        ArtifactMutation::AddComment {anchor,quote,text} => (methods::ARTIFACT_ADD_COMMENT,json!({"artifactId":id,"anchor":anchor,"quote":quote,"text":text}),false),
        ArtifactMutation::ResolveComment {comment_id,resolved} => (methods::ARTIFACT_RESOLVE_COMMENT,json!({"artifactId":id,"commentId":comment_id,"resolved":resolved}),false),
    }
}
fn matches_action(action:&ArtifactAction,before:&mast_proto::ArtifactView,after:&mast_proto::ArtifactView)->bool {
    match &action.mutation {
        ArtifactMutation::SubmitSheet {decisions} => decisions.iter().all(|draft|after.decisions.iter().any(|d|d.row_id==draft.row_id && d.outcome==draft.outcome && d.option_id==draft.option_id && d.label==draft.label && d.override_recommendation==draft.override_recommendation && d.note==draft.note && d.revision==action.revision)),
        ArtifactMutation::AnswerQuestions {answers} => answers.iter().all(|draft|after.answers.iter().any(|a|a.id.eq_ignore_ascii_case(&draft.question_id) && a.answer==draft.answer && a.revision==action.revision)),
        ArtifactMutation::AnswerQuestion {question_id,answer,..} => after.answers.iter().any(|a|a.id.eq_ignore_ascii_case(question_id) && a.answer==*answer && a.revision==action.revision),
        ArtifactMutation::PickOption {option_id,label,note} => match (option_id,after.picked.as_ref()) {(None,None)=>true,(Some(id),Some(p))=>p.option_id==*id && p.label==*label && p.note==*note && p.revision==action.revision,_=>false},
        ArtifactMutation::AddComment {anchor,quote,text} => after.comments.iter().any(|c|!before.comments.iter().any(|b|b.id==c.id) && c.anchor==*anchor && c.quote==*quote && c.text==*text && c.revision==action.revision),
        ArtifactMutation::ResolveComment {comment_id,resolved} => after.comments.iter().any(|c|c.id==*comment_id && c.is_open()!=*resolved),
    }
}
fn rpc_failure(error:RpcError)->Value {
    if let RpcError::Failed(message)=&error {
        if mast_proto::ArtifactError::from_wire_message(message).is_some_and(|error|error.message=="plan revision changed; review the current plan" || error.message=="sheet revision changed; review the current sheet") {return stale()}
    }
    failure("failed",error)
}
fn partially_applied(action:&ArtifactAction,before:&mast_proto::ArtifactView,after:&mast_proto::ArtifactView)->bool {
    match &action.mutation {
        ArtifactMutation::SubmitSheet {decisions}=>decisions.iter().any(|decision|{let mut one=action.clone();one.mutation=ArtifactMutation::SubmitSheet {decisions:vec![decision.clone()]};matches_action(&one,before,after)}),
        ArtifactMutation::AnswerQuestions {answers}=>answers.iter().any(|answer|{let mut one=action.clone();one.mutation=ArtifactMutation::AnswerQuestions {answers:vec![answer.clone()]};matches_action(&one,before,after)}),
        _=>false,
    }
}
async fn write_call(client:&mast_rpc::RpcClient,method:&str,params:Value)->Result<Value,RpcError> {
    let result=client.call(method,params).await;
    #[cfg(test)]
    if matches!(&result,Err(RpcError::Failed(message)) if message=="test transport failure") {return Err(RpcError::Transport("simulated".into()))}
    result
}
async fn artifact_view(client:&mast_rpc::RpcClient,space_id:&str,artifact_id:&str)->Result<mast_proto::ArtifactView,Value> {
    let mut stream=subscribe(client,methods::WATCH_ARTIFACTS,json!({"spaceId":space_id})).await.map_err(|e|failure("failed",e))?;
    let frame=tokio::time::timeout(std::time::Duration::from_secs(5),stream.recv()).await.map_err(|_|failure("failed","Timed out reading artifact."))?.ok_or_else(||failure("failed","Artifact stream ended."))?;
    let snapshot:mast_proto::ArtifactsSnapshot=serde_json::from_value(frame).map_err(|e|failure("failed",e))?;
    snapshot.artifacts.into_iter().find(|a|a.id==artifact_id && a.archived_at.is_none()).ok_or_else(||failure("failed","Artifact is unavailable."))
}

impl Bridge {
    pub async fn artifact_action(&self, action:ArtifactAction)->Result<Value,Value> {
        if action.space_id.is_empty() || action.artifact_id.is_empty() || action.operation_id.is_empty() || action.operation_id.len()>64 {return Err(failure("failed","Invalid artifact action."))}
        let mut policy=self.policy.lock().await;
        let directory=match policy.directory() {Some(directory)=>directory.to_owned(),None=>return Err(failure("readOnly","Mast Next is read-only."))};
        let lock=tokio::task::spawn_blocking(move || super::actions::WritePolicy::lock_directory(&directory)).await.map_err(|e|failure("failed",e))?.map_err(|e|failure("failed",e))?;
        policy.audit(&json!({"event":"artifactActionAttempt","operationId":action.operation_id,"artifactId":action.artifact_id,"revision":action.revision})).map_err(|e|failure("failed",e))?;
        policy.require_writable().map_err(|e|failure("readOnly",e))?;
        let mut client=self.client.read().await.clone();
        let before=artifact_view(&client,&action.space_id,&action.artifact_id).await?;
        if before.current_revision!=action.revision {return Err(stale())}
        if matches!(&action.mutation,ArtifactMutation::SubmitSheet {..}|ArtifactMutation::AnswerQuestions {..}) {
            let state=self.state.read().await;
            if !before.current_owner_chat_id().is_some_and(|id|state.chats.iter().any(|chat|chat.id==id && !chat.archived)) {return Err(failure("failed","The current owner chat is unavailable."))}
        }
        if matches!(&action.mutation,ArtifactMutation::AnswerQuestion {..}|ArtifactMutation::PickOption {..}) {
            let drift=self.artifact_drift(&action.artifact_id,None).await.map_err(|e|failure("failed",e))?;
            let observed:mast_proto::ArtifactDriftReply=serde_json::from_value(drift).map_err(|e|failure("failed",e))?;
            if action.drift.as_ref()!=Some(&observed) {return Err(stale())}
        }
        match &action.mutation {
            ArtifactMutation::SubmitSheet {decisions} if decisions.is_empty()=>return Err(failure("failed","No decisions were supplied.")),
            ArtifactMutation::AnswerQuestions {answers} if answers.is_empty()=>return Err(failure("failed","No answers were supplied.")),
            _=>{},
        }
        let (method,mut params,batch)=wire_action(&action);
        if let ArtifactMutation::AnswerQuestions {..}=&action.mutation {if let Some(answers)=params["answers"].as_array_mut() {answers.sort_by(|a,b|a["questionId"].as_str().cmp(&b["questionId"].as_str()));}}
        let first=write_call(&client,method,params.clone()).await;
        let reply=match first {
            Ok(value)=>Some(value),
            Err(error @ (RpcError::Transport(_)|RpcError::Closed))=> {
                if matches!(error,RpcError::Closed) {
                    let connected=super::connect_url(&self.engine_url).await.map_err(|_|unknown())?;
                    *self.client.write().await=connected.clone(); client=connected;
                }
                let after=artifact_view(&client,&action.space_id,&action.artifact_id).await.map_err(|_|unknown())?;
                if matches_action(&action,&before,&after) {None}
                else if batch && after.current_revision==action.revision && !partially_applied(&action,&before,&after) {
                    policy.audit(&json!({"event":"artifactActionRetry","operationId":action.operation_id,"artifactId":action.artifact_id,"method":method})).map_err(|e|failure("failed",e))?;
                    match write_call(&client,method,params).await {
                        Ok(value)=>Some(value),
                        Err(error @ (RpcError::Transport(_)|RpcError::Closed))=>{
                            if matches!(error,RpcError::Closed) {
                                let connected=super::connect_url(&self.engine_url).await.map_err(|_|unknown())?;
                                *self.client.write().await=connected.clone(); client=connected;
                            }
                            let current=artifact_view(&client,&action.space_id,&action.artifact_id).await.map_err(|_|unknown())?;
                            if matches_action(&action,&before,&current) {None} else if current.current_revision!=action.revision {return Err(stale())} else {return Err(unknown())}
                        },
                        Err(e)=>return Err(rpc_failure(e)),
                    }
                } else if batch {return Err(stale())} else {return Err(unknown())}
            },
            Err(e)=>return Err(rpc_failure(e)),
        };
        let _=policy.audit(&json!({"event":"artifactActionConfirmed","operationId":action.operation_id,"artifactId":action.artifact_id,"method":method}));
        drop(lock);drop(policy);
        if matches!(action.mutation,ArtifactMutation::ResolveComment {..}) {return Ok(json!({"status":"done","notified":true}))}
        let after=match artifact_view(&client,&action.space_id,&action.artifact_id).await {Ok(v)=>v,Err(_)=>return Ok(json!({"status":"done","notified":false}))};
        if !matches_action(&action,&before,&after) {return Ok(json!({"status":"done","notified":false}))}
        let chat=if matches!(&action.mutation,ArtifactMutation::SubmitSheet {..}|ArtifactMutation::AnswerQuestions {..}) {after.current_owner_chat_id()} else {after.current().and_then(|r|r.by.chat_id.as_deref()).or(after.chat_id.as_deref())}.filter(|id|!id.is_empty());
        let message=notification(&action,&before,&after,reply.as_ref());
        let notified=if let (Some(chat),Some(message))=(chat,message) {
            let id=mast_proto::derive_id(&format!("{}:{}:{}:{}",action.artifact_id,method,action.revision,serde_json::to_string(&action.mutation).unwrap_or_default()),"artifact-notification");
            self.send_message(chat,&message,&id,vec![]).await.is_ok()
        } else {false};
        Ok(json!({"status":"done","notified":notified}))
    }
}
fn notification(action:&ArtifactAction,before:&mast_proto::ArtifactView,after:&mast_proto::ArtifactView,_reply:Option<&Value>)->Option<String> {
    match &action.mutation {
        ArtifactMutation::SubmitSheet {decisions}=>{
            let rows:Vec<_>=decisions.iter().filter_map(|draft|after.decisions.iter().find(|d|d.row_id==draft.row_id && d.revision==action.revision).cloned()).collect();
            (rows.len()==decisions.len()).then(||mast_proto::decision_sheet::decision_batch_message(&after.title,&rows))
        },
        ArtifactMutation::AnswerQuestions {answers}=>Some(format!("Answers for {}: {}",after.title,answers.iter().map(|a|format!("{}: {}",a.question_id,a.answer)).collect::<Vec<_>>().join("; "))),
        ArtifactMutation::AnswerQuestion {question_id,question_text,answer}=>Some(mast_proto::user_reply_message(&format!("{question_id}: {question_text}"),answer)),
        ArtifactMutation::PickOption {..}=>Some(mast_proto::artifacts::pick_message(&after.title,before.picked.as_ref(),after.picked.as_ref())),
        ArtifactMutation::AddComment {..}=>after.comments.iter().find(|c|!before.comments.iter().any(|old|old.id==c.id)).map(|c|mast_proto::artifacts::comment_message(&after.title,c.revision,c)),
        ArtifactMutation::ResolveComment {..}=>None,
    }
}

#[cfg(test)]
mod write_tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply,RpcService};
    use std::sync::{Arc,Mutex,atomic::{AtomicUsize,Ordering}};

    struct Engine { view:Mutex<Value>, writes:AtomicUsize, messages:Mutex<Vec<Value>>, mode:&'static str }
    impl Engine {
        fn new(mode:&'static str)->Self {Self {view:Mutex::new(json!({"id":"artifact","spaceId":"space","title":"Example","chatId":"chat","currentRevision":1})),writes:AtomicUsize::new(0),messages:Mutex::new(vec![]),mode}}
        fn land(&self,method:&str,params:&Value) {
            let mut view=self.view.lock().unwrap();
            match method {
                methods::ARTIFACT_ANSWER_QUESTIONS => view["answers"]=json!(params["answers"].as_array().unwrap().iter().map(|a|json!({"id":a["questionId"],"answer":a["answer"],"at":1,"revision":1})).collect::<Vec<_>>()),
                methods::ARTIFACT_ANSWER_QUESTION => view["answers"]=json!([{"id":params["questionId"],"answer":params["answer"],"at":1,"revision":1}]),
                methods::ARTIFACT_SUBMIT_SHEET_DECISIONS => view["decisions"]=json!(params["decisions"].as_array().unwrap().iter().map(|d|{let mut d=d.clone();d["at"]=json!(1);d["revision"]=json!(1);d}).collect::<Vec<_>>()),
                methods::ARTIFACT_PICK_OPTION => view["picked"]=json!({"optionId":params["optionId"],"label":params["label"],"revision":1}),
                methods::ARTIFACT_ADD_COMMENT => view["comments"]=json!([{"id":"C-1","anchor":params["anchor"],"quote":params["quote"],"text":params["text"],"revision":1}]),
                methods::ARTIFACT_RESOLVE_COMMENT => view["comments"]=json!([{"id":"C-1","anchor":{},"text":"Comment","status":"resolved"}]),
                _=>panic!("unexpected write"),
            }
        }
    }
    #[async_trait]
    impl RpcService for Engine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            match method {
                methods::WATCH_ARTIFACTS if self.mode=="watchfail" && self.writes.load(Ordering::SeqCst)>0 => Err(RpcError::Failed("watch unavailable".into())),
                methods::WATCH_ARTIFACTS => Ok(RpcReply::Stream(futures::stream::iter(vec![json!({"spaceId":"space","artifacts":[self.view.lock().unwrap().clone()]})]).boxed())),
                methods::WATCH_SPACES|methods::WATCH_CHATS|methods::WATCH_SESSIONS|methods::WATCH_DEVICES => Ok(RpcReply::Stream(futures::stream::pending().boxed())),
                methods::ENGINE_INFO if self.mode=="notify" => Ok(RpcReply::Value(json!({"deviceId":"device","workspaceScope":"local","capabilities":["message-queue-v1"]}))),
                methods::QUEUE_MESSAGE if self.mode=="notify" => {let id=params["messageId"].clone();self.messages.lock().unwrap().push(params);Ok(RpcReply::Value(json!({"id":id})))},
                methods::ARTIFACT_DRIFT => Ok(RpcReply::Value(json!({"artifactId":"artifact","commitsSince":if self.mode=="drift" {1} else {0},"since":0}))),
                methods::ARTIFACT_ANSWER_QUESTIONS|methods::ARTIFACT_ANSWER_QUESTION|methods::ARTIFACT_SUBMIT_SHEET_DECISIONS|methods::ARTIFACT_PICK_OPTION|methods::ARTIFACT_ADD_COMMENT|methods::ARTIFACT_RESOLVE_COMMENT => {
                    let count=self.writes.fetch_add(1,Ordering::SeqCst);
                    if matches!(self.mode,"landed"|"notify") || (matches!(self.mode,"retry"|"retry_landed") && count>0) {self.land(method,&params)}
                    if self.mode=="stale" {self.view.lock().unwrap()["currentRevision"]=json!(2)}
                    if self.mode=="notify" || (self.mode=="retry" && count>0) {Ok(RpcReply::Value(json!({})))} else {Err(RpcError::Failed("test transport failure".into()))}
                },
                _=>Err(RpcError::UnknownMethod(method.into()))
            }
        }
    }
    fn action(mutation:ArtifactMutation)->ArtifactAction {ArtifactAction {space_id:"space".into(),artifact_id:"artifact".into(),revision:1,operation_id:"operation".into(),drift:Some(mast_proto::ArtifactDriftReply {artifact_id:"artifact".into(),commits_since:0,since:0,..Default::default()}),mutation}}
    fn batch()->ArtifactMutation {ArtifactMutation::AnswerQuestions {answers:vec![mast_proto::artifacts::PlanQuestionDraft {question_id:"Q-1".into(),answer:"Yes".into()}]}}
    fn mutations()->Vec<ArtifactMutation> {vec![
        ArtifactMutation::SubmitSheet {decisions:vec![mast_proto::decision_sheet::SheetDecisionDraft {row_id:"D-1".into(),outcome:mast_proto::decision_sheet::DecisionOutcome::Decided,option_id:None,label:None,override_recommendation:false,note:None}]},
        batch(),ArtifactMutation::AnswerQuestion {question_id:"Q-1".into(),question_text:"Question".into(),answer:"Yes".into()},
        ArtifactMutation::PickOption {option_id:Some("a".into()),label:"First".into(),note:None},
        ArtifactMutation::AddComment {anchor:mast_proto::artifacts::CommentAnchor {id:Some("row".into()),..Default::default()},quote:"Quote".into(),text:"Comment".into()},
        ArtifactMutation::ResolveComment {comment_id:"C-1".into(),resolved:true},
    ]}
    async fn bridge(engine:Arc<Engine>,directory:&std::path::Path)->Arc<Bridge> {
        let bridge=Bridge::start_with_directory(Arc::new(mast_rpc::memory_client(engine)),"ws://127.0.0.1:1".into(),directory.into()).await.unwrap();
        bridge.set_read_only(false).await.unwrap();
        let chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat","deviceId":"device","title":"Example","archived":false,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        {let mut state=bridge.state.write().await;state.chats=vec![chat];state.chats_loaded=true;state.sessions_loaded=true;}
        bridge
    }
    #[tokio::test]
    async fn ambiguous_landed_mutations_are_confirmed_without_retry() {
        for mutation in mutations() {
            let engine=Arc::new(Engine::new("landed"));let dir=tempfile::tempdir().unwrap();let bridge=bridge(engine.clone(),dir.path()).await;
            let label=format!("{mutation:?}"); let result=bridge.artifact_action(action(mutation)).await.unwrap_or_else(|e|panic!("{label}: {e}"));
            assert_eq!(result["status"],"done");
            if !label.starts_with("ResolveComment") {assert_eq!(result["notified"],false);}
            assert_eq!(engine.writes.load(Ordering::SeqCst),1);
        }
    }
    #[tokio::test]
    async fn ambiguous_batch_retries_once_or_refuses_stale() {
        for (mode,code,count,mutation) in [("retry",None,2,batch()),("stale",Some("stale"),1,batch()),("absent",Some("unknown"),2,batch()),("retry",None,2,mutations().remove(0)),("stale",Some("stale"),1,mutations().remove(0)),("retry_landed",None,2,batch()),("watchfail",Some("unknown"),1,batch())] {
            let engine=Arc::new(Engine::new(mode));let dir=tempfile::tempdir().unwrap();let bridge=bridge(engine.clone(),dir.path()).await;
            let result=bridge.artifact_action(action(mutation)).await;
            match code {Some(code)=>assert_eq!(result.unwrap_err()["code"],code),None=>assert_eq!(result.unwrap()["status"],"done")}
            assert_eq!(engine.writes.load(Ordering::SeqCst),count);
        }
    }
    #[tokio::test]
    async fn ambiguous_unversioned_writes_are_not_retried() {
        for mutation in mutations().into_iter().skip(2) {
            let engine=Arc::new(Engine::new("absent"));let dir=tempfile::tempdir().unwrap();let bridge=bridge(engine.clone(),dir.path()).await;
            let result=bridge.artifact_action(action(mutation)).await.unwrap_err();
            assert_eq!(result["code"],"unknown");assert_eq!(engine.writes.load(Ordering::SeqCst),1);
        }
    }
    #[tokio::test]
    async fn confirmed_answer_notifies_owner_with_stable_message_id() {
        let engine=Arc::new(Engine::new("notify"));let dir=tempfile::tempdir().unwrap();let bridge=bridge(engine.clone(),dir.path()).await;
        let session:mast_proto::Session=serde_json::from_value(json!({"chatId":"chat","deviceId":"device","status":"working","updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        bridge.state.write().await.sessions=vec![session];
        let request=action(batch());let result=bridge.artifact_action(request.clone()).await.unwrap();
        assert_eq!(result["notified"],true);
        let messages=engine.messages.lock().unwrap();assert_eq!(messages.len(),1);
        assert_eq!(messages[0]["chatId"],"chat");assert_eq!(messages[0]["text"],"Answers for Example: Q-1: Yes");
        assert_eq!(messages[0]["messageId"],mast_proto::derive_id(&format!("{}:{}:{}:{}",request.artifact_id,methods::ARTIFACT_ANSWER_QUESTIONS,request.revision,serde_json::to_string(&request.mutation).unwrap()),"artifact-notification"));
    }
    #[tokio::test]
    async fn drift_change_refuses_single_answer_and_pick() {
        for mutation in mutations().into_iter().skip(2).take(2) {
            let engine=Arc::new(Engine::new("drift"));let dir=tempfile::tempdir().unwrap();let bridge=bridge(engine.clone(),dir.path()).await;
            assert_eq!(bridge.artifact_action(action(mutation)).await.unwrap_err()["code"],"stale");
            assert_eq!(engine.writes.load(Ordering::SeqCst),0);
        }
    }
    #[tokio::test]
    async fn read_only_refuses_without_writing() {
        let engine=Arc::new(Engine::new("landed"));let dir=tempfile::tempdir().unwrap();
        let bridge=Bridge::start_with_directory(Arc::new(mast_rpc::memory_client(engine.clone())),"ws://127.0.0.1:1".into(),dir.path().into()).await.unwrap();
        assert_eq!(bridge.artifact_action(action(batch())).await.unwrap_err()["code"],"readOnly");assert_eq!(engine.writes.load(Ordering::SeqCst),0);
        let audit=std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap();
        assert!(audit.contains("artifactActionAttempt"));
    }
}
