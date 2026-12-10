//! Project import reads only an exported registry backup.
use mast_next_core::ImportPlan;
use mast_next_core::import::{self, ProjectCandidate, ProjectKind};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use crate::next_bridge::{GuardError, NextBridge};
use serde_json::{json, Value};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSelection {
    pub backup: String,
    pub kind: ProjectKind,
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportApply { pub plan: ImportPlan, pub operation_id: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportUndo { pub project_id: String, pub operation_id: String }

pub async fn apply(bridge: &NextBridge, input: ImportApply) -> Result<Value, crate::next_bridge::CommandError> {
    let operation_id = input.operation_id.clone();
    bridge.guarded_store("importProject", &operation_id, false, move |bridge| Box::pin(async move {
        bridge.store.lock().map_err(|error| GuardError::Definite(error.to_string()))?.apply_project_import(input.plan, &input.operation_id).map_err(|error| GuardError::Definite(error.to_string()))?;
        Ok(json!({"status":"done"}))
    })).await
}

pub async fn undo(bridge: &NextBridge, input: ImportUndo) -> Result<Value, crate::next_bridge::CommandError> {
    let operation_id = input.operation_id.clone();
    bridge.guarded_store("undoProjectImport", &operation_id, true, move |bridge| Box::pin(async move {
        bridge.store.lock().map_err(|error| GuardError::Definite(error.to_string()))?.undo_project_import(&input.project_id, &input.operation_id).map_err(|error| GuardError::Definite(error.to_string()))?;
        Ok(json!({"status":"done"}))
    })).await
}

#[tauri::command]
fn next_import_list(backup: String) -> Result<Vec<ProjectCandidate>, String> { list_projects(&backup) }
#[tauri::command]
fn next_import_preview(backup: String, kind: ProjectKind, id: String) -> Result<ImportPreview, String> { preview_project(&ImportSelection { backup, kind, id }) }
#[tauri::command]
async fn next_import_apply(bridge: tauri::State<'_, Arc<NextBridge>>, plan: ImportPlan, operation_id: String) -> Result<Value, crate::next_bridge::CommandError> { apply(&bridge, ImportApply { plan, operation_id }).await }
#[tauri::command]
async fn next_import_undo(bridge: tauri::State<'_, Arc<NextBridge>>, project_id: String, operation_id: String) -> Result<Value, crate::next_bridge::CommandError> { undo(&bridge, ImportUndo { project_id, operation_id }).await }

pub fn register<R: tauri::Runtime>(registry: &mut crate::extensions::CommandRegistry<R>) {
    registry.register(&["next_import_list", "next_import_preview", "next_import_apply", "next_import_undo"], tauri::generate_handler![next_import_list, next_import_preview, next_import_apply, next_import_undo]);
}

use axum::{extract::State, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::post, Json, Router};

#[derive(Deserialize)]
struct Backup { backup: String }
fn response(headers: &HeaderMap, value: Value, status: StatusCode) -> Response {
    let Some(origin) = headers.get(header::ORIGIN).filter(|origin| ["http://127.0.0.1:5180", "http://127.0.0.1:5182", "http://127.0.0.1:5184", "http://127.0.0.1:5196"].iter().any(|allowed| *origin == *allowed) || crate::extensions::is_fixture_origin(origin)) else { return StatusCode::FORBIDDEN.into_response(); };
    let mut response = (status, Json(value)).into_response();
    response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    response.headers_mut().insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: HeaderMap) -> Response {
    let mut reply = response(&headers, json!({}), StatusCode::NO_CONTENT);
    if reply.status() == StatusCode::NO_CONTENT {
        reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_METHODS, "POST, OPTIONS".parse().unwrap());
        reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS, "content-type".parse().unwrap());
    }
    reply
}
async fn list_route(headers: HeaderMap, Json(input): Json<Backup>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match list_projects(&input.backup) { Ok(value) => response(&headers, json!(value), StatusCode::OK), Err(error) => response(&headers, json!({"message":error}), StatusCode::CONFLICT) }
}
async fn preview_route(headers: HeaderMap, Json(input): Json<ImportSelection>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match preview_project(&input) { Ok(value) => response(&headers, json!(value), StatusCode::OK), Err(error) => response(&headers, json!({"message":error}), StatusCode::CONFLICT) }
}
async fn apply_route(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(input): Json<ImportApply>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match apply(&bridge, input).await { Ok(value) => response(&headers, value, StatusCode::OK), Err(error) => response(&headers, json!(error), StatusCode::CONFLICT) }
}
async fn undo_route(State(bridge): State<Arc<NextBridge>>, headers: HeaderMap, Json(input): Json<ImportUndo>) -> Response {
    if !allowed_origin(&headers) { return StatusCode::FORBIDDEN.into_response(); }
    match undo(&bridge, input).await { Ok(value) => response(&headers, value, StatusCode::OK), Err(error) => response(&headers, json!(error), StatusCode::CONFLICT) }
}
fn allowed_origin(headers: &HeaderMap) -> bool { headers.get(header::ORIGIN).is_some_and(|origin| ["http://127.0.0.1:5180", "http://127.0.0.1:5182", "http://127.0.0.1:5184", "http://127.0.0.1:5196"].iter().any(|allowed| origin == *allowed) || crate::extensions::is_fixture_origin(origin)) }
pub fn routes() -> Router<Arc<NextBridge>> {
    Router::new().route("/next/import/list", post(list_route).options(preflight)).route("/next/import/preview", post(preview_route).options(preflight)).route("/next/import/apply", post(apply_route).options(preflight)).route("/next/import/undo", post(undo_route).options(preflight))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub plan: ImportPlan,
    pub dropped: Vec<String>,
}

pub fn list_projects(backup: &str) -> Result<Vec<ProjectCandidate>, String> {
    import::list_projects(&read_source(backup)?)
        .map_err(|error| error.to_string())
}

fn read_source(backup: &str) -> Result<import::Registry, String> {
    if !backup.is_empty() { return import::read_registry(backup).map_err(|error| error.to_string()); }
    let profile = std::env::var_os("MAST_NEXT_IMPORT_SOURCE").map(std::path::PathBuf::from).or_else(|| std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".zeron/profiles/local"))).ok_or("Mast profile is unavailable")?;
    read_mast_registry(&profile)
}

