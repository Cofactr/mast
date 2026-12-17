//! Guarded mutations for Mast Next's own tickets and chats.
use std::{future::Future, pin::Pin, sync::Arc};
use axum::{extract::State, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::post, Json, Router};
use mast_next_core::{ChatConfig, LastStartConfig, ReviewDraft, Ticket, TicketDependency, TicketStatus};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ts_rs::TS;
use crate::next_bridge::{CommandError, GuardError, NextBridge};

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ItemCommand {
    #[serde(rename_all = "camelCase")]
    SetLastStartConfig { project_id: String, config: LastStartConfig, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetReviewDraft { review_id: String, draft: ReviewDraft, delete: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetTicketStatus { ticket_id: String, status: TicketStatus, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RenameTicket { ticket_id: String, title: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetTicketChatConfig { ticket_id: String, config: Option<ChatConfig>, operation_id: String },
    #[serde(rename_all = "camelCase")]
    AddTicket { ticket: Ticket, dependencies: Vec<TicketDependency>, operation_id: String },
    #[serde(rename_all = "camelCase")]
    ArchiveChat { chat_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RenameChat { chat_id: String, name: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RestoreArchivedChat { chat_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteChat { chat_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RestoreDeletedChat { chat_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetTicketArchived { ticket_id: String, archived: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteTicket { ticket_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RestoreTicket { ticket_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetWorkflowArchived { id: String, archived: bool, version: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteWorkflow { id: String, version: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RestoreWorkflow { id: String, version: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RenameProject { project_id: String, name: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    SetProjectArchived { project_id: String, archived: bool, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DuplicateProject { project_id: String, duplicate_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteProject { project_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    RestoreProject { project_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteProjectSnapshot { project_id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    DeleteSnapshot { kind: String, id: String, operation_id: String },
    #[serde(rename_all = "camelCase")]
    EmptyDeletedProjects { operation_id: String },
}
impl ItemCommand {
    fn operation_id(&self) -> &str {
        match self { Self::SetLastStartConfig { operation_id, .. } | Self::SetReviewDraft { operation_id, .. } | Self::SetTicketStatus { operation_id, .. } | Self::RenameTicket { operation_id, .. } | Self::SetTicketChatConfig { operation_id, .. } | Self::AddTicket { operation_id, .. } | Self::ArchiveChat { operation_id, .. } | Self::RenameChat { operation_id, .. } | Self::RestoreArchivedChat { operation_id, .. } | Self::DeleteChat { operation_id, .. } | Self::RestoreDeletedChat { operation_id, .. } | Self::SetTicketArchived { operation_id, .. } | Self::DeleteTicket { operation_id, .. } | Self::RestoreTicket { operation_id, .. } | Self::SetWorkflowArchived { operation_id, .. } | Self::DeleteWorkflow { operation_id, .. } | Self::RestoreWorkflow { operation_id, .. } | Self::DuplicateProject { operation_id, .. } | Self::SetProjectArchived { operation_id, .. } | Self::RenameProject { operation_id, .. } | Self::DeleteProject { operation_id, .. } | Self::RestoreProject { operation_id, .. } | Self::DeleteProjectSnapshot { operation_id, .. } | Self::DeleteSnapshot { operation_id, .. } | Self::EmptyDeletedProjects { operation_id } => operation_id }
    }
}

pub async fn execute(bridge: &NextBridge, command: ItemCommand) -> Result<serde_json::Value, CommandError> {
    let operation_id = command.operation_id().to_owned();
    let dangerous = matches!(command, ItemCommand::ArchiveChat { .. } | ItemCommand::DeleteChat { .. } | ItemCommand::DeleteWorkflow { .. } | ItemCommand::DeleteTicket { .. } | ItemCommand::DeleteProject { .. } | ItemCommand::DeleteProjectSnapshot { .. } | ItemCommand::DeleteSnapshot { .. } | ItemCommand::EmptyDeletedProjects { .. });
    let payload = serde_json::to_vec(&command).map_err(|error| CommandError { code: "failed", message: error.to_string() })?;
    let label = match &command {
        ItemCommand::DeleteProject { project_id, .. } => format!("deleteProject:{project_id}"),
        ItemCommand::DuplicateProject { project_id, .. } => format!("duplicateProject:{project_id}"),
        ItemCommand::SetProjectArchived { project_id, archived, .. } => format!("{}Project:{project_id}", if *archived { "archive" } else { "unarchive" }),
        ItemCommand::RenameProject { project_id, .. } => format!("renameProject:{project_id}"),
        ItemCommand::RestoreProject { project_id, .. } => format!("restoreProject:{project_id}"),
        ItemCommand::SetTicketArchived { ticket_id, archived, .. } => format!("{}Ticket:{ticket_id}", if *archived { "archive" } else { "unarchive" }),
        ItemCommand::DeleteTicket { ticket_id, .. } => format!("deleteTicket:{ticket_id}"),
        ItemCommand::RestoreTicket { ticket_id, .. } => format!("restoreTicket:{ticket_id}"),
        ItemCommand::RenameTicket { ticket_id, .. } => format!("renameTicket:{ticket_id}"),
        ItemCommand::ArchiveChat { chat_id, .. } => format!("archiveChat:{chat_id}"),
        ItemCommand::RenameChat { chat_id, .. } => format!("renameChat:{chat_id}"),
        ItemCommand::RestoreArchivedChat { chat_id, .. } => format!("restoreArchivedChat:{chat_id}"),
        ItemCommand::DeleteChat { chat_id, .. } => format!("deleteChat:{chat_id}"),
        ItemCommand::RestoreDeletedChat { chat_id, .. } => format!("restoreDeletedChat:{chat_id}"),
        ItemCommand::SetWorkflowArchived { id, archived, version, .. } => format!("{}{}:{id}", if *archived { "archive" } else { "unarchive" }, if *version { "WorkflowVersion" } else { "Workflow" }),
        ItemCommand::DeleteWorkflow { id, version, .. } => format!("delete{}:{id}", if *version { "WorkflowVersion" } else { "Workflow" }),
        ItemCommand::RestoreWorkflow { id, version, .. } => format!("restore{}:{id}", if *version { "WorkflowVersion" } else { "Workflow" }),
        ItemCommand::DeleteProjectSnapshot { project_id, .. } => format!("deleteProjectSnapshot:{project_id}"),
        ItemCommand::DeleteSnapshot { kind, id, .. } => format!("deleteSnapshot:{kind}:{id}"),
        ItemCommand::EmptyDeletedProjects { .. } => "emptyDeletedProjects".into(),
        _ => "item".into(),
    };
    let kind = format!("{label}:{:x}", Sha256::digest(payload));
    bridge.guarded_store(&kind, &operation_id, dangerous, move |context| -> Pin<Box<dyn Future<Output = Result<serde_json::Value, GuardError>> + Send + '_>> {
        Box::pin(async move {
            let mut store = context.store.lock().map_err(|error| GuardError::Definite(error.to_string()))?;
            match command {
                ItemCommand::SetLastStartConfig { project_id, config, operation_id } => store.set_last_start_config(&operation_id, &project_id, config),
                ItemCommand::SetReviewDraft { review_id, draft, delete, operation_id } => store.set_review_draft(&operation_id, &review_id, draft, delete),
                ItemCommand::SetTicketStatus { ticket_id, status, operation_id } => store.set_ticket_status(&operation_id, &ticket_id, status),
                ItemCommand::RenameTicket { ticket_id, title, operation_id } => store.rename_ticket(&operation_id, &ticket_id, &title),
                ItemCommand::SetTicketChatConfig { ticket_id, config, operation_id } => store.set_ticket_chat_config(&operation_id, &ticket_id, config),
                ItemCommand::AddTicket { ticket, dependencies, operation_id } => store.add_ticket(&operation_id, ticket, dependencies),
                ItemCommand::SetWorkflowArchived { id, archived, version, operation_id } => store.set_workflow_archived(&operation_id, &id, archived, version),
                ItemCommand::DeleteWorkflow { id, version, operation_id } => store.delete_workflow(&operation_id, &id, version),
                ItemCommand::RestoreWorkflow { id, version, operation_id } => store.restore_workflow(&operation_id, &id, version),
                ItemCommand::SetTicketArchived { ticket_id, archived, operation_id } => store.set_ticket_archived(&operation_id, &ticket_id, archived),
                ItemCommand::DeleteTicket { ticket_id, operation_id } => store.delete_ticket(&operation_id, &ticket_id),
                ItemCommand::RestoreTicket { ticket_id, operation_id } => store.restore_ticket(&operation_id, &ticket_id),
                ItemCommand::RenameChat { chat_id, name, operation_id } => store.rename_chat(&operation_id, &chat_id, &name),
                ItemCommand::RestoreArchivedChat { chat_id, operation_id } => store.restore_archived_chat(&operation_id, &chat_id),
                ItemCommand::DeleteChat { chat_id, operation_id } => store.delete_chat(&operation_id, &chat_id),
                ItemCommand::RestoreDeletedChat { chat_id, operation_id } => store.restore_deleted_chat(&operation_id, &chat_id),
                ItemCommand::ArchiveChat { chat_id, operation_id } => store.archive_chat(&operation_id, &chat_id),
                ItemCommand::DuplicateProject { project_id, duplicate_id, operation_id } => store.duplicate_project(&operation_id, &project_id, &duplicate_id),
                ItemCommand::SetProjectArchived { project_id, archived, operation_id } => store.set_project_archived(&operation_id, &project_id, archived),
                ItemCommand::RenameProject { project_id, name, operation_id } => store.rename_project(&operation_id, &project_id, &name),
                ItemCommand::DeleteProject { project_id, operation_id } => store.delete_project(&operation_id, &project_id),
                ItemCommand::RestoreProject { project_id, operation_id } => store.restore_project(&operation_id, &project_id),
                ItemCommand::DeleteProjectSnapshot { project_id, operation_id } => store.delete_project_snapshot(&operation_id, &project_id),
                ItemCommand::DeleteSnapshot { kind, id, operation_id } => store.delete_snapshot(&operation_id, &kind, &id),
                ItemCommand::EmptyDeletedProjects { operation_id } => store.empty_deleted_projects(&operation_id),
            }.map_err(|error| GuardError::Definite(error.to_string()))?;
            Ok(serde_json::json!({"status": "done"}))
        })
    }).await
}

#[tauri::command]
pub async fn next_item_action(state: tauri::State<'_, Arc<NextBridge>>, command: ItemCommand) -> Result<serde_json::Value, CommandError> {
    execute(&state, command).await
}
fn origin(headers: &HeaderMap) -> Option<axum::http::HeaderValue> {
    headers.get(header::ORIGIN).filter(|value| *value == "http://127.0.0.1:5180" || *value == "http://127.0.0.1:5182" || *value == "http://127.0.0.1:5184" || crate::extensions::is_fixture_origin(value)).cloned()
}
async fn action(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(command): Json<ItemCommand>) -> Response {
    let Some(origin) = origin(&headers) else { return StatusCode::FORBIDDEN.into_response() };
    let (status, value) = match execute(&bridge, command).await { Ok(value) => (StatusCode::OK, value), Err(error) => (StatusCode::CONFLICT, serde_json::json!(error)) };
    let mut response = (status, Json(value)).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response.headers_mut().insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: HeaderMap) -> Response {
    let Some(origin) = origin(&headers) else { return StatusCode::FORBIDDEN.into_response() };
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response.headers_mut().insert(header::VARY, "Origin".parse().unwrap());
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS, "POST, OPTIONS".parse().unwrap());
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS, "content-type".parse().unwrap());
    response
}
pub fn routes() -> Router<Arc<NextBridge>> { Router::new().route("/next/items/action", post(action).options(preflight)) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::next_bridge::UnavailableRuntime;
    use mast_next_core::{Chat, Project, Store, Workflow, WorkflowVersion};
    use serde_json::json;

    fn seed(path: &std::path::Path) {
        let mut store = Store::open(path).unwrap();
        let project: Project = serde_json::from_value(json!({"id":"p","name":"Project","workflowId":"w"})).unwrap();
        let workflow = Workflow { id:"w".into(), name:"Workflow".into() };
        let version: WorkflowVersion = serde_json::from_value(json!({"id":"v","workflowId":"w","definition":{"version":1,"name":"example","title":"Example","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]},"layout":null})).unwrap();
        store.create_project("create",project,workflow,version).unwrap();
        let ticket: Ticket = serde_json::from_value(json!({"id":"t","projectId":"p","title":"Ticket","nodeId":null,"group":"queued","status":"queued","createdAt":"2026-12-04T00:00:00Z","updatedAt":"2026-12-04T00:00:00Z"})).unwrap();
        store.add_ticket("ticket",ticket,vec![]).unwrap();
        let chat: Chat = serde_json::from_value(json!({"id":"c","projectId":"p","ticketId":null,"role":null,"name":"Chat","harness":null,"model":null,"state":"idle","startedAt":null,"waitingOnAskId":null})).unwrap();
        store.put_chat("chat",chat).unwrap();
    }
    #[tokio::test]
    async fn writes_are_guarded_and_archive_requires_two_presses() {
        let directory = tempfile::tempdir().unwrap(); seed(directory.path());
        let bridge = NextBridge::open(directory.path(), Arc::new(UnavailableRuntime)).unwrap();
        let rename = || ItemCommand::RenameTicket { ticket_id:"t".into(), title:"Renamed".into(), operation_id:"rename".into() };
        assert_eq!(execute(&bridge, rename()).await.unwrap()["status"], "done");
        assert_eq!(execute(&bridge, rename()).await.unwrap()["status"], "done");
        assert_eq!(bridge.project("p").unwrap().tickets[0].title, "Renamed");
        let wrong = ItemCommand::RenameTicket { ticket_id:"t".into(), title:"Different".into(), operation_id:"rename".into() };
        assert!(execute(&bridge, wrong).await.is_err());
        let choice = || ItemCommand::SetTicketChatConfig { ticket_id:"t".into(), config:Some(ChatConfig {harness:Some("codex".into()),model:Some("model-a".into()),..Default::default()}), operation_id:"choice".into() };
        assert_eq!(execute(&bridge, choice()).await.unwrap()["status"], "done");
        assert_eq!(execute(&bridge, choice()).await.unwrap()["status"], "done");
        assert_eq!(bridge.project("p").unwrap().tickets[0].chat_config.as_ref().unwrap().model.as_deref(), Some("model-a"));
        let archive = || ItemCommand::ArchiveChat { chat_id:"c".into(), operation_id:"archive".into() };
        assert_eq!(execute(&bridge, archive()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(bridge.global().unwrap().chats.len(), 1);
        assert_eq!(execute(&bridge, archive()).await.unwrap()["status"], "done");
        assert!(bridge.global().unwrap().chats.is_empty());
        let rename = || ItemCommand::RenameProject { project_id:"p".into(), name:"Renamed project".into(), operation_id:"rename-project".into() };
        assert_eq!(execute(&bridge, rename()).await.unwrap()["status"], "done");
        assert_eq!(bridge.project("p").unwrap().project.name, "Renamed project");
        let delete = || ItemCommand::DeleteProject { project_id:"p".into(), operation_id:"delete-project".into() };
        assert_eq!(execute(&bridge, delete()).await.unwrap()["status"], "confirmationRequired");
        assert!(bridge.project("p").is_ok());
        assert_eq!(execute(&bridge, delete()).await.unwrap()["status"], "done");
        assert!(bridge.project("p").is_err());
        let restore = || ItemCommand::RestoreProject { project_id:"p".into(), operation_id:"restore-project".into() };
        assert_eq!(execute(&bridge, restore()).await.unwrap()["status"], "done");
        assert_eq!(bridge.project("p").unwrap().tickets[0].title, "Renamed");
        let archive_ticket = || ItemCommand::SetTicketArchived { ticket_id:"t".into(), archived:true, operation_id:"archive-ticket".into() };
        assert_eq!(execute(&bridge, archive_ticket()).await.unwrap()["status"], "done");
        let delete_ticket = || ItemCommand::DeleteTicket { ticket_id:"t".into(), operation_id:"delete-ticket".into() };
        assert_eq!(execute(&bridge, delete_ticket()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(execute(&bridge, delete_ticket()).await.unwrap()["status"], "done");
        assert_eq!(execute(&bridge, ItemCommand::RestoreTicket { ticket_id:"t".into(), operation_id:"restore-ticket".into() }).await.unwrap()["status"], "done");
        let delete_chat = || ItemCommand::DeleteChat { chat_id:"c".into(), operation_id:"delete-chat".into() };
        assert_eq!(execute(&bridge, delete_chat()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(execute(&bridge, delete_chat()).await.unwrap()["status"], "done");
        assert_eq!(execute(&bridge, ItemCommand::RestoreDeletedChat { chat_id:"c".into(), operation_id:"restore-chat".into() }).await.unwrap()["status"], "done");
        let log = std::fs::read_to_string(directory.path().join("actions.jsonl")).unwrap();
        assert!(log.contains("deleteProject:"));
        assert!(log.contains("restoreProject:"));
        assert!(log.contains("archiveTicket:t"));
        assert!(log.contains("deleteTicket:t"));
        assert!(log.contains("restoreTicket:t"));
        assert!(log.contains("deleteChat:c"));
        assert!(log.contains("restoreDeletedChat:c"));
    }
    #[tokio::test]
    async fn permanent_deletion_requires_confirmation_and_is_audited() {
        let directory = tempfile::tempdir().unwrap(); seed(directory.path());
        let bridge = NextBridge::open(directory.path(), Arc::new(UnavailableRuntime)).unwrap();
        let delete_ticket = || ItemCommand::DeleteTicket { ticket_id:"t".into(), operation_id:"delete-ticket-permanently".into() };
        execute(&bridge, delete_ticket()).await.unwrap(); execute(&bridge, delete_ticket()).await.unwrap();
        let remove_ticket = || ItemCommand::DeleteSnapshot { kind:"ticket".into(), id:"t".into(), operation_id:"remove-ticket-snapshot".into() };
        assert_eq!(execute(&bridge, remove_ticket()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(bridge.recovery().unwrap().deleted_tickets.len(), 1);
        assert_eq!(execute(&bridge, remove_ticket()).await.unwrap()["status"], "done");
        assert!(bridge.recovery().unwrap().deleted_tickets.is_empty());
        let delete = || ItemCommand::DeleteProject { project_id:"p".into(), operation_id:"delete-project".into() };
        execute(&bridge, delete()).await.unwrap(); execute(&bridge, delete()).await.unwrap();
        let remove = || ItemCommand::DeleteProjectSnapshot { project_id:"p".into(), operation_id:"remove-snapshot".into() };
        assert_eq!(execute(&bridge, remove()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(bridge.recovery().unwrap().deleted_projects.len(), 1);
        assert_eq!(execute(&bridge, remove()).await.unwrap()["status"], "done");
        assert!(bridge.recovery().unwrap().deleted_projects.is_empty());
        let empty = || ItemCommand::EmptyDeletedProjects { operation_id:"empty-snapshots".into() };
        assert_eq!(execute(&bridge, empty()).await.unwrap()["status"], "confirmationRequired");
        assert_eq!(execute(&bridge, empty()).await.unwrap()["status"], "done");
        let log = std::fs::read_to_string(directory.path().join("actions.jsonl")).unwrap();
        assert!(log.contains("deleteProjectSnapshot:")); assert!(log.contains("deleteSnapshot:ticket:t")); assert!(log.contains("emptyDeletedProjects:"));
    }
    #[test]
    fn item_commands_reject_unclassified_or_extra_fields() {
        assert!(serde_json::from_value::<ItemCommand>(json!({"type":"deleteEverything","operationId":"op"})).is_err());
        assert!(serde_json::from_value::<ItemCommand>(json!({"type":"archiveChat","chatId":"c","operationId":"op","extra":true})).is_err());
    }
    #[test]
    #[ignore = "explicit TypeScript generation"]
    fn export_item_types() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/api/generated/bridge/items.ts");
        std::fs::write(path, format!("// Generated by cargo run --example export_item_types. Do not edit.\nimport type {{ Ticket }} from '../Ticket';\nimport type {{ TicketStatus }} from '../TicketStatus';\nimport type {{ TicketDependency }} from '../TicketDependency';\n\nexport {}\n", ItemCommand::decl())).unwrap();
    }
}
