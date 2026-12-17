//! Human-initiated review posting; this module is not exposed to the runtime or MCP.
use std::{future::Future,pin::Pin,sync::Arc};
use mast_engine::pr_dash::{GhRunner,RealGh};
use mast_next_core::ReviewPost;
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use crate::next_bridge::{CommandError,GuardError,NextBridge};

#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct PostReview {pub project_id:String,pub review_id:String,pub event:ReviewEvent,pub body:String,pub operation_id:String}
#[derive(Clone,Copy,Debug,Serialize,Deserialize)]
#[serde(rename_all="SCREAMING_SNAKE_CASE")]
pub enum ReviewEvent {Comment,Approve,RequestChanges}
impl ReviewEvent {fn github_event(self)->&'static str {match self {Self::Comment=>"COMMENT",Self::Approve=>"APPROVE",Self::RequestChanges=>"REQUEST_CHANGES"}}}

fn target(url:&str,number:u64)->Result<String,String> {
    let parts:Vec<_>=url.strip_prefix("https://github.com/").ok_or("The ticket needs a GitHub pull request URL.")?.split('/').collect();
    let valid=|part:&str| !part.is_empty() && part.chars().all(|c|c.is_ascii_alphanumeric()||matches!(c,'-'|'_'|'.')) && part!="." && part!="..";
    if parts.len()!=4 || !valid(parts[0]) || !valid(parts[1]) || parts[2]!="pull" || parts[3].parse::<u64>().ok()!=Some(number) || number==0 {return Err("The ticket has an invalid GitHub pull request URL.".into())}
    Ok(format!("https://api.github.com/repos/{}/{}/pulls/{number}/reviews",parts[0],parts[1]))
}

pub async fn execute(bridge:&NextBridge,command:PostReview,github:&dyn GhRunner)->Result<Value,CommandError> {
    let operation=command.operation_id.clone();
    let digest=Sha256::digest(serde_json::to_vec(&command).map_err(|_|CommandError{code:"failed",message:"Invalid review request.".into()})?);
    let kind=format!("postReview:{digest:x}");
    bridge.guarded(&kind,&operation,false,move |context|->Pin<Box<dyn Future<Output=Result<Value,GuardError>>+Send+'_>> {Box::pin(async move {
        if command.body.trim().is_empty() || command.body.len()>65536 {return Err(GuardError::Definite("Enter a review comment of at most 65,536 bytes.".into()))}
        let snapshot=context.project(&command.project_id).map_err(GuardError::Definite)?;
        let mut review=snapshot.reviews.into_iter().find(|review|review.id==command.review_id).ok_or_else(||GuardError::Definite("Review not found.".into()))?;
        if review.post.is_some() {return Err(GuardError::Definite("A review posting attempt is already recorded. Check GitHub before posting again.".into()))}
        let ticket=review.ticket_id.as_ref().and_then(|id|snapshot.tickets.iter().find(|ticket|&ticket.id==id)).ok_or_else(||GuardError::Definite("This review has no ticket.".into()))?;
        let pr=ticket.pull_request.as_ref().ok_or_else(||GuardError::Definite("This ticket has no pull request.".into()))?;
        let url=pr.url.clone().ok_or_else(||GuardError::Definite("The pull request URL is missing.".into()))?;
        let path=target(&url,pr.number).map_err(GuardError::Definite)?;
        let timestamp=chrono::Utc::now().to_rfc3339();
        review.post=Some(ReviewPost {operation_id:command.operation_id.clone(),pull_request_url:url,event:command.event.github_event().into(),body:command.body.clone(),attempted_at:timestamp,github_review_id:None,github_review_url:None,error:None});
        context.store.lock().map_err(|_|GuardError::Definite("Review store is unavailable.".into()))?.record_review_post(&mast_proto::derive_id(&command.operation_id,"review-post-attempt"),&review.id,review.post.clone().unwrap(),&[]).map_err(|_|GuardError::Definite("Could not record the review attempt.".into()))?;
        let comments:Vec<_>=review.drafts.iter().map(|draft|json!({"path":draft.path,"line":draft.line,"side":"RIGHT","body":draft.text})).collect();
        let mut body=json!({"body":command.body,"event":command.event.github_event()});
        if !comments.is_empty() { body["comments"]=json!(comments); }
        let response=github.rest("POST",&path,Some(&body)).await;
        let post=review.post.as_mut().expect("post was set above");
        let failure=match response {
            Ok(value) if value.get("id").and_then(Value::as_u64).is_some()=>{post.github_review_id=value.get("id").map(Value::to_string);post.github_review_url=value.get("html_url").and_then(Value::as_str).filter(|url|url.starts_with("https://github.com/")).map(str::to_owned);None},
            _=>{let message="GitHub did not confirm the review. Check GitHub before trying again.";post.error=Some(message.into());Some(message)}
        };
        context.store.lock().map_err(|_|GuardError::OutcomeUnknown("Could not record the GitHub result. Check GitHub before trying again.".into()))?.record_review_post(&mast_proto::derive_id(&command.operation_id,"review-post-result"),&review.id,review.post.clone().unwrap(),&if failure.is_none() { review.drafts.iter().map(|draft|draft.id.clone()).collect::<Vec<_>>() } else { vec![] }).map_err(|_|GuardError::OutcomeUnknown("Could not record the GitHub result. Check GitHub before trying again.".into()))?;
        if let Some(message)=failure {return Err(GuardError::OutcomeUnknown(message.into()))}
        Ok(json!({"status":"done","post":review.post}))
    })}).await
}

