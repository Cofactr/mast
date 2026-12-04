//! Search requests sent to the embedded engine for a resolved checkout.
use mast_rpc::{methods, RpcClient};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use crate::runtime::RuntimeError;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag="kind", rename_all="camelCase", rename_all_fields="camelCase")]
pub enum SearchKind {
    Files { query: String },
    Content { query: String, #[serde(default)] case_sensitive: bool, #[serde(default)] whole_word: bool, #[serde(default)] regex: bool, #[serde(default)] include: Vec<String>, #[serde(default)] exclude: Vec<String>, changed_files: Option<Vec<String>> },
    Symbols { query: String },
    History { query: String, #[serde(default)] cursor: usize },
}

pub async fn search(client: &RpcClient, chat_id: &str, checkout: &str, kind: SearchKind) -> Result<mpsc::Receiver<Value>, RuntimeError> {
    let query = match &kind { SearchKind::Files {query} | SearchKind::Content {query,..} | SearchKind::Symbols {query} | SearchKind::History {query,..} => query.trim() };
    if query.chars().count() > 256 { return Err(RuntimeError::Engine("Query must not exceed 256 characters".into())); }
    if let SearchKind::Content {include,exclude,..} = &kind { if include.len()+exclude.len()>100 { return Err(RuntimeError::Engine("Too many search globs".into())); } }
    let mut params=json!({"chatId":chat_id,"checkoutPath":checkout});
    let (method, streaming)=match kind {
        SearchKind::Files {query} => {params["query"]=json!(query.trim());params["includeIgnored"]=json!(false);params["limit"]=json!(200);(methods::SEARCH_WORKSPACE_FILES,false)},
        SearchKind::Symbols {query} => {params["query"]=json!(query.trim());params["limit"]=json!(200);params["exactName"]=json!(false);params["kinds"]=json!(["function","method","type","constant","test"]);params["sourcePath"]=Value::Null;(methods::QUERY_WORKSPACE_SYMBOLS,false)},
        SearchKind::History {query,cursor} => {params=json!({"cwd":checkout,"query":query.trim(),"cursor":cursor,"limit":100});(methods::SEARCH_GIT_HISTORY,false)},
        SearchKind::Content {query,case_sensitive,whole_word,regex,include,exclude,changed_files} => {params["query"]=json!(query.trim());params["caseSensitive"]=json!(case_sensitive);params["wholeWord"]=json!(whole_word);params["regex"]=json!(regex);params["include"]=json!(include);params["exclude"]=json!(exclude);params["changedFiles"]=json!(changed_files);(methods::SEARCH_WORKSPACE_CONTENT,true)},
    };
    if streaming { client.subscribe(method,params).await.map_err(|e|RuntimeError::Engine(e.to_string())) }
    else { let frame=client.call(method,params).await.map_err(|e|RuntimeError::Engine(e.to_string()))?;let (tx,rx)=mpsc::channel(1);let _=tx.send(frame).await;Ok(rx) }
}
