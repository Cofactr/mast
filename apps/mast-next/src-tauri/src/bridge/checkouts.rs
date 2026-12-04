//! Checkout reads and guarded changes-pane actions.
use futures::{stream,StreamExt};
use mast_rpc::{methods, RpcError};
use serde::{Deserialize,Serialize};
use serde_json::{json, Value};
use super::{call,subscribe,Bridge};

#[derive(Debug,Clone,Copy,Deserialize)]
#[serde(rename_all="camelCase")]
pub enum CheckoutWatch { Targets, Diffs, GitStatus, ChangeRequest }
#[derive(Debug,Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct CheckoutSource { chat_id:String, cwd:String, checkout_id:Option<String>, branch:Option<String>, device_id:String }

impl Bridge {
    async fn checkout_chat(&self,chat_id:&str)->Result<mast_proto::Chat,RpcError> {
        self.state.read().await.chats.iter().find(|c|c.id==chat_id && !c.archived).cloned().ok_or_else(||RpcError::Failed("Chat is unavailable".into()))
    }
    async fn selected_checkout(&self,chat_id:&str)->Result<(CheckoutSource,Option<String>,bool),RpcError> {
        let chat=self.checkout_chat(chat_id).await?;
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(call(&client,methods::ENGINE_INFO,json!({})).await?).map_err(|e|RpcError::Failed(e.to_string()))?;
        let device=(info.device_id!=chat.device_id).then_some(chat.device_id.clone());
        let mut targets=subscribe(&client,methods::WATCH_CHAT_DIFF_TARGETS,json!({})).await?;
        let frame=tokio::time::timeout(std::time::Duration::from_secs(5),targets.recv()).await.map_err(|_|RpcError::Failed("Timed out reading checkout selection".into()))?.ok_or(RpcError::Closed)?;
        let rows:Vec<mast_proto::ChatDiffTargetsView>=serde_json::from_value(frame).map_err(|e|RpcError::Failed(e.to_string()))?;
        let selected=rows.into_iter().find(|row|row.chat_id==chat_id).and_then(|row|row.targets.into_iter().find(|target|target.selected));
        let cwd=selected.as_ref().map(|t|t.path.clone()).or(chat.cwd).ok_or_else(||RpcError::Failed("No checkout available".into()))?;
        let checkout_id=selected.as_ref().map(|t|t.checkout_id.clone()).or(chat.checkout_id);
        let branch=match selected.as_ref() {Some(target)=>target.branch.clone(),None=>chat.branch};
        Ok((CheckoutSource {chat_id:chat_id.into(),cwd,checkout_id,branch,device_id:chat.device_id},device,selected.is_some()))
    }
    pub async fn list_chat_checkouts(&self, chat_id:&str)->Result<Value,RpcError> {
        self.checkout_chat(chat_id).await?;
        let client=self.client.read().await.clone();
        call(&client,methods::LIST_CHAT_DIFF_CHECKOUTS,json!({"chatId":chat_id})).await
    }
    pub async fn plan_chat_workspace(&self,chat_id:&str,message:&str)->Result<Value,RpcError> {
        let chat=self.checkout_chat(chat_id).await?;
        let space={let state=self.state.read().await;state.spaces.iter().find(|s|Some(&s.id)==chat.space_id.as_ref()).cloned().ok_or_else(||RpcError::Failed("Space is unavailable".into()))?};
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(call(&client,methods::ENGINE_INFO,json!({})).await?).map_err(|e|RpcError::Failed(e.to_string()))?;
        if info.device_id!=space.device_id {return Err(RpcError::Failed("Workspace planning is unavailable on a remote device".into()))}
        tokio::time::timeout(std::time::Duration::from_secs(5),call(&client,methods::PLAN_CHAT_WORKSPACE,json!({"message":message,"cwd":space.path}))).await.map_err(|_|RpcError::Failed("Workspace planning timed out".into()))?
    }
    pub async fn plan_chat_closeout(&self,chat_id:&str)->Result<Value,RpcError> {
        let chat=self.checkout_chat(chat_id).await?;
        let cwd=chat.cwd.ok_or_else(||RpcError::Failed("No checkout available".into()))?;
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(call(&client,methods::ENGINE_INFO,json!({})).await?).map_err(|e|RpcError::Failed(e.to_string()))?;
        if info.device_id!=chat.device_id {return Err(RpcError::Failed("Closeout is unavailable on a remote device".into()))}
        tokio::time::timeout(std::time::Duration::from_secs(15),call(&client,methods::PLAN_CHAT_CLOSEOUT,json!({"chatId":chat_id,"cwd":cwd}))).await.map_err(|_|RpcError::Failed("Closeout planning timed out".into()))?
    }
    /// A target change requires the caller to cancel and restart the checkout-scoped watches.
    pub async fn watch_checkout(&self,chat_id:String,kind:CheckoutWatch)->Result<futures::stream::BoxStream<'static,Value>,RpcError> {
        let (mut source,device,selected)=self.selected_checkout(&chat_id).await?;
        if matches!(kind,CheckoutWatch::ChangeRequest) && !selected {
            let chat=self.checkout_chat(&chat_id).await?;
            let context=chat.source_context.ok_or_else(||RpcError::Failed("The chat has no verified source checkout".into()))?;
            source.cwd=context.repo_root;source.checkout_id=Some(context.checkout_id);source.branch=Some(context.branch);
        }
        let mut params=match kind {
            CheckoutWatch::Targets=>json!({}),
            CheckoutWatch::Diffs=>{let mut p=json!({"cwd":source.cwd});if let Some(checkout_id)=&source.checkout_id {p["checkoutId"]=json!(checkout_id)}p},
            CheckoutWatch::GitStatus=>{let mut p=json!({"chatId":chat_id});if selected {p["checkoutPath"]=json!(source.cwd)}p},
            CheckoutWatch::ChangeRequest=>{let branch=source.branch.as_ref().ok_or_else(||RpcError::Failed("No branch available".into()))?;json!({"cwd":source.cwd,"branch":branch})},
        };
        if let Some(device)=device.filter(|_|!matches!(kind,CheckoutWatch::Targets)) {params["targetDeviceId"]=json!(device)}
        let method=match kind {CheckoutWatch::Targets=>methods::WATCH_CHAT_DIFF_TARGETS,CheckoutWatch::Diffs=>methods::WATCH_CHECKOUT_DIFFS,CheckoutWatch::GitStatus=>methods::WATCH_WORKSPACE_GIT_STATUS,CheckoutWatch::ChangeRequest=>methods::WATCH_CHECKOUT_CHANGE_REQUEST};
        let client=self.client.read().await.clone();let subscription=subscribe(&client,method,params).await?;
        Ok(stream::unfold((subscription,source,kind),|(mut subscription,source,kind)|async move {
            while let Some(frame)=subscription.recv().await {
                let frame=if matches!(kind,CheckoutWatch::Targets) {let rows=frame.as_array()?;json!(rows.iter().find(|row|row["chatId"]==source.chat_id).cloned())} else {frame};
                return Some((json!({"source":source,"frame":frame}),(subscription,source,kind)));
            }
            None
        }).boxed())
    }
}

