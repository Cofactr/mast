//! Registration point for independently owned bridge modules.
use std::{collections::HashMap,sync::Arc};
use crate::next_bridge::NextBridge;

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
pub fn commands<R:tauri::Runtime>()->CommandRegistry<R> {let mut registry=CommandRegistry::new();crate::next_bridge::search_next::register(&mut registry);registry}

/// Each extension merges its own Axum router here before bridge state is bound.
pub fn routes()->axum::Router<Arc<NextBridge>> {axum::Router::new().merge(crate::next_bridge::search_next::routes())}

/// Apply only to JSON routes accepting the composer's four image uploads.
pub fn attachment_body_limit()->axum::extract::DefaultBodyLimit {
    axum::extract::DefaultBodyLimit::max(130 * 1024 * 1024)
}
