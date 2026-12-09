//! Runtime adapter for Mast Next.

pub mod embedded;
pub mod runtime;
pub mod search;
#[cfg(unix)] pub mod process;
mod attachments;

#[cfg(test)]
mod tests {
    use mast_doc::SessionCommandPayload;
    use mast_engine::{EngineCore, HarnessRegistry};
    use mast_harness::mock::MockHarness;
    use mast_proto::{AgentEvent, DoneStatus, HarnessId, RunRequest, SandboxLevel};
    use std::{sync::Arc, time::Duration};

    #[tokio::test]
    async fn projectless_chat_runs_and_reports_completion() {
        let directory = tempfile::tempdir().unwrap();
        let registry = HarnessRegistry::new();
        registry.register(Arc::new(MockHarness {
            script: vec![AgentEvent::Done {
                status: DoneStatus::Completed,
                result: Some("complete".into()),
                error: None,
                session_id: None,
            }],
        }));
        let core =
            EngineCore::assemble(directory.path(), Arc::new(registry), HarnessId::Mock, None)
                .unwrap();
        core.workspace
            .create_chat(
                "probe",
                None,
                Some(&core.device_id),
                None,
                Some(directory.path().to_string_lossy().into()),
            )
            .unwrap();
        let (_, mut events) = core.sessions.subscribe("probe", 0).unwrap();
        let client = mast_rpc::memory_client(core.rpc_service());
        let request = RunRequest {
            prompt: "probe".into(),
            harness: None,
            model: None,
            reasoning: None,
            model_options: Default::default(),
            cwd: directory.path().to_string_lossy().into(),
            sandbox: SandboxLevel::WorkspaceWrite,
            auto_approve: false,
            attachments: vec![],
            worktree: None,
            resume: None,
            instructions: None,
        };
        let command = SessionCommandPayload::Run {
            request,
            message_id: "message".into(),
        };
        client
            .call(
                mast_rpc::methods::QUEUE_COMMAND,
                serde_json::json!({"chatId":"probe", "command":command}),
            )
            .await
            .unwrap();
        let event = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let event = events.recv().await.unwrap();
                if matches!(event.event, AgentEvent::Done { .. }) {
                    break event.event;
                }
            }
        })
        .await
        .unwrap();
        assert!(
            matches!(event, AgentEvent::Done { status: DoneStatus::Completed, result: Some(ref result), .. } if result == "complete")
        );
    }

    #[tokio::test]
    async fn projectless_chat_survives_repair_and_in_process_allows_human_calls() {
        let directory = tempfile::tempdir().unwrap();
        let core = EngineCore::assemble(
            directory.path(),
            Arc::new(HarnessRegistry::new()),
            HarnessId::Mock,
            None,
        )
        .unwrap();
        core.workspace
            .create_chat("probe", None, Some(&core.device_id), None, None)
            .unwrap();
        core.workspace
            .create_space(
                "space",
                &core.device_id,
                directory.path().to_str().unwrap(),
                None,
                false,
            )
            .unwrap();
        let client = mast_rpc::memory_client(core.rpc_service());
        client
            .call(
                mast_rpc::methods::SET_FRICTION_READ_GRANT,
                serde_json::json!({"spaceId":"space", "enabled":true}),
            )
            .await
            .unwrap();
        assert!(core.workspace.registry_synced());
        tokio::task::yield_now().await;
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(121)).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert!(core.workspace.chat("probe").unwrap().is_some());
    }
}
