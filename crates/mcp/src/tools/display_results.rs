//! Bounded, local sources for result cards.
use super::*;
use mast_proto::display_card::{DisplayCard, DisplayRow};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tokio::io::AsyncReadExt;

const LOG_LIMIT: u64 = 64 * 1024;
const PROCESS_LIMIT: usize = 512 * 1024;

#[derive(Clone)]
struct Process { pid: u32, elapsed: String, command: String }
pub(super) struct ProcessSnapshot { captured: Instant, processes: Vec<Process>, truncated: bool }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobArgs {
    pid: Option<u32>,
    process_match: Option<String>,
    log_path: Option<String>,
    label: Option<String>,
    note: Option<String>,
    lines: Option<usize>,
}

fn short(value: &str, limit: usize) -> String {
    mast_harness::redact::redact_secrets(value).split_whitespace().collect::<Vec<_>>().join(" ").chars().take(limit).collect()
}

fn read_tail(root: &Path, path: &str) -> Result<(String, bool), String> {
    let root = root.canonicalize().map_err(|_| "Workspace is unavailable".to_owned())?;
    let requested = Path::new(path);
    let requested = if requested.is_absolute() { requested.to_owned() } else { root.join(requested) };
    let path = requested.canonicalize().map_err(|_| "Log is unavailable".to_owned())?;
    if !path.starts_with(&root) { return Err("Log must be inside the workspace".into()); }
    let mut file = std::fs::File::open(&path).map_err(|_| "Log is unavailable".to_owned())?;
    let metadata = file.metadata().map_err(|_| "Log is unavailable".to_owned())?;
    if !metadata.is_file() { return Err("Log must be a regular file".into()); }
    let truncated = metadata.len() > LOG_LIMIT;
    file.seek(SeekFrom::End(-(metadata.len().min(LOG_LIMIT) as i64))).map_err(|_| "Cannot read log".to_owned())?;
    let mut bytes = Vec::new();
    file.take(LOG_LIMIT).read_to_end(&mut bytes).map_err(|_| "Cannot read log".to_owned())?;
    let text = String::from_utf8_lossy(&bytes);
    let text = if truncated { text.split_once('\n').map_or("", |(_, tail)| tail) } else { &text };
    Ok((mast_harness::redact::redact_secrets(text), truncated))
}

async fn process_snapshot() -> Result<ProcessSnapshot, String> {
    let mut child = mast_harness::command_async("/bin/ps")
        .args(["-axo", "pid=,etime=,command="])
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null())
        .kill_on_drop(true).spawn().map_err(|_| "Process list is unavailable".to_owned())?;
    let stdout = child.stdout.take().ok_or("Process list is unavailable")?;
    let mut bytes = Vec::new();
    tokio::time::timeout(Duration::from_secs(3), stdout.take(PROCESS_LIMIT as u64 + 1).read_to_end(&mut bytes))
        .await.map_err(|_| "Process list timed out".to_owned())?
        .map_err(|_| "Process list is unavailable".to_owned())?;
    let truncated = bytes.len() > PROCESS_LIMIT;
    if truncated { bytes.truncate(PROCESS_LIMIT); let _ = child.kill().await; }
    else if !child.wait().await.map_err(|_| "Process list is unavailable".to_owned())?.success() { return Err("Process list is unavailable".into()); }
    let mut processes = Vec::new();
    for line in String::from_utf8_lossy(&bytes).lines() {
        let line = line.trim();
        let Some((pid, rest)) = line.split_once(char::is_whitespace) else { continue };
        let rest = rest.trim_start();
        let Some((elapsed, command)) = rest.split_once(char::is_whitespace) else { continue };
        if let Ok(pid) = pid.parse() { processes.push(Process { pid, elapsed: elapsed.into(), command: command.trim_start().into() }); }
    }
    Ok(ProcessSnapshot { captured: Instant::now(), processes, truncated })
}

fn process_alive(pid: u32) -> Result<bool, String> {
    if pid == 0 || pid > i32::MAX as u32 { return Err("pid must be a positive process id".into()); }
    // Signal zero checks existence without sending a signal.
    if unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 { return Ok(true); }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => Ok(false),
        Some(libc::EPERM) => Ok(true),
        _ => Err("Process state is unavailable".into()),
    }
}

