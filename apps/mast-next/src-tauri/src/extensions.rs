//! Registration point for independently owned bridge modules.
use std::{collections::HashMap,sync::Arc};
use crate::next_bridge::NextBridge;

fn matches_fixture_origin(value:&str,scenario:Option<&str>,configured:Option<&str>)->bool {
    if !matches!(scenario,Some("cofactr"|"workflow")) || configured!=Some(value) {return false}
    let Ok(uri)=value.parse::<axum::http::Uri>() else{return false};
    uri.scheme_str()==Some("http") && uri.host()==Some("127.0.0.1") && uri.port_u16().is_some_and(|port|value==format!("http://127.0.0.1:{port}"))
}
/// Permit the explicitly configured loopback origin only on the isolated fixture bridge.
pub fn is_fixture_origin(value:&axum::http::HeaderValue)->bool {
    let scenario=std::env::var("MAST_NEXT_FIXTURE_SCENARIO").ok();
    let configured=std::env::var("MAST_NEXT_TEST_VITE").ok();
    value.to_str().is_ok_and(|value|matches_fixture_origin(value,scenario.as_deref(),configured.as_deref()))
}
#[path = "bridge/workflows_next.rs"]
pub mod workflows_next;
#[path = "bridge/folders.rs"]
pub mod folders;
#[path = "bridge/projects.rs"]
pub mod projects;
#[path = "bridge/items.rs"]
pub mod items;
#[path = "bridge/review_post.rs"]
pub mod review_post;
#[path = "bridge/ticket_diff.rs"]
pub mod ticket_diff;
#[path = "bridge/transcripts.rs"]
pub mod transcripts;

type Handler<R> = Arc<dyn Fn(tauri::ipc::Invoke<R>)->bool + Send + Sync>;

pub struct CommandRegistry<R:tauri::Runtime> {handlers:HashMap<&'static str,Handler<R>>}
impl<R:tauri::Runtime> CommandRegistry<R> {
    pub fn new()->Self {Self {handlers:HashMap::new()}}
    /// A module registers its Tauri command names and its generated handler.
    pub fn register<F>(&mut self,names:&[&'static str],handler:F) where F:Fn(tauri::ipc::Invoke<R>)->bool+Send+Sync+'static {
        let handler:Handler<R>=Arc::new(handler);
        for name in names {assert!(self.handlers.insert(name,handler.clone()).is_none(),"duplicate extension command");}
    }
    pub fn contains(&self,name:&str)->bool {self.handlers.contains_key(name)}
    pub fn invoke(&self,invoke:tauri::ipc::Invoke<R>)->bool {
        match self.handlers.get(invoke.message.command()) {Some(handler)=>handler(invoke),None=>false}
    }
}
impl<R:tauri::Runtime> Default for CommandRegistry<R> {fn default()->Self {Self::new()}}

/// Each extension adds one registration call here, next to its own module.
pub fn commands<R:tauri::Runtime>()->CommandRegistry<R> {let mut registry=CommandRegistry::new(); crate::import::register(&mut registry); crate::next_bridge::search_next::register(&mut registry); registry.register(&["next_inspect_workflow","next_workflow_library","next_project_workflow","next_preview_workflow","next_workflow_action","next_choose_project_folder","next_set_project_folder"],tauri::generate_handler![workflows_next::next_inspect_workflow,workflows_next::next_workflow_library,workflows_next::next_project_workflow,workflows_next::next_preview_workflow,workflows_next::next_workflow_action,workflows_next::next_choose_project_folder,workflows_next::next_set_project_folder]); registry.register(&["next_search_folders"],tauri::generate_handler![folders::next_search_folders]); registry.register(&["next_create_project"],tauri::generate_handler![projects::next_create_project]); registry.register(&["next_item_action"],tauri::generate_handler![items::next_item_action]); registry.register(&["next_ticket_diff"],tauri::generate_handler![ticket_diff::next_ticket_diff]); registry.register(&["next_post_review"],tauri::generate_handler![review_post::next_post_review]); registry.register(&["next_watch_transcript","next_stop_transcript","next_read_attachment"],tauri::generate_handler![transcripts::next_watch_transcript,transcripts::next_stop_transcript,transcripts::next_read_attachment]); registry}

/// Each extension merges its own Axum router here before bridge state is bound.
pub fn routes()->axum::Router<Arc<NextBridge>> {axum::Router::new().merge(crate::import::routes()).merge(crate::next_bridge::search_next::routes()).merge(folders::routes()).merge(projects::routes()).merge(items::routes()).merge(transcripts::routes()).merge(ticket_diff::routes()).merge(workflows_next::routes())}

/// Apply only to JSON routes accepting the composer's four image uploads.
pub fn attachment_body_limit()->axum::extract::DefaultBodyLimit {
    axum::extract::DefaultBodyLimit::max(130 * 1024 * 1024)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post,Json};
    use tokio::io::{AsyncReadExt,AsyncWriteExt};

    #[test]
    fn fixture_origin_requires_the_exact_configured_loopback_origin() {
        assert!(matches_fixture_origin("http://127.0.0.1:5230",Some("cofactr"),Some("http://127.0.0.1:5230")));
        assert!(matches_fixture_origin("http://127.0.0.1:5230",Some("workflow"),Some("http://127.0.0.1:5230")));
        assert!(!matches_fixture_origin("http://127.0.0.1:5230",None,Some("http://127.0.0.1:5230")));
        assert!(!matches_fixture_origin("http://localhost:5230",Some("cofactr"),Some("http://localhost:5230")));
        assert!(!matches_fixture_origin("http://127.0.0.1:5231",Some("cofactr"),Some("http://127.0.0.1:5230")));
    }

    #[tokio::test]
    async fn attachment_limit_is_scoped_to_its_route() {
        async fn accept(Json(_):Json<String>)->axum::http::StatusCode {axum::http::StatusCode::OK}
        let app=axum::Router::new().route("/command",post(accept).layer(attachment_body_limit())).route("/other",post(accept));
        let listener=tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).await.unwrap();let address=listener.local_addr().unwrap();
        let server=tokio::spawn(async move {axum::serve(listener,app).await.unwrap()});
        let body=format!("\"{}\"","a".repeat(2*1024*1024));
        for (path,status) in [("/command","200"),("/other","413")] {
            let mut stream=tokio::net::TcpStream::connect(address).await.unwrap();
            let headers=format!("POST {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
            stream.write_all(headers.as_bytes()).await.unwrap();stream.write_all(body.as_bytes()).await.unwrap();
            let mut response=Vec::new();tokio::time::timeout(std::time::Duration::from_secs(10),stream.read_to_end(&mut response)).await.unwrap().unwrap();
            assert!(String::from_utf8_lossy(&response).starts_with(&format!("HTTP/1.1 {status}")));
        }
        server.abort();
    }
}
