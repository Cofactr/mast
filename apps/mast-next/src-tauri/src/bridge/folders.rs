//! Read-only folder completion for local project workspaces.
use crate::next_bridge::NextBridge;
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderQuery {
    query: String,
    #[serde(default)]
    recent: Vec<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSuggestion {
    path: String,
    name: String,
    display_path: String,
    git: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderResults {
    suggestions: Vec<FolderSuggestion>,
    exists: Option<bool>,
}

fn expand(query: &str, home: &Path) -> PathBuf {
    if query == "~" {
        home.into()
    } else if let Some(rest) = query.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(query)
    }
}
fn fuzzy(query: &str, text: &str) -> bool {
    let text = text.to_lowercase();
    query.to_lowercase().split_whitespace().all(|word| {
        let mut chars = text.chars();
        word.chars()
            .all(|wanted| chars.any(|actual| actual == wanted))
    })
}
// Mast's checkout keeps its historical repository name in this workspace.
fn is_mast_checkout(query: &str, path: &Path) -> bool {
    query.eq_ignore_ascii_case("mast")
        && path.file_name().is_some_and(|name| name == "zeron")
        && path
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|name| name == "agent-mode-tools")
}
fn match_rank(query: &str, item: &FolderSuggestion) -> u8 {
    let words: Vec<_> = query
        .to_lowercase()
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    let name = item.name.to_lowercase();
    let path = item.display_path.to_lowercase();
    if is_mast_checkout(query, Path::new(&item.path)) {
        0
    } else if words.iter().all(|word| name.starts_with(word)) {
        0
    } else if words.iter().all(|word| name.contains(word)) {
        1
    } else if words
        .iter()
        .all(|word| path.split('/').any(|part| part == word))
    {
        2
    } else if words.iter().all(|word| path.contains(word)) {
        3
    } else if fuzzy(query, &name) {
        4
    } else {
        5
    }
}
fn suggestion(path: &Path, home: &Path) -> Option<FolderSuggestion> {
    let path = std::fs::canonicalize(path).ok()?;
    if !path.is_dir() {
        return None;
    }
    let name = path
        .file_name()
        .map(|v| v.to_string_lossy().into_owned())
        .unwrap_or_else(|| "/".into());
    let display_path = path
        .strip_prefix(home)
        .map(|v| {
            if v.as_os_str().is_empty() {
                "~".into()
            } else {
                format!("~/{}", v.display())
            }
        })
        .unwrap_or_else(|_| path.display().to_string());
    Some(FolderSuggestion {
        git: path.join(".git").exists(),
        path: path.to_str()?.into(),
        name,
        display_path,
    })
}
fn find_folders(
    query: &str,
    home: &Path,
    project_paths: Vec<String>,
    space_paths: Vec<String>,
    recent: Vec<String>,
) -> FolderResults {
    let home = std::fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let query = query.trim();
    let path_query = query.starts_with('/') || query.starts_with('~');
    if path_query {
        let expanded = expand(query, &home);
        let exists = expanded.is_dir();
        let (parent, prefix) = if query.ends_with('/') || query == "~" {
            (expanded.clone(), String::new())
        } else if let Some((parent, prefix)) = query.rsplit_once('/') {
            (
                expand(if parent.is_empty() { "/" } else { parent }, &home),
                prefix.to_owned(),
            )
        } else {
            (home.clone(), query.to_owned())
        };
        let mut items = Vec::new();
        if let Ok(entries) = std::fs::read_dir(parent) {
            for entry in entries.flatten().take(3000) {
                let name = entry.file_name().to_string_lossy().into_owned();
                if (!prefix.starts_with('.') && name.starts_with('.'))
                    || !name.to_lowercase().starts_with(&prefix.to_lowercase())
                {
                    continue;
                }
                if let Some(item) = suggestion(&entry.path(), &home) {
                    items.push(item);
                }
            }
        }
        items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        items.dedup_by(|a, b| a.path == b.path);
        items.truncate(40);
        return FolderResults {
            suggestions: items,
            exists: Some(exists),
        };
    }
    if query.is_empty() {
        return FolderResults {
            suggestions: vec![],
            exists: None,
        };
    }
    let deadline = Instant::now() + Duration::from_millis(300);
    let mut results: Vec<(u8, FolderSuggestion)> = Vec::new();
    let mut seen = HashSet::new();
    for (priority, paths) in [(0, project_paths), (0, space_paths), (1, recent)] {
        for path in paths.into_iter().take(200) {
            if let Some(item) = suggestion(&expand(&path, &home), &home) {
                if !item.name.starts_with('.')
                    && (is_mast_checkout(query, Path::new(&item.path))
                        || fuzzy(query, &format!("{} {}", item.name, item.display_path)))
                    && seen.insert(item.path.clone())
                {
                    results.push((if item.git { 0 } else { priority }, item));
                }
            }
        }
    }
    let mut queue = VecDeque::from([(home.clone(), 0u8)]);
    let mut visited = 0usize;
    while let Some((directory, depth)) = queue.pop_front() {
        if Instant::now() >= deadline || visited >= 6000 {
            break;
        }
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if Instant::now() >= deadline || visited >= 6000 {
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || matches!(name.as_str(), "node_modules" | "target" | "Library")
            {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !kind.is_dir() || kind.is_symlink() {
                continue;
            }
            let path = entry.path();
            if is_mast_checkout(query, &path)
                || fuzzy(
                    query,
                    &path.strip_prefix(&home).unwrap_or(&path).to_string_lossy(),
                )
            {
                if let Some(item) = suggestion(&path, &home) {
                    if seen.insert(item.path.clone()) {
                        results.push((if item.git { 0 } else { 2 }, item));
                    }
                }
            }
            if depth < 3 {
                queue.push_back((path, depth + 1));
            }
        }
    }
    results.sort_by(|(pa, a), (pb, b)| {
        match_rank(query, a)
            .cmp(&match_rank(query, b))
            .then_with(|| pa.cmp(pb))
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.path.cmp(&b.path))
    });
    FolderResults {
        suggestions: results.into_iter().take(40).map(|(_, item)| item).collect(),
        exists: None,
    }
}
fn home() -> Result<PathBuf, String> {
    std::env::var_os("MAST_NEXT_FOLDER_HOME")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| "Home folder is unavailable.".into())
}
async fn search(bridge: Arc<NextBridge>, input: FolderQuery) -> Result<FolderResults, String> {
    let home = home()?;
    let project_paths = bridge
        .global()?
        .map
        .projects
        .into_iter()
        .filter_map(|p| p.project.execution_root)
        .collect();
    tokio::task::spawn_blocking(move || {
        let space_paths = if !input.query.starts_with('/')
            && !input.query.starts_with('~')
            && !input.query.trim().is_empty()
        {
            crate::import::folder_paths().unwrap_or_default()
        } else {
            vec![]
        };
        find_folders(
            &input.query,
            &home,
            project_paths,
            space_paths,
            input.recent,
        )
    })
    .await
    .map_err(|error| error.to_string())
}
#[tauri::command]
pub async fn next_search_folders(
    state: tauri::State<'_, Arc<NextBridge>>,
    input: FolderQuery,
) -> Result<FolderResults, String> {
    search(state.inner().clone(), input).await
}
fn origin(headers: &HeaderMap) -> Option<axum::http::HeaderValue> {
    headers
        .get(header::ORIGIN)
        .filter(|value| {
            [
                "http://127.0.0.1:5180",
                "http://127.0.0.1:5182",
                "http://127.0.0.1:5184",
                "http://127.0.0.1:5194",
                "http://127.0.0.1:5196",
            ]
            .iter()
            .any(|allowed| *value == *allowed)
        })
        .cloned()
}
async fn post_search(
    State(bridge): State<Arc<NextBridge>>,
    headers: HeaderMap,
    Json(input): Json<FolderQuery>,
) -> Response {
    let Some(origin) = origin(&headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let (status, value) = match search(bridge, input).await {
        Ok(results) => (StatusCode::OK, serde_json::json!(results)),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            serde_json::json!({"message":error}),
        ),
    };
    let mut response = (status, Json(value)).into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response
}
async fn preflight(headers: HeaderMap) -> Response {
    let Some(origin) = origin(&headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response
        .headers_mut()
        .insert(header::VARY, "Origin".parse().unwrap());
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        "POST, OPTIONS".parse().unwrap(),
    );
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        "content-type".parse().unwrap(),
    );
    response
}
pub fn routes() -> Router<Arc<NextBridge>> {
    Router::new().route("/next/folders/search", post(post_search).options(preflight))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranks_name_matches_and_finds_historical_mast_checkout() {
        let home = tempfile::tempdir().unwrap();
        let mast = home.path().join("Projects/agent-mode-tools/zeron");
        let cofactr = home.path().join("Projects/cofactr/workspace");
        let decoy = home.path().join("Projects/misc/image_processing_project");
        let named = home.path().join("Projects/mast-product");
        for path in [&mast, &cofactr, &decoy, &named] {
            std::fs::create_dir_all(path.join(".git")).unwrap();
        }
        let mast_results = find_folders("mast", home.path(), vec![], vec![], vec![]);
        let names: Vec<_> = mast_results
            .suggestions
            .iter()
            .map(|item| item.name.as_str())
            .collect();
        assert!(
            names.iter().position(|name| *name == "zeron").unwrap()
                < names
                    .iter()
                    .position(|name| *name == "image_processing_project")
                    .unwrap()
        );
        assert!(
            names
                .iter()
                .position(|name| *name == "mast-product")
                .unwrap()
                < names
                    .iter()
                    .position(|name| *name == "image_processing_project")
                    .unwrap()
        );
        let cofactr_results = find_folders("cofactr", home.path(), vec![], vec![], vec![]);
        assert!(cofactr_results
            .suggestions
            .iter()
            .take(5)
            .any(|item| item.name == "workspace"));
    }
    #[test]
    fn ranks_space_and_project_folders_before_recent_and_other_folders() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let project = root.path().join("mast-project");
        let space = root.path().join("mast-space");
        let recent = root.path().join("mast-recent");
        let repository = root.path().join("mast-repository");
        for path in [&home, &project, &space, &recent, &repository] {
            std::fs::create_dir(path).unwrap();
        }
        std::fs::create_dir(repository.join(".git")).unwrap();
        let results = find_folders(
            "mast",
            &home,
            vec![project.to_string_lossy().into()],
            vec![space.to_string_lossy().into()],
            vec![
                recent.to_string_lossy().into(),
                repository.to_string_lossy().into(),
            ],
        );
        let names: Vec<_> = results
            .suggestions
            .iter()
            .map(|item| item.name.as_str())
            .collect();
        assert_eq!(names.last(), Some(&"mast-recent"));
        for name in ["mast-project", "mast-repository", "mast-space"] {
            assert!(names[..3].contains(&name));
        }
    }
    #[test]
    fn search_is_bounded_and_lists_directories_without_following_loops() {
        use std::os::unix::fs::symlink;
        let home = tempfile::tempdir().unwrap();
        let projects = home.path().join("Projects");
        let repository = projects.join("mast-repo");
        std::fs::create_dir_all(repository.join(".git")).unwrap();
        std::fs::create_dir_all(repository.join("child")).unwrap();
        std::fs::create_dir_all(projects.join(".secret")).unwrap();
        std::fs::create_dir_all(projects.join("node_modules/skip/.git")).unwrap();
        symlink(home.path(), repository.join("loop")).unwrap();
        let folder = find_folders("~/Projects/", home.path(), vec![], vec![], vec![]);
        assert!(folder.exists.unwrap());
        assert!(folder
            .suggestions
            .iter()
            .any(|item| item.name == "mast-repo" && item.git));
        assert!(!folder.suggestions.iter().any(|item| item.name == ".secret"));
        let hidden_project = projects.join(".secret");
        let hidden_search = find_folders(
            "secret",
            home.path(),
            vec![hidden_project.to_string_lossy().into()],
            vec![],
            vec![],
        );
        assert!(hidden_search.suggestions.is_empty());
        let hidden = find_folders("~/Projects/.", home.path(), vec![], vec![], vec![]);
        assert!(hidden.suggestions.iter().any(|item| item.name == ".secret"));
        let fuzzy = find_folders(
            "mast",
            home.path(),
            vec![repository.to_str().unwrap().into()],
            vec![],
            vec![],
        );
        assert_eq!(fuzzy.suggestions[0].name, "mast-repo");
        assert!(!fuzzy
            .suggestions
            .iter()
            .any(|item| item.path.contains("node_modules")));
        assert!(fuzzy.suggestions.len() <= 40);
    }
}
