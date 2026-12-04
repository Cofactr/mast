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
