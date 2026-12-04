use mast_rpc::{methods, RpcError};
use serde_json::{json, Value};

use super::{call, subscribe, Bridge};

async fn target(client: &mast_rpc::RpcClient, chat_id: &str, reference: &str) -> Result<mast_proto::ChatRefTargetView, RpcError> {
    let mut stream = subscribe(client, methods::WATCH_CHAT_DIFF_TARGETS, json!({})).await?;
    let frame = tokio::time::timeout(std::time::Duration::from_secs(5), stream.recv()).await
        .map_err(|_| RpcError::Failed("Timed out reading diff targets".into()))?
        .ok_or(RpcError::Closed)?;
    let rows: Vec<mast_proto::ChatDiffTargetsView> = serde_json::from_value(frame).map_err(|e| RpcError::Failed(e.to_string()))?;
    let matches: Vec<_> = rows.into_iter().filter(|row| row.chat_id == chat_id).flat_map(|row| row.ref_targets)
        .filter(|target| target.pr_url.as_deref() == Some(reference) || target.head_branch == reference).collect();
    if matches.len() != 1 { return Err(RpcError::Failed("A matching bound diff target is unavailable or ambiguous".into())); }
    Ok(matches.into_iter().next().unwrap())
}

fn pr_reference(url: &str) -> Option<mast_proto::PullRequestRef> {
    let rest = url.strip_prefix("https://github.com/")?;
    let parts: Vec<_> = rest.trim_end_matches('/').split('/').collect();
    if parts.len() != 4 || parts[2] != "pull" { return None; }
    mast_proto::PullRequestRef::parse_external_id(&format!("{}/{}#{}", parts[0], parts[1], parts[3]))
}

impl Bridge {
    /// Read the current revision of a linked artifact from the engine.
    pub async fn artifact_content(&self, artifact_id: &str) -> Result<Value, RpcError> {
        if artifact_id.trim().is_empty() {
            return Err(RpcError::Failed("artifactId is required".into()));
        }
        let client = self.client.read().await.clone();
        call(&client, methods::ARTIFACT_CONTENT, json!({"artifactId": artifact_id})).await
    }

    pub async fn review(&self, chat_id: &str, reference: &str, since: bool) -> Result<Value, RpcError> {
        let client = self.client.read().await.clone();
        let target = target(&client, chat_id, reference).await?;
        let pr = target.pr_url.as_deref().and_then(pr_reference);
        let review_target = if let Some(pr) = &pr {
            Some(format!("pr:{}", pr.external_id().to_lowercase()))
        } else {
            let reply = call(&client, methods::LIST_CHAT_DIFF_CHECKOUTS, json!({"chatId":chat_id})).await.ok();
            let candidates = reply.and_then(|value| serde_json::from_value::<mast_proto::ListChatDiffCheckoutsReply>(value).ok());
            candidates.and_then(|reply| reply.candidates.into_iter().find(|candidate| candidate.path == target.path))
                .and_then(|candidate| candidate.repo_slug)
                .map(|slug| format!("branch:{}#{}", slug.to_lowercase(), target.head_branch))
        };
        let state = match &review_target {
            Some(key) => call(&client, methods::GET_DIFF_REVIEW_STATE, json!({"target":key,"readOnly":true})).await.ok().and_then(|v|v.get("state").cloned()).filter(|v|!v.is_null()),
            None => None,
        };
        let reviewed_head = state.as_ref().and_then(|v|v.get("reviewedHead")).and_then(Value::as_str);
        if since && reviewed_head.is_none() { return Err(RpcError::Failed("No previous reviewed head is available".into())); }
        let mut params = json!({"cwd":target.path,"checkoutId":target.checkout_id,"mode":if since {"since"} else {"range"},"baseRef":target.base_ref,"headRef":target.head_ref});
        if let Some(head) = reviewed_head.filter(|_| since) { params["commitSha"] = json!(head); }
        let mut diff = call(&client, methods::GET_CHECKOUT_DIFF, params).await?;
        // File lists stay small; file contents are loaded separately.
        if !since && let Some(object) = diff.as_object_mut() { object.remove("patch"); }
        let (status, threads, drafts) = if let Some(pr) = pr {
            let params = json!({"owner":pr.owner,"repo":pr.repo,"number":pr.number,"forceRefresh":false});
            let status = call(&client, methods::PR_STATUS, params.clone()).await.ok();
            let threads = call(&client, methods::GET_REVIEW_THREADS, params).await.ok();
            let drafts = match review_target { Some(key) => call(&client, methods::GET_REVIEW_DRAFTS, json!({"target":key})).await.ok(), None => None };
            (status, threads, drafts)
        } else { (None,None,None) };
        Ok(json!({"target":target,"diff":diff,"state":state,"pr":status,"threads":threads,"drafts":drafts,"since":since}))
    }