// The bridge makes the only read of the live database, using SQLite's online
// backup. The importer receives only the private temporary copy.
fn read_mast_registry(profile: &std::path::Path) -> Result<import::Registry, String> {
    use std::os::unix::fs::DirBuilderExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    struct TemporaryDirectory(std::path::PathBuf);
    impl Drop for TemporaryDirectory {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let directory = std::env::temp_dir().join(format!("mast-import-{}-{sequence}", std::process::id()));
    std::fs::DirBuilder::new().mode(0o700).create(&directory).map_err(|error| error.to_string())?;
    let temporary = TemporaryDirectory(directory);
    let source = std::fs::canonicalize(profile.join("docs.sqlite3")).map_err(|error| error.to_string())?;
    if profile.join("docs.sqlite3-wal").exists() && !profile.join("docs.sqlite3-shm").exists() {
        return Err("Mast's database has a write-ahead log without shared memory; the backup cannot be made read-only".into());
    }
    let mut uri = String::from("file:");
    for byte in source.to_string_lossy().bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) { uri.push(char::from(byte)); }
        else { uri.push_str(&format!("%{byte:02X}")); }
    }
    uri.push_str("?mode=ro");
    let backup = temporary.0.join("docs.sqlite3");
    let destination = backup.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    backup_database(std::path::Path::new("sqlite3"), &uri, &destination)?;
    import::read_registry(&backup).map_err(|error| error.to_string())
}

fn backup_database(program: &std::path::Path, uri: &str, destination: &str) -> Result<(), String> {
    backup_database_with_delay(program, uri, destination, std::thread::sleep)
}
fn backup_database_with_delay(program: &std::path::Path, uri: &str, destination: &str, delay: impl Fn(std::time::Duration)) -> Result<(), String> {
    for attempt in 0..3 {
        let result = std::process::Command::new(program)
            .args(["-readonly", "-batch", uri, &format!(".backup \"{destination}\"")])
            .output().map_err(|error| format!("could not back up Mast's database: {error}"))?;
        if result.status.success() { return Ok(()); }
        let stderr = String::from_utf8_lossy(&result.stderr);
        eprintln!("Mast database backup failed ({}): {}", result.status, stderr);
        let lower = stderr.to_ascii_lowercase();
        let locked = lower.contains("locked") || lower.contains("busy");
        if locked && attempt < 2 {
            delay(std::time::Duration::from_millis(if attempt == 0 { 500 } else { 1500 }));
            continue;
        }
        let cause = stderr.lines().find(|line| !line.trim().is_empty()).unwrap_or("unknown error").trim();
        let cause: String = cause.chars().take(240).collect();
        return Err(format!("could not back up Mast's database: {cause}"));
    }
    unreachable!()
}

pub(crate) fn folder_paths() -> Result<Vec<String>, String> {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<String>)>>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(|| Mutex::new(None)).lock().map_err(|error| error.to_string())?;
    if let Some((loaded, paths)) = &*cache {
        if loaded.elapsed() < Duration::from_secs(30) { return Ok(paths.clone()); }
    }
    let registry = read_source("")?;
    let paths: Vec<String> = registry.rows.into_iter().filter(|row| !row.deleted && row.kind == "spaces").filter_map(|row| row.fields.get("path").and_then(|v| v.as_str()).map(str::to_owned)).collect();
    *cache = Some((Instant::now(), paths.clone()));
    Ok(paths)
}

