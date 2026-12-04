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
        if let Some(object) = diff.as_object_mut() { object.remove("patch"); }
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
}