    pub async fn review_file(&self, chat_id: &str, reference: &str, path: &str, checksum: &str) -> Result<Value, RpcError> {
        let client = self.client.read().await.clone();
        let target = target(&client, chat_id, reference).await?;
        call(&client, methods::GET_CHECKOUT_FILE_DIFF_TEXT, json!({"cwd":target.path,"checkoutId":target.checkout_id,"mode":"range","baseRef":target.base_ref,"headRef":target.head_ref,"path":path,"diffChecksum":checksum})).await
    }

    /// Save a local PR draft; publishing reviews is restricted to Mast's in-process transport.
    pub async fn add_review_draft(&self, chat_id: &str, reference: &str, path: &str, checksum: &str, line: u32, side: &str, body: &str) -> Result<Value, String> {
        if line == 0 || !matches!(side, "left" | "right") || body.trim().is_empty() || body.chars().count() > 10000 {
            return Err("A line, side and comment of at most 10000 characters are required.".into());
        }
        let mut policy = self.policy.lock().await;
        policy.require_writable().map_err(str::to_owned)?;
        let directory = policy.directory().ok_or("Write policy storage is unavailable.")?.to_owned();
        let _lock = tokio::task::spawn_blocking(move || super::actions::WritePolicy::lock_directory(&directory)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        let client = self.client.read().await.clone();
        let target = target(&client, chat_id, reference).await.map_err(|e| e.to_string())?;
        let pr = target.pr_url.as_deref().and_then(pr_reference).ok_or("Draft comments require a bound pull request.")?;
        let key = format!("pr:{}", pr.external_id().to_lowercase());
        let file = call(&client, methods::GET_CHECKOUT_FILE_DIFF_TEXT, json!({"cwd":target.path,"checkoutId":target.checkout_id,"mode":"range","baseRef":target.base_ref,"headRef":target.head_ref,"path":path,"diffChecksum":checksum})).await.map_err(|e| e.to_string())?;
        if file["stale"] == true || file["binary"] == true || file["truncated"] == true { return Err("The file changed or its content is unavailable. Refresh the review.".into()); }
        let text = file.get(if side == "left" {"oldText"} else {"newText"}).and_then(Value::as_str).ok_or("The selected side is unavailable.")?;
        if text.lines().nth((line - 1) as usize).is_none() { return Err("The selected line is unavailable.".into()); }
        let before = call(&client, methods::GET_REVIEW_DRAFTS, json!({"target":key})).await.map_err(|e|e.to_string())?;
        let mut drafts = before.as_array().cloned().ok_or("Invalid review drafts response.")?;
        let operation = mast_proto::derive_id(&format!("{key}\n{checksum}\n{path}\n{side}\n{line}\n{}",body.trim()), "review-draft");
        if drafts.iter().any(|draft| draft["id"] == operation) { return Ok(json!({"status":"saved"})); }
        drafts.push(json!({"id":operation,"target":key,"anchor":{"file":path,"side":side,"startLine":line,"endLine":line},"body":body.trim(),"source":"user","createdAt":super::recent::now()}));
        policy.audit(&json!({"event":"reviewDraftAttempt","operationId":operation,"target":key})).map_err(|e|e.to_string())?;
        policy.require_writable().map_err(str::to_owned)?;
        client.call(methods::SET_REVIEW_DRAFTS, json!({"target":key,"before":before,"drafts":drafts})).await.map_err(|e|e.to_string())?;
        let saved = call(&client, methods::GET_REVIEW_DRAFTS, json!({"target":key})).await.map_err(|e|format!("Draft may have been saved, but could not be verified: {e}"))?;
        if !saved.as_array().is_some_and(|drafts| drafts.iter().any(|draft| draft["id"] == operation)) { return Err("The engine did not confirm the draft. Refresh and try again.".into()); }
        policy.audit(&json!({"event":"reviewDraftSaved","operationId":operation,"target":key})).map_err(|e|e.to_string())?;
        Ok(json!({"status":"saved"}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use mast_rpc::{RpcReply, RpcService};
    use std::sync::Arc;
    use futures::StreamExt;

    struct FakeEngine;
    #[async_trait]
    impl RpcService for FakeEngine {
        async fn handle(&self, method: &str, params: Value) -> Result<RpcReply, RpcError> {
            assert_eq!(method, methods::ARTIFACT_CONTENT);
            assert_eq!(params["artifactId"], "artifact-example");
            Ok(RpcReply::Value(json!({"artifactId":"artifact-example","kind":"markdown","content":"Example"})))
        }
    }

    #[tokio::test]
    async fn reads_artifact_content_from_engine() {
        let client = mast_rpc::memory_client(Arc::new(FakeEngine));
        let result = call(&client, methods::ARTIFACT_CONTENT, json!({"artifactId":"artifact-example"})).await.unwrap();
        assert_eq!(result["content"], "Example");
    }

    struct TargetEngine;
    #[async_trait]
    impl RpcService for TargetEngine {
        async fn handle(&self, method: &str, _: Value) -> Result<RpcReply, RpcError> {
            assert_eq!(method, methods::WATCH_CHAT_DIFF_TARGETS);
            let frame = json!([{"chatId":"chat-example","targets":[],"refTargets":[{
                "id":"range-example","kind":"pr","label":"PR #1","path":"/example",
                "checkoutId":"checkout-example","repoName":"example","headBranch":"feature",
                "headRef":"refs/heads/feature","baseBranch":"main","baseRef":"refs/heads/main",
                "prUrl":"https://github.com/example/repo/pull/1","selected":true
            }]}]);
            Ok(RpcReply::Stream(futures::stream::iter(vec![frame]).boxed()))
        }
    }

    #[tokio::test]
    async fn resolves_only_the_requested_bound_reference() {
        let client = mast_rpc::memory_client(Arc::new(TargetEngine));
        let found = target(&client, "chat-example", "https://github.com/example/repo/pull/1").await.unwrap();
        assert_eq!(found.base_ref, "refs/heads/main");
        assert!(target(&client, "chat-example", "unrelated").await.is_err());
        assert!(target(&client, "other-chat", "feature").await.is_err());
    }

    #[test]
    fn accepts_only_canonical_github_pr_urls() {
        assert_eq!(pr_reference("https://github.com/example/repo/pull/1").unwrap().number, 1);
        assert!(pr_reference("https://example.com/example/repo/pull/1").is_none());
        assert!(pr_reference("https://github.com/example/repo/pull/0").is_none());
    }

    struct DraftEngine { writes: std::sync::atomic::AtomicUsize, drafts: std::sync::Mutex<Value> }
    #[async_trait]
    impl RpcService for DraftEngine {
        async fn handle(&self, method: &str, params: Value) -> Result<RpcReply, RpcError> {
            let stream = |frame| Ok(RpcReply::Stream(futures::stream::iter(vec![frame]).chain(futures::stream::pending()).boxed()));
            match method {
                methods::WATCH_SPACES | methods::WATCH_CHATS | methods::WATCH_SESSIONS => stream(json!([])),
                methods::WATCH_CHAT_DIFF_TARGETS => stream(json!([{"chatId":"chat-example","targets":[],"refTargets":[{"id":"range-example","kind":"pr","label":"PR #1","path":"/example","checkoutId":"checkout-example","repoName":"example","headBranch":"feature","headRef":"refs/heads/feature","baseBranch":"main","baseRef":"refs/heads/main","prUrl":"https://github.com/example/repo/pull/1","selected":true}]}])),
                methods::GET_CHECKOUT_FILE_DIFF_TEXT => Ok(RpcReply::Value(json!({"stale":false,"binary":false,"truncated":false,"newText":"line one\n"}))),
                methods::GET_REVIEW_DRAFTS => Ok(RpcReply::Value(self.drafts.lock().unwrap().clone())),
                methods::SET_REVIEW_DRAFTS => {self.writes.fetch_add(1,std::sync::atomic::Ordering::SeqCst); *self.drafts.lock().unwrap() = params["drafts"].clone(); Ok(RpcReply::Value(json!(true)))},
                _ => Err(RpcError::UnknownMethod(method.into())),
            }
        }
    }

    #[tokio::test]
    async fn draft_write_obeys_read_only_policy() {
        let fake = Arc::new(DraftEngine { writes: std::sync::atomic::AtomicUsize::new(0), drafts: std::sync::Mutex::new(json!([])) });
        let directory = tempfile::tempdir().unwrap();
        let bridge = Bridge::start_with_directory(Arc::new(mast_rpc::memory_client(fake.clone())), "ws://127.0.0.1:1".into(), directory.path().to_owned()).await.unwrap();
        let reference = "https://github.com/example/repo/pull/1";
        assert!(bridge.add_review_draft("chat-example",reference,"file.rs","checksum",1,"right","Comment").await.is_err());
        assert_eq!(fake.writes.load(std::sync::atomic::Ordering::SeqCst), 0);
        bridge.set_read_only(false).await.unwrap();
        assert!(bridge.add_review_draft("chat-example",reference,"file.rs","checksum",1,"right","Comment").await.is_ok());
        assert_eq!(fake.writes.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(bridge.add_review_draft("chat-example",reference,"file.rs","checksum",1,"right","Comment").await.is_ok());
        assert_eq!(fake.writes.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