impl Tools {
    async fn display_workspace(&self, origin: &AgentOrigin) -> Result<PathBuf, String> {
        if origin.space_id.is_empty() {
            self.zeron.chats().await.map_err(|_| "Chat is unavailable".to_owned())?.iter()
                .find(|chat| chat.id == origin.chat_id).and_then(|chat| chat.cwd.as_ref()).map(PathBuf::from)
                .ok_or_else(|| "Workspace is unavailable".into())
        } else {
            self.zeron.spaces().await.map_err(|_| "Space is unavailable".to_owned())?.iter()
                .find(|space| space.id == origin.space_id).map(|space| PathBuf::from(&space.path))
                .ok_or_else(|| "Workspace is unavailable".into())
        }
    }

    pub(super) async fn display_job(&self, origin: &AgentOrigin, args: Value) -> Result<(Value, String), String> {
        let args: JobArgs = serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.pid.is_some() && args.process_match.is_some() { return Err("Provide pid or processMatch, not both".into()); }
        if args.pid.is_none() && args.process_match.as_deref().is_none_or(|value| value.trim().is_empty()) && args.log_path.is_none() && args.label.is_none() { return Err("Provide pid, processMatch, logPath or label".into()); }
        for (name, value, max) in [("processMatch", args.process_match.as_deref(), 120), ("label", args.label.as_deref(), 100), ("note", args.note.as_deref(), 140)] {
            if value.is_some_and(|value| value.trim().is_empty() || value.chars().count() > max || value.contains(['\n','\r'])) { return Err(format!("{name} must be 1 to {max} characters on one line")); }
        }
        let lines = args.lines.unwrap_or(8);
        if !(1..=20).contains(&lines) { return Err("lines must be between 1 and 20".into()); }
        let mut cache = self.process_snapshot.lock().await;
        if cache.as_ref().is_none_or(|snapshot| snapshot.captured.elapsed() > Duration::from_secs(2)) { *cache = Some(process_snapshot().await?); }
        let snapshot = cache.as_ref().expect("snapshot was just filled");
        let matches: Vec<_> = snapshot.processes.iter().filter(|process| {
            args.pid.is_some_and(|pid| pid == process.pid) || args.process_match.as_ref().is_some_and(|needle| process.command.contains(needle) && process.pid != std::process::id())
        }).take(20).collect();
        let alive = if let Some(pid) = args.pid { Some(process_alive(pid)?) } else if args.process_match.is_some() { if matches.is_empty() && snapshot.truncated { None } else { Some(!matches.is_empty()) } } else { None };
        let state = match alive { Some(true) => "Running", Some(false) => "Stopped", None => "State unavailable" };
        let label = args.label.as_deref().map(|label| short(label, 100)).unwrap_or_else(|| "Job".into());
        let mut rows = Vec::new();
        if args.label.is_some() { rows.push(DisplayRow::KeyValue { key: "Label (agent)".into(), value: label.clone() }); }
        if let Some(pid) = args.pid { rows.push(DisplayRow::KeyValue { key: "PID".into(), value: pid.to_string() }); }
        if !matches.is_empty() { rows.push(DisplayRow::KeyValue { key: "Elapsed".into(), value: short(&matches[0].elapsed, 100) }); }
        if args.process_match.is_some() { rows.push(DisplayRow::KeyValue { key: "Matching processes".into(), value: format!("{}{}", matches.len(), if matches.len() == 20 { "+" } else { "" }) }); }
        drop(cache);
        if let Some(path) = args.log_path {
            let root = self.display_workspace(origin).await?;
            let (tail, truncated) = tokio::task::spawn_blocking(move || read_tail(&root, &path)).await.map_err(|_| "Log read failed".to_owned())??;
            let selected: Vec<_> = tail.lines().rev().take(lines).collect();
            for line in selected.iter().rev() { let value = short(line, 300); if !value.is_empty() { rows.push(DisplayRow::KeyValue { key: "Log".into(), value }); } }
            if truncated { rows.push(DisplayRow::KeyValue { key: "Log".into(), value: "Showing the end of the log".into() }); }
        }
        if let Some(note) = args.note { rows.push(DisplayRow::KeyValue { key: "Note (agent)".into(), value: short(&note, 140) }); }
        if alive == Some(false) { rows.push(DisplayRow::KeyValue { key: "Exit status".into(), value: "Unavailable".into() }); }
        let card = DisplayCard { version: 2, kind: "display_job".into(), state_line: format!("{state} · {label}"), rows };
        card.validate()?;
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if alive.is_none() { "partial" } else { "ok" });
        Ok((card, format!("{state} · {label}. Displayed to the user; do not restate.")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_is_bounded_redacted_and_confined() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("log"), format!("{}\npassword=secret-value\nlast line\n", "a".repeat(70_000))).unwrap();
        let (tail, truncated) = read_tail(root.path(), "log").unwrap();
        assert!(truncated);
        assert!(!tail.contains("secret-value"));
        assert!(tail.ends_with("last line\n"));
        std::fs::write(outside.path().join("log"), "outside").unwrap();
        assert!(read_tail(root.path(), outside.path().join("log").to_str().unwrap()).is_err());
        #[cfg(unix)] {
            std::os::unix::fs::symlink(outside.path().join("log"), root.path().join("escape")).unwrap();
            assert!(read_tail(root.path(), "escape").is_err());
        }
    }

    #[test]
    fn current_process_is_alive_and_invalid_pid_is_rejected() {
        assert_eq!(process_alive(std::process::id()), Ok(true));
        assert!(process_alive(0).is_err());
    }

    #[test]
    fn parses_cargo_suites_and_failure_names() {
        let results = parse_test_log("Running unittests src/lib.rs\ntest alpha ... ok\ntest beta ... FAILED\nfailures:\n    beta\ntest result: FAILED. 1 passed; 1 failed; 2 ignored; 0 measured; 0 filtered out\nRunning tests/other.rs\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n");
        assert_eq!(results.suites.len(), 2);
        assert_eq!((results.suites[0].passed, results.suites[0].failed, results.suites[0].skipped), (1, 1, 2));
        assert_eq!(results.failures, ["beta"]);
    }

    #[test]
    fn parses_nextest_summary_and_failure() {
        let results = parse_test_log("FAIL [ 0.123s] mast-engine test::broken\nSummary [ 2.00s] 10 tests run: 9 passed, 1 failed, 2 skipped\n");
        assert_eq!((results.suites[0].passed, results.suites[0].failed, results.suites[0].skipped), (9, 1, 2));
        assert_eq!(results.failures, ["mast-engine test::broken"]);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TestsArgs {
    log_path: String,
    known_failures: Option<Vec<String>>,
    baseline_log: Option<String>,
    note: Option<String>,
}

#[derive(Default, Debug)]
struct SuiteResult { name: String, passed: u64, failed: u64, skipped: u64 }
#[derive(Default, Debug)]
struct TestResults { suites: Vec<SuiteResult>, failures: Vec<String>, truncated: bool }

fn add_failure(results: &mut TestResults, name: String) {
    if name.is_empty() || results.failures.contains(&name) { return; }
    if results.failures.len() == 40 { results.truncated = true; } else { results.failures.push(name); }
}

fn parse_counts(line: &str, suffix: &str) -> Option<u64> {
    let before = line.split_once(suffix)?.0;
    before.split_whitespace().last()?.trim_matches(|c: char| !c.is_ascii_digit()).parse().ok()
}

fn parse_test_log(text: &str) -> TestResults {
    let mut result = TestResults::default();
    let mut suite = "Tests".to_owned();
    let mut failures_section = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(name) = trimmed.strip_prefix("Running ") {
            suite = short(name, 100);
            failures_section = false;
        }
        if trimmed.starts_with("test result:") {
            if let (Some(passed), Some(failed), Some(skipped)) = (parse_counts(trimmed, " passed"), parse_counts(trimmed, " failed"), parse_counts(trimmed, " ignored")) {
                if result.suites.len() < 30 { result.suites.push(SuiteResult { name: suite.clone(), passed, failed, skipped }); } else { result.truncated = true; }
            }
            failures_section = false;
        }
        if let Some(name) = trimmed.strip_prefix("test ").and_then(|line| line.strip_suffix(" ... FAILED")) {
            let name = short(name, 200);
            add_failure(&mut result, name);
        }
        if trimmed == "failures:" { failures_section = true; continue; }
        if failures_section && line.starts_with("    ") && !trimmed.contains(' ') && !trimmed.is_empty() {
            let name = short(trimmed, 200);
            add_failure(&mut result, name);
        } else if failures_section && !trimmed.is_empty() && !line.starts_with(' ') { failures_section = false; }
        if trimmed.starts_with("Summary ") && trimmed.contains(" tests run:") {
            if let (Some(run), Some(passed), Some(skipped)) = (parse_counts(trimmed, " tests run"), parse_counts(trimmed, " passed"), parse_counts(trimmed, " skipped")) {
                if result.suites.is_empty() { result.suites.push(SuiteResult { name: "All suites".into(), passed, failed: run.saturating_sub(passed), skipped }); }
            }
        }
        if let Some(rest) = trimmed.strip_prefix("FAIL ") {
            let name = rest.rsplit_once(']').map(|(_, name)| name.trim()).unwrap_or(rest);
            let name = short(name, 200);
            add_failure(&mut result, name);
        }
    }
    result
}

