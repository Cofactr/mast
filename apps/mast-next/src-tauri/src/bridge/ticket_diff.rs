//! On-demand, bounded diffs for ticket checkouts.
use crate::next_bridge::NextBridge;
use axum::{extract::{Path, State}, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::get, Json, Router};
use mast_next_core::{DiffFile, DiffLine, DiffLineKind};
use serde::Serialize;
use std::{collections::VecDeque, io::Read, path::Path as FilePath, process::Stdio, sync::{Arc, Mutex}};

const MAX_BYTES: u64 = 2_000_000;
const MAX_FILES: usize = 100;
const MAX_LINES: usize = 10_000;
const CACHE_SIZE: usize = 16;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketDiff { pub files: Vec<DiffFile>, pub truncated: bool }
#[derive(Default)]
pub struct DiffCache(Mutex<VecDeque<((String, String, String), TicketDiff)>>);

fn git(path: &FilePath, args: &[&str], limit: u64) -> Result<(Vec<u8>, bool), String> {
    let mut child = mast_harness::git_command().current_dir(path).args(args).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    child.stdout.take().ok_or("git stdout unavailable")?.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let truncated = bytes.len() as u64 > limit;
    if truncated { child.kill().map_err(|e| e.to_string())?; bytes.truncate(limit as usize); }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !truncated && !status.success() { return Err("Could not read checkout diff".into()); }
    Ok((bytes, truncated))
}
impl DiffCache {
    fn read(&self, path: &str, base: &str) -> Result<TicketDiff, String> {
        if base.len() < 40 || !base.bytes().all(|c| c.is_ascii_hexdigit()) { return Err("Invalid checkout base".into()); }
        let path_ref = FilePath::new(path);
        let (head, _) = git(path_ref, &["rev-parse", "--verify", "HEAD"], 128)?;
        let head = String::from_utf8(head).map_err(|e| e.to_string())?.trim().to_owned();
        let key = (path.to_owned(), base.to_owned(), head.clone());
        let mut cache = self.0.lock().map_err(|e| e.to_string())?;
        if let Some(index) = cache.iter().position(|(entry, _)| *entry == key) {
            let entry = cache.remove(index).unwrap(); let result = entry.1.clone(); cache.push_back(entry); return Ok(result);
        }
        let range = format!("{base}...{head}");
        let (bytes, mut truncated) = git(path_ref, &["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-color", "--no-renames", &range, "--"], MAX_BYTES)?;
        let text = String::from_utf8_lossy(&bytes);
        let mut files: Vec<DiffFile> = Vec::new(); let mut count = 0;
        for line in text.lines() {
            if let Some(header) = line.strip_prefix("diff --git a/") {
                if files.len() == MAX_FILES { truncated = true; break; }
                let Some((path, _)) = header.split_once(" b/") else { continue };
                files.push(DiffFile { path: path.into(), additions: 0, deletions: 0, lines: Vec::new() });
            } else if let Some(file) = files.last_mut() {
                let kind = if line.starts_with("@@") { Some(DiffLineKind::Hunk) } else if line.starts_with('+') && !line.starts_with("+++") { file.additions += 1; Some(DiffLineKind::Addition) } else if line.starts_with('-') && !line.starts_with("---") { file.deletions += 1; Some(DiffLineKind::Deletion) } else if line.starts_with(' ') { Some(DiffLineKind::Context) } else { None };
                if let Some(kind) = kind { if count == MAX_LINES { truncated = true; break; } count += 1; file.lines.push(DiffLine { kind, text: line.into(), note: None }); }
            }
        }
        let result = TicketDiff { files, truncated }; cache.push_back((key, result.clone()));
        if cache.len() > CACHE_SIZE { cache.pop_front(); } Ok(result)
    }
}
fn execute(bridge: &NextBridge, project: &str, ask_id: &str) -> Result<TicketDiff, String> {
    let snapshot = bridge.project(project)?;
    let ask = snapshot.asks.iter().find(|ask| ask.id == ask_id).ok_or("Review ask not found")?;
    let checkout = ask.run_id.as_deref().and_then(|id| snapshot.runs.iter().find(|run| run.id == id)).and_then(|run| run.checkout.as_ref());
    match checkout { Some(checkout) => match checkout.base_commit.as_deref() { Some(base) => bridge.diff_cache.read(&checkout.path, base), None => Ok(TicketDiff { files: vec![], truncated: false }) }, None => Ok(TicketDiff { files: vec![], truncated: false }) }
}
#[tauri::command]
pub async fn next_ticket_diff(state: tauri::State<'_, Arc<NextBridge>>, project_id: String, ask_id: String) -> Result<TicketDiff, String> {
    let bridge = state.inner().clone(); tokio::task::spawn_blocking(move || execute(&bridge, &project_id, &ask_id)).await.map_err(|e| e.to_string())?
}
async fn route(State(bridge): State<Arc<NextBridge>>, Path((project, ask)): Path<(String, String)>, headers: HeaderMap) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|v| crate::extensions::is_fixture_origin(v) || *v == "http://127.0.0.1:5180" || *v == "http://127.0.0.1:5182").cloned() else { return StatusCode::FORBIDDEN.into_response() };
    let result = tokio::task::spawn_blocking(move || execute(&bridge, &project, &ask)).await;
    let mut response = match result { Ok(Ok(value)) => Json(value).into_response(), _ => StatusCode::CONFLICT.into_response() };
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin); response
}
pub fn routes() -> Router<Arc<NextBridge>> { Router::new().route("/next/projects/{project}/asks/{ask}/diff", get(route)) }