#[derive(Debug,Clone,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct SelectCheckout {pub chat_id:String,pub action:mast_proto::SetChatDiffTargetAction,pub path:Option<String>,pub input:Option<String>,pub base_branch:Option<String>,pub repo_path:Option<String>,pub ref_id:Option<String>,pub operation_id:String}
fn write_failure(message:impl ToString)->Value {let message=message.to_string();json!({"code":if message=="Mast Next is read-only." {"readOnly"} else {"failed"},"message":message})}
fn validate_closeout(plan:&Value,cwd:&str)->Result<(),String> {
    let flag=|key:&str|plan.get(key).and_then(Value::as_bool).ok_or_else(||format!("Closeout plan missing {key}"));
    if !flag("isWorktree")? {return Err("This checkout is not a removable worktree.".into())}
    if flag("chatLive")? {return Err("Stop the chat before closing its worktree.".into())}
    if flag("dirty")? || plan.get("dirtyFiles").and_then(Value::as_array).is_none_or(|files|!files.is_empty()) {return Err("The worktree has uncommitted changes or could not be inspected.".into())}
    if !plan["dirtyInspectionError"].is_null() || !plan["mergeInspectionError"].is_null() {return Err("Worktree safety could not be verified.".into())}
    if plan.get("unmergedCommits").and_then(Value::as_u64)!=Some(0) {return Err("The worktree has unmerged commits or could not be inspected.".into())}
    if plan.get("sharedChats").and_then(Value::as_array).is_none_or(|chats|!chats.is_empty()) {return Err("The worktree is used by other chats or could not be inspected.".into())}
    let default=plan.get("defaultBranch").and_then(Value::as_str).filter(|s|!s.is_empty()).ok_or("The default branch could not be verified.")?;
    if plan.get("branch").and_then(Value::as_str)==Some(default) {return Err("The worktree is on the default branch.".into())}
    if plan.get("worktreePath").and_then(Value::as_str).is_none_or(|path|path.is_empty()) || cwd.is_empty() {return Err("The worktree path could not be verified.".into())}
    Ok(())
}
impl Bridge {
    pub async fn set_chat_checkout(&self, input:SelectCheckout)->Result<Value,Value> {
        use mast_proto::SetChatDiffTargetAction as Action;
        if input.operation_id.is_empty() || input.operation_id.len()>64 {return Err(write_failure("Invalid operation ID."))}
        self.checkout_chat(&input.chat_id).await.map_err(write_failure)?;
        match input.action {
            Action::Select|Action::Unbind if input.path.as_deref().is_none_or(str::is_empty)=>return Err(write_failure("A checkout path is required.")),
            Action::SelectRef|Action::UnbindRef if input.ref_id.as_deref().is_none_or(str::is_empty)=>return Err(write_failure("A ref target is required.")),
            Action::BindRef if input.input.as_deref().is_none_or(str::is_empty)=>return Err(write_failure("A branch or pull request is required.")),
            _=>{},
        }
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(write_failure)?;
        let directory=policy.directory().ok_or_else(||write_failure("Write policy storage is unavailable."))?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || super::actions::WritePolicy::lock_directory(&directory)).await.map_err(write_failure)?.map_err(write_failure)?;
        policy.require_writable().map_err(write_failure)?;
        let params=mast_proto::SetChatDiffTargetParams {chat_id:input.chat_id.clone(),action:input.action,path:input.path,input:input.input,base_branch:input.base_branch,repo_path:input.repo_path,ref_id:input.ref_id};
        let client=self.client.read().await.clone();
        policy.audit(&json!({"event":"checkoutSelectionAttempt","chatId":input.chat_id,"operationId":input.operation_id,"action":input.action})).map_err(write_failure)?;
        let result=client.call(methods::SET_CHAT_DIFF_TARGET,serde_json::to_value(params).map_err(write_failure)?).await.map_err(write_failure)?;
        let _=policy.audit(&json!({"event":"checkoutSelectionSent","chatId":input.chat_id,"operationId":input.operation_id}));
        Ok(result)
    }
    /// Clean worktrees only; each call re-plans and confirmation is bound to that plan.
    pub async fn close_chat_checkout(&self,chat_id:&str,operation_id:&str)->Result<Value,Value> {
        if operation_id.is_empty() || operation_id.len()>64 {return Err(write_failure("Invalid operation ID."))}
        let chat=self.checkout_chat(chat_id).await.map_err(write_failure)?;
        let cwd=chat.cwd.ok_or_else(||write_failure("No checkout available."))?;
        let mut policy=self.policy.lock().await;policy.require_writable().map_err(write_failure)?;
        let directory=policy.directory().ok_or_else(||write_failure("Write policy storage is unavailable."))?.to_owned();
        let _lock=tokio::task::spawn_blocking(move || super::actions::WritePolicy::lock_directory(&directory)).await.map_err(write_failure)?.map_err(write_failure)?;
        policy.require_writable().map_err(write_failure)?;
        let client=self.client.read().await.clone();
        let info:mast_proto::EngineInfo=serde_json::from_value(call(&client,methods::ENGINE_INFO,json!({})).await.map_err(write_failure)?).map_err(write_failure)?;
        if info.device_id!=chat.device_id {return Err(write_failure("Closeout is unavailable on a remote device."))}
        let plan=tokio::time::timeout(std::time::Duration::from_secs(15),call(&client,methods::PLAN_CHAT_CLOSEOUT,json!({"chatId":chat_id,"cwd":cwd}))).await.map_err(|_|write_failure("Closeout planning timed out."))?.map_err(write_failure)?;
        validate_closeout(&plan,&cwd).map_err(write_failure)?;
        let key=mast_proto::derive_id(&format!("{}:{}:{}",chat_id,operation_id,plan),"checkout-close-confirm");
        policy.audit(&json!({"event":"closeCheckoutAttempt","chatId":chat_id,"operationId":operation_id})).map_err(write_failure)?;
        if !policy.confirm(&format!("close-checkout:{chat_id}"),&key,true) {return Ok(json!({"status":"confirmationRequired","plan":plan}))}
        policy.require_writable().map_err(write_failure)?;
        let reply=tokio::time::timeout(std::time::Duration::from_secs(60),client.call(methods::CLOSE_CHAT_WORKTREE,json!({"chatId":chat_id,"cwd":cwd,"force":false}))).await.map_err(|_|write_failure("Closeout timed out; check the worktree before trying again."))?.map_err(write_failure)?;
        let _=policy.audit(&json!({"event":"closeCheckoutSent","chatId":chat_id,"operationId":operation_id}));
        Ok(json!({"status":"done","result":reply}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply,RpcService};
    use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
    struct Engine {calls:Mutex<Vec<(String,Value)>>,plan:Mutex<Value>,selected:AtomicBool}
    fn clean_plan()->Value {json!({"isWorktree":true,"worktreePath":"/example/worktree","branch":"feature","chatLive":false,"dirty":false,"dirtyFiles":[],"dirtyInspectionError":null,"unmergedCommits":0,"mergeInspectionError":null,"defaultBranch":"main","sharedChats":[]})}
    #[async_trait]
    impl RpcService for Engine {
        async fn handle(&self,method:&str,params:Value)->Result<RpcReply,RpcError> {
            self.calls.lock().unwrap().push((method.into(),params));
            match method {
                methods::ENGINE_INFO=>Ok(RpcReply::Value(json!({"deviceId":"device","workspaceScope":"local","capabilities":[]}))),
                methods::WATCH_SPACES|methods::WATCH_CHATS|methods::WATCH_SESSIONS|methods::WATCH_DEVICES=>Ok(RpcReply::Stream(stream::pending().boxed())),
                methods::WATCH_CHAT_DIFF_TARGETS=>Ok(RpcReply::Stream(stream::iter(vec![json!([{"chatId":"chat","targets":[{"path":"/example/selected","checkoutId":"checkout","source":"manual","selected":self.selected.load(Ordering::SeqCst),"branch":"feature"}]}])]).chain(stream::pending()).boxed())),
                methods::WATCH_CHECKOUT_DIFFS|methods::WATCH_WORKSPACE_GIT_STATUS|methods::WATCH_CHECKOUT_CHANGE_REQUEST=>Ok(RpcReply::Stream(stream::iter(vec![json!({"example":true})]).chain(stream::pending()).boxed())),
                methods::LIST_CHAT_DIFF_CHECKOUTS=>Ok(RpcReply::Value(json!({"candidates":[]}))),
                methods::PLAN_CHAT_CLOSEOUT=>Ok(RpcReply::Value(self.plan.lock().unwrap().clone())),
                methods::PLAN_CHAT_WORKSPACE=>Ok(RpcReply::Value(json!({"needsWorktree":false,"probability":null,"source":"heuristic"}))),
                methods::SET_CHAT_DIFF_TARGET=>Ok(RpcReply::Value(json!({"targets":[]}))),
                methods::CLOSE_CHAT_WORKTREE=>Ok(RpcReply::Value(json!({"removed":true,"branchDeleted":true,"archived":true}))),
                _=>Err(RpcError::UnknownMethod(method.into()))
            }
        }
    }
    async fn setup()->(tempfile::TempDir,Arc<Engine>,Arc<Bridge>) {
        let dir=tempfile::tempdir().unwrap();let engine=Arc::new(Engine {calls:Mutex::new(vec![]),plan:Mutex::new(clean_plan()),selected:AtomicBool::new(true)});
        let bridge=Bridge::start_with_directory(Arc::new(mast_rpc::memory_client(engine.clone())),"ws://127.0.0.1:1".into(),dir.path().into()).await.unwrap();
        let chat:mast_proto::Chat=serde_json::from_value(json!({"id":"chat","deviceId":"device","spaceId":"space","title":"Example","cwd":"/example/worktree","archived":false,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        let space:mast_proto::Space=serde_json::from_value(json!({"id":"space","deviceId":"device","path":"/example/main","createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        {let mut state=bridge.state.write().await;state.chats=vec![chat];state.spaces=vec![space];}
        (dir,engine,bridge)
    }
    #[tokio::test]
    async fn watches_use_selected_checkout_and_scoped_parameters() {
        let (_dir,engine,bridge)=setup().await;
        for kind in [CheckoutWatch::Targets,CheckoutWatch::Diffs,CheckoutWatch::GitStatus,CheckoutWatch::ChangeRequest] {
            let mut watch=bridge.watch_checkout("chat".into(),kind).await.unwrap();let event=watch.next().await.unwrap();
            assert_eq!(event["source"]["cwd"],"/example/selected");assert_eq!(event["source"]["checkoutId"],"checkout");
        }
        let calls=engine.calls.lock().unwrap();let params=|method:&str|calls.iter().find(|(m,_)|m==method).unwrap().1.clone();
        assert_eq!(params(methods::WATCH_CHECKOUT_DIFFS),json!({"cwd":"/example/selected","checkoutId":"checkout"}));
        assert_eq!(params(methods::WATCH_WORKSPACE_GIT_STATUS),json!({"chatId":"chat","checkoutPath":"/example/selected"}));
        assert_eq!(params(methods::WATCH_CHECKOUT_CHANGE_REQUEST),json!({"cwd":"/example/selected","branch":"feature"}));
    }
    #[tokio::test]
    async fn change_request_without_selection_requires_verified_source() {
        let (_dir,engine,bridge)=setup().await;
        engine.selected.store(false,Ordering::SeqCst);
        assert!(bridge.watch_checkout("chat".into(),CheckoutWatch::ChangeRequest).await.is_err());
        let context:mast_proto::ConversationSourceContext=serde_json::from_value(json!({"checkoutId":"source-checkout","repoRoot":"/example/source","cwd":"/example/source/subdir","branch":"source-branch","observedAt":"2026-01-01T00:00:00Z"})).unwrap();
        bridge.state.write().await.chats[0].source_context=Some(context);
        let mut watch=bridge.watch_checkout("chat".into(),CheckoutWatch::ChangeRequest).await.unwrap();
        let event=watch.next().await.unwrap();assert_eq!(event["source"]["cwd"],"/example/source");
        let calls=engine.calls.lock().unwrap();let (_,params)=calls.iter().find(|(method,_)|method==methods::WATCH_CHECKOUT_CHANGE_REQUEST).unwrap();
        assert_eq!(*params,json!({"cwd":"/example/source","branch":"source-branch"}));
    }
    #[tokio::test]
    async fn reads_use_chat_and_space_context() {
        let (_dir,engine,bridge)=setup().await;
        assert!(bridge.list_chat_checkouts("chat").await.is_ok());assert!(bridge.plan_chat_workspace("chat","Example task").await.is_ok());assert!(bridge.plan_chat_closeout("chat").await.is_ok());
        let calls=engine.calls.lock().unwrap();let params=|method:&str|calls.iter().find(|(m,_)|m==method).unwrap().1.clone();
        assert_eq!(params(methods::PLAN_CHAT_WORKSPACE),json!({"message":"Example task","cwd":"/example/main"}));
        assert_eq!(params(methods::PLAN_CHAT_CLOSEOUT),json!({"chatId":"chat","cwd":"/example/worktree"}));
    }
    fn select()->SelectCheckout {SelectCheckout {chat_id:"chat".into(),action:mast_proto::SetChatDiffTargetAction::Select,path:Some("/example/selected".into()),input:None,base_branch:None,repo_path:None,ref_id:None,operation_id:"operation".into()}}
    #[tokio::test]
    async fn selection_respects_read_only_and_audits_the_write() {
        let (dir,engine,bridge)=setup().await;
        assert_eq!(bridge.set_chat_checkout(select()).await.unwrap_err()["code"],"readOnly");
        bridge.set_read_only(false).await.unwrap();bridge.set_chat_checkout(select()).await.unwrap();
        let calls=engine.calls.lock().unwrap();let params=&calls.iter().find(|(m,_)|m==methods::SET_CHAT_DIFF_TARGET).unwrap().1;
        assert_eq!(*params,json!({"chatId":"chat","action":"select","path":"/example/selected"}));
        assert!(std::fs::read_to_string(dir.path().join("actions.jsonl")).unwrap().contains("checkoutSelectionAttempt"));
    }
    #[tokio::test]
    async fn close_requires_a_fresh_matching_clean_plan_and_confirmation() {
        let (_dir,engine,bridge)=setup().await;bridge.set_read_only(false).await.unwrap();
        assert_eq!(bridge.close_chat_checkout("chat","op").await.unwrap()["status"],"confirmationRequired");
        engine.plan.lock().unwrap()["branch"]=json!("other");
        assert_eq!(bridge.close_chat_checkout("chat","op").await.unwrap()["status"],"confirmationRequired");
        assert_eq!(bridge.close_chat_checkout("chat","op").await.unwrap()["status"],"done");
        let calls=engine.calls.lock().unwrap();let writes:Vec<_>=calls.iter().filter(|(m,_)|m==methods::CLOSE_CHAT_WORKTREE).collect();
        assert_eq!(writes.len(),1);assert_eq!(writes[0].1,json!({"chatId":"chat","cwd":"/example/worktree","force":false}));
    }
    #[tokio::test]
    async fn unsafe_or_unverifiable_closeout_is_refused() {
        for (key,value) in [("dirty",json!(true)),("unmergedCommits",json!(1)),("chatLive",json!(true)),("isWorktree",json!(false)),("dirtyInspectionError",json!("unavailable")),("mergeInspectionError",json!("unavailable")),("sharedChats",json!([{"id":"other"}])),("defaultBranch",Value::Null)] {
            let (_dir,engine,bridge)=setup().await;bridge.set_read_only(false).await.unwrap();engine.plan.lock().unwrap()[key]=value;
            assert!(bridge.close_chat_checkout("chat","op").await.is_err(),"{key}");
            assert!(!engine.calls.lock().unwrap().iter().any(|(m,_)|m==methods::CLOSE_CHAT_WORKTREE));
        }
    }
}