impl Tools {
    pub(super) async fn display_tests(&self, origin: &AgentOrigin, args: Value) -> Result<(Value, String), String> {
        let args: TestsArgs = serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.note.as_ref().is_some_and(|note| note.trim().is_empty() || note.chars().count() > 140 || note.contains(['\n', '\r'])) { return Err("note must be 1 to 140 characters on one line".into()); }
        if args.known_failures.as_ref().is_some_and(|list| list.len() > 100 || list.iter().any(|name| name.trim().is_empty() || name.chars().count() > 200 || name.contains(['\n', '\r']))) { return Err("knownFailures allows at most 100 names of 1 to 200 characters".into()); }
        let root = self.display_workspace(origin).await?;
        let path = args.log_path;
        let baseline = args.baseline_log;
        let (log, baseline) = tokio::task::spawn_blocking(move || {
            let log = read_tail(&root, &path)?;
            let baseline = baseline.map(|path| read_tail(&root, &path)).transpose()?;
            Ok::<_, String>((log, baseline))
        }).await.map_err(|_| "Log read failed".to_owned())??;
        let results = parse_test_log(&log.0);
        let list_supplied = args.known_failures.is_some();
        let mut known: std::collections::HashSet<String> = args.known_failures.unwrap_or_default().into_iter().collect();
        let classification_available = baseline.as_ref().is_some_and(|(_, truncated)| !truncated) || list_supplied;
        if let Some((text, _)) = &baseline { known.extend(parse_test_log(text).failures); }
        let failed: u64 = results.suites.iter().map(|suite| suite.failed).sum();
        let passed: u64 = results.suites.iter().map(|suite| suite.passed).sum();
        let state = if failed > 0 || !results.failures.is_empty() { "Failed" } else if results.suites.is_empty() { "Results unavailable" } else { "Passed" };
        let mut rows = Vec::new();
        if !results.suites.is_empty() {
            rows.push(DisplayRow::Table { columns: vec!["Suite".into(), "Passed".into(), "Failed".into(), "Skipped".into()], rows: results.suites.iter().map(|suite| vec![suite.name.clone(), suite.passed.to_string(), suite.failed.to_string(), suite.skipped.to_string()]).collect() });
        }
        for failure in &results.failures {
            let classification = if known.contains(failure) { "Known pre-existing" } else if classification_available { "New" } else { "Not classified" };
            rows.push(DisplayRow::Status { state: mast_proto::display_card::DisplayState::Failed, label: failure.clone(), detail: Some(classification.into()), link: None });
        }
        if log.1 { rows.push(DisplayRow::KeyValue { key: "Log".into(), value: "Showing the end of the log; earlier results may be missing".into() }); }
        if results.truncated { rows.push(DisplayRow::KeyValue { key: "Results".into(), value: "Some suites or failures are omitted".into() }); }
        if baseline.as_ref().is_some_and(|(_, truncated)| *truncated) { rows.push(DisplayRow::KeyValue { key: "Baseline".into(), value: "Only the end of the baseline was read".into() }); }
        if list_supplied { rows.push(DisplayRow::KeyValue { key: "Known failures".into(), value: "Agent-supplied list".into() }); }
        if let Some(note) = args.note { rows.push(DisplayRow::KeyValue { key: "Note (agent)".into(), value: short(&note, 140) }); }
        let state_line = if results.suites.is_empty() { state.to_owned() } else { format!("{state} · {passed} passed · {failed} failed") };
        let card = DisplayCard { version:2, kind:"display_tests".into(), state_line, rows };
        card.validate()?;
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if log.1 || results.truncated || state == "Results unavailable" { "partial" } else { "ok" });
        let summary = if results.suites.is_empty() { state.to_owned() } else { format!("{state}: {passed} passed, {failed} failed") };
        Ok((card, format!("{summary}. Displayed to the user; do not restate.")))
    }
}