pub fn preview_project(selection: &ImportSelection) -> Result<ImportPreview, String> {
    let registry = read_source(&selection.backup)?;
    let preview = import::preview_project(&registry, selection.kind.clone(), &selection.id)
        .map_err(|error| error.to_string())?;
    let definition = serde_json::from_value(serde_json::json!({"version":1,"name":"imported","title":"Imported project","trigger":{"kind":"manual"},"start":"end","nodes":{"end":{"kind":"end","title":"Done"}},"edges":[]})).map_err(|error: serde_json::Error| error.to_string())?;
    let plan =
        import::build_import_plan(&preview, definition).map_err(|error| error.to_string())?;
    let mut dropped = preview.dropped;
    dropped.push("The imported project starts with an empty workflow.".into());
    Ok(ImportPreview { plan, dropped })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    #[test]
    fn backup_reports_sqlite_failure() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("sqlite3");
        std::fs::write(&program, "#!/bin/sh\necho 'disk full: /example/docs.sqlite3' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let error = backup_database(&program, "source", "destination").unwrap_err();
        assert!(error.contains("disk full: /example/docs.sqlite3"));
    }
    #[test]
    fn locked_backup_obeys_retry_budget() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("sqlite3");
        let calls = directory.path().join("calls");
        std::fs::write(&program, format!("#!/bin/sh\necho x >> '{}'\necho 'database is locked' >&2\nexit 1\n", calls.display())).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let delays = std::sync::Mutex::new(Vec::new());
        let error = backup_database_with_delay(&program, "source", "destination", |delay| delays.lock().unwrap().push(delay)).unwrap_err();
        assert!(error.contains("database is locked"));
        assert_eq!(std::fs::read_to_string(calls).unwrap().lines().count(), 3);
        assert_eq!(*delays.lock().unwrap(), vec![std::time::Duration::from_millis(500), std::time::Duration::from_millis(1500)]);
    }
    #[test]
    fn online_backup_reads_source_without_modifying_it() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("docs.sqlite3");
        {
            let db = Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE snapshots (doc_id TEXT, bytes BLOB)")
                .unwrap();
            db.execute(
                "INSERT INTO snapshots VALUES ('registry1', ?1)",
                [br#"{"v":1,"rows":[]}"#.as_slice()],
            )
            .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let entries = || {
            std::fs::read_dir(directory.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        let names = entries();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        assert!(
            read_mast_registry(directory.path())
                .unwrap()
                .rows
                .is_empty()
        );
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(before, std::fs::read(path).unwrap());
        assert_eq!(names, entries());
    }

    #[test]
    fn online_backup_includes_uncheckpointed_wal_without_creating_files() {
        let directory = tempfile::tempdir().unwrap();
        let db = Connection::open(directory.path().join("docs.sqlite3")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE snapshots (doc_id TEXT, bytes BLOB)").unwrap();
        db.execute(
            "INSERT INTO snapshots VALUES ('registry1', ?1)",
            [br#"{"v":1,"rows":[]}"#.as_slice()],
        )
        .unwrap();
        let entries = || {
            std::fs::read_dir(directory.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        let names = entries();
        assert!(
            read_mast_registry(directory.path())
                .unwrap()
                .rows
                .is_empty()
        );
        assert_eq!(names, entries());
    }

    #[test]
    fn refuses_to_create_shared_memory_beside_the_source() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("docs.sqlite3"), b"placeholder").unwrap();
        std::fs::write(directory.path().join("docs.sqlite3-wal"), b"placeholder").unwrap();
        assert!(matches!(
            read_mast_registry(directory.path()),
            Err(_)
        ));
        assert!(!directory.path().join("docs.sqlite3-shm").exists());
    }

    #[test]
    #[ignore = "explicit read-only real-profile import probe"]
    fn probe_real_mast_import() {
        assert_eq!(std::env::var("MAST_NEXT_REAL_IMPORT_PROBE").as_deref(), Ok("1"));
        let home = std::env::var_os("HOME").unwrap();
        let profile = std::path::PathBuf::from(home).join(".zeron/profiles/local");
        let registry = read_mast_registry(&profile).unwrap();
        let candidates = import::list_projects(&registry).unwrap();
        for space in candidates.iter().filter(|candidate| candidate.kind == ProjectKind::Space) {
            let preview = import::preview_project(&registry, ProjectKind::Space, &space.id).unwrap();
            let projects = candidates.iter().filter(|candidate| candidate.kind == ProjectKind::WorkItem && candidate.space_id.as_deref() == Some(space.id.as_str())).count();
            println!("space={} candidates={} open_tickets={} closed_tickets={}", space.name, projects, preview.tickets.len(), space.completed_count);
        }
    }
}