#[tauri::command]
pub async fn next_post_review(state:tauri::State<'_,Arc<NextBridge>>,command:PostReview)->Result<Value,CommandError> {execute(&state,command,&RealGh).await}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use mast_next_core::{Project,Review,Store,Ticket,Workflow,WorkflowVersion};
    use crate::next_bridge::{Command,UnavailableRuntime};
    #[derive(Default)]
    struct FixtureGithub {calls:Mutex<Vec<(String,String,Value)>>,fail:bool}
    #[async_trait::async_trait]
    impl GhRunner for FixtureGithub {
        async fn current_user(&self)->Result<String,String>{unreachable!()}
        async fn graphql(&self,_:&str,_:&[(&str,&str)])->Result<Value,String>{unreachable!()}
        async fn rest(&self,method:&str,path:&str,body:Option<&Value>)->Result<Value,String>{
            self.calls.lock().unwrap().push((method.into(),path.into(),body.unwrap().clone()));
            if self.fail {return Err("secret-value must not escape".into())}
            Ok(serde_json::from_str(include_str!("../../tests/fixtures/github-review-response.json")).unwrap())
        }
    }
    fn seed(path:&std::path::Path) {
        let mut store=Store::open(path).unwrap();
        let project:Project=serde_json::from_value(json!({"id":"p","name":"Example","workflowId":"w"})).unwrap();
        let version:WorkflowVersion=serde_json::from_value(json!({"id":"v","workflowId":"w","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]},"layout":null})).unwrap();
        store.create_project("project",project,Workflow{id:"w".into(),name:"Example".into()},version).unwrap();
        let ticket:Ticket=serde_json::from_value(json!({"id":"t","projectId":"p","title":"Example","nodeId":null,"group":"queued","status":"queued","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","pullRequest":{"number":17,"url":"https://github.com/example/project/pull/17"}})).unwrap();
        store.add_ticket("ticket",ticket,vec![]).unwrap();
        let review:Review=serde_json::from_value(json!({"id":"r","projectId":"p","ticketId":"t","state":"open","title":"Example review","comments":[]})).unwrap();
        store.put_review("review",review).unwrap();
    }
    fn command()->PostReview {PostReview {project_id:"p".into(),review_id:"r".into(),event:ReviewEvent::Comment,body:"Example review comment".into(),operation_id:"post-a".into()}}
    #[tokio::test]
    async fn explicit_post_records_result_and_repeated_operation_posts_once() {
        let directory=tempfile::tempdir().unwrap();seed(directory.path());let github=FixtureGithub::default();
        let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        assert!(github.calls.lock().unwrap().is_empty());
        let (first,second)=tokio::join!(execute(&bridge,command(),&github),execute(&bridge,command(),&github));
        assert_eq!(first.unwrap()["status"],"done");assert_eq!(second.unwrap()["status"],"done");
        let calls=github.calls.lock().unwrap();assert_eq!(calls.len(),1);
        assert_eq!(calls[0],("POST".into(),"https://api.github.com/repos/example/project/pulls/17/reviews".into(),json!({"body":"Example review comment","event":"COMMENT"})));drop(calls);
        let post=bridge.project("p").unwrap().reviews[0].post.clone().unwrap();
        assert_eq!(post.github_review_id.as_deref(),Some("918273"));assert_eq!(post.body,"Example review comment");assert!(post.error.is_none());
        drop(bridge);let reopened=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        assert_eq!(execute(&reopened,command(),&github).await.unwrap()["status"],"done");assert_eq!(github.calls.lock().unwrap().len(),1);
    }
    #[tokio::test]
    async fn saved_draft_is_sent_and_removed_only_on_confirmed_post() {
        let directory=tempfile::tempdir().unwrap();seed(directory.path());let github=FixtureGithub::default();
        {
            let mut store=Store::open(directory.path()).unwrap();
            let draft=mast_next_core::ReviewDraft{id:"d".into(),path:"src/main.rs".into(),line:7,text:"Check this".into()};
            store.set_review_draft("draft","r",draft,false).unwrap();
        }
        let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        execute(&bridge,command(),&github).await.unwrap();
        assert_eq!(github.calls.lock().unwrap()[0].2["comments"],json!([{"path":"src/main.rs","line":7,"side":"RIGHT","body":"Check this"}]));
        drop(bridge);
        let reopened=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        assert!(reopened.project("p").unwrap().reviews[0].drafts.is_empty());
    }
    #[tokio::test]
    async fn unconfirmed_post_keeps_drafts() {
        let directory=tempfile::tempdir().unwrap();seed(directory.path());let github=FixtureGithub{fail:true,..Default::default()};
        let draft=mast_next_core::ReviewDraft{id:"d".into(),path:"src/main.rs".into(),line:7,text:"Check this".into()};
        { let mut store=Store::open(directory.path()).unwrap();store.set_review_draft("draft","r",draft.clone(),false).unwrap(); }
        let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        assert!(execute(&bridge,command(),&github).await.is_err());
        drop(bridge);
        let reopened=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        assert_eq!(reopened.project("p").unwrap().reviews[0].drafts,vec![draft]);
    }
    #[tokio::test]
    async fn selected_review_outcome_is_sent_and_recorded() {
        let directory=tempfile::tempdir().unwrap();seed(directory.path());let github=FixtureGithub::default();
        let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        let mut input=command();input.event=ReviewEvent::RequestChanges;
        execute(&bridge,input,&github).await.unwrap();
        assert_eq!(github.calls.lock().unwrap()[0].2["event"],"REQUEST_CHANGES");
        assert_eq!(bridge.project("p").unwrap().reviews[0].post.as_ref().unwrap().event,"REQUEST_CHANGES");
    }
    #[tokio::test]
    async fn failed_acknowledgement_records_safe_error_and_never_reposts() {
        let directory=tempfile::tempdir().unwrap();seed(directory.path());let github=FixtureGithub {fail:true,..Default::default()};
        let bridge=NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap();
        let error=execute(&bridge,command(),&github).await.err().unwrap();assert!(!error.message.contains("secret-value"));
        assert!(bridge.project("p").unwrap().reviews[0].post.as_ref().unwrap().error.is_some());
        assert!(execute(&bridge,command(),&github).await.is_err());assert_eq!(github.calls.lock().unwrap().len(),1);
        assert!(!std::fs::read_to_string(directory.path().join("actions.jsonl")).unwrap().contains("secret-value"));
        assert!(!std::fs::read_to_string(directory.path().join("extension-operations.json")).unwrap().contains("secret-value"));
    }
    #[tokio::test]
    async fn agent_http_transport_has_no_review_post_route() {
        use tokio::io::{AsyncReadExt,AsyncWriteExt};
        let directory=tempfile::tempdir().unwrap();seed(directory.path());
        let bridge=Arc::new(NextBridge::open(directory.path(),Arc::new(UnavailableRuntime)).unwrap());
        let app=crate::extensions::routes().with_state(bridge);
        let listener=tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).await.unwrap();let address=listener.local_addr().unwrap();
        let server=tokio::spawn(async move {axum::serve(listener,app).await.unwrap()});
        let mut stream=tokio::net::TcpStream::connect(address).await.unwrap();
        stream.write_all(b"POST /next/reviews/post HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        let mut response=Vec::new();stream.read_to_end(&mut response).await.unwrap();server.abort();
        assert!(String::from_utf8_lossy(&response).starts_with("HTTP/1.1 404"));
    }
    #[test]
    fn agent_commands_cannot_deserialize_review_posting() {
        assert!(serde_json::from_value::<Command>(json!({"type":"postReview","input":{"projectId":"p","reviewId":"r","body":"text","operationId":"a"}})).is_err());
        assert!(target("https://example.com/example/project/pull/17",17).is_err());
        assert!(target("https://github.com/example/project/pull/18",17).is_err());
    }
}