#[cfg(test)]
mod tests {
    use super::*;
    fn run(path: &FilePath, args: &[&str]) -> String {
        let output = mast_harness::git_command().current_dir(path).args(args).env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_AUTHOR_NAME", "Fixture").env("GIT_AUTHOR_EMAIL", "fixture@example.invalid").env("GIT_COMMITTER_NAME", "Fixture").env("GIT_COMMITTER_EMAIL", "fixture@example.invalid").output().unwrap();
        assert!(output.status.success()); String::from_utf8(output.stdout).unwrap().trim().into()
    }
    fn repository() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap(); run(dir.path(), &["init", "-q"]); std::fs::write(dir.path().join("base"), "base\n").unwrap(); run(dir.path(), &["add", "."]); run(dir.path(), &["commit", "-qm", "base"]); let base = run(dir.path(), &["rev-parse", "HEAD"]); (dir, base)
    }
    #[test]
    fn cache_hit_uses_same_checkout_head() {
        let (dir, base) = repository(); std::fs::write(dir.path().join("change"), "change\n").unwrap(); run(dir.path(), &["add", "."]); run(dir.path(), &["commit", "-qm", "change"]);
        let cache = DiffCache::default(); let path = dir.path().to_str().unwrap(); assert_eq!(cache.read(path, &base).unwrap().files.len(), 1);
        cache.0.lock().unwrap().front_mut().unwrap().1.files.clear();
        assert!(cache.read(path, &base).unwrap().files.is_empty());
        std::fs::write(dir.path().join("next"), "next\n").unwrap(); run(dir.path(), &["add", "."]); run(dir.path(), &["commit", "-qm", "next"]); assert_eq!(cache.read(path, &base).unwrap().files.len(), 2);
    }
    #[test]
    fn diff_file_limit_is_enforced() {
        let (dir, base) = repository(); for index in 0..MAX_FILES + 1 { std::fs::write(dir.path().join(format!("file-{index:03}")), "line\n").unwrap(); } run(dir.path(), &["add", "."]); run(dir.path(), &["commit", "-qm", "files"]);
        let diff = DiffCache::default().read(dir.path().to_str().unwrap(), &base).unwrap(); assert!(diff.truncated); assert_eq!(diff.files.len(), MAX_FILES);
    }
    #[test]
    fn diff_line_limit_is_enforced() {
        let (dir, base) = repository();
        std::fs::write(dir.path().join("many-lines"), "line\n".repeat(MAX_LINES + 1)).unwrap();
        run(dir.path(), &["add", "."]); run(dir.path(), &["commit", "-qm", "lines"]);
        let diff = DiffCache::default().read(dir.path().to_str().unwrap(), &base).unwrap();
        assert!(diff.truncated);
        assert_eq!(diff.files.iter().map(|file| file.lines.len()).sum::<usize>(), MAX_LINES);
    }

}
