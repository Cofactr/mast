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
struct Process {
    pid: u32,
    elapsed: String,
    command: String,
}
pub(super) struct ProcessSnapshot {
    captured: Instant,
    processes: Vec<Process>,
    truncated: bool,
}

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
    mast_harness::redact::redact_secrets(value)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(limit)
        .collect()
}

fn card_fallback(card: &DisplayCard) -> String {
    let mut lines = vec![card.state_line.clone()];
    for row in &card.rows {
        let line = match row {
            DisplayRow::Status { label, detail, .. } => format!(
                "{label}{}",
                detail
                    .as_ref()
                    .map(|detail| format!(" · {detail}"))
                    .unwrap_or_default()
            ),
            DisplayRow::KeyValue { key, value } => format!("{key}: {value}"),
            DisplayRow::Progress {
                label,
                done,
                total,
                elapsed,
                eta,
            } => format!(
                "{label}: {done}/{total}{}{}",
                elapsed
                    .as_ref()
                    .map(|value| format!(" · {value}"))
                    .unwrap_or_default(),
                eta.as_ref()
                    .map(|value| format!(" · ETA {value}"))
                    .unwrap_or_default()
            ),
            DisplayRow::Table { columns, rows } => format!(
                "{}\n{}{}",
                columns.join(" | "),
                rows.iter()
                    .take(3)
                    .map(|row| row.join(" | "))
                    .collect::<Vec<_>>()
                    .join("\n"),
                if rows.len() > 3 {
                    "\nMore rows in card"
                } else {
                    ""
                }
            ),
            DisplayRow::Checklist { items } => items
                .iter()
                .take(3)
                .map(|item| format!("{} {}", if item.done { "✓" } else { "○" }, item.label))
                .collect::<Vec<_>>()
                .join("; "),
            DisplayRow::Compare {
                label,
                before,
                after,
                unit,
                ..
            } => format!(
                "{label}: {before} → {after} {unit} ({:+} {unit})",
                after - before
            ),
            DisplayRow::Options {
                question, options, ..
            } => format!(
                "{question}: {}",
                options
                    .iter()
                    .map(|option| option.label.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            ),
        };
        if !line.is_empty() {
            lines.push(line);
        }
    }
    let text: String = lines.join("\n").chars().take(540).collect();
    format!("{text}\nDisplayed to the user; do not restate.")
}

fn redact_log(text: &str) -> String {
    let text = mast_harness::redact::redact_secrets(text);
    let first_begin = text.lines().position(|line| {
        line.trim().starts_with("-----BEGIN ") && line.contains("PRIVATE KEY-----")
    });
    let first_end = text
        .lines()
        .position(|line| line.trim().starts_with("-----END ") && line.contains("PRIVATE KEY-----"));
    let mut private_key = first_end.is_some_and(|end| first_begin.is_none_or(|begin| end < begin));
    let mut lines = Vec::new();
    if private_key {
        lines.push("[REDACTED PRIVATE KEY]".to_owned());
    }
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("-----BEGIN ") && trimmed.contains("PRIVATE KEY-----") {
            private_key = true;
            lines.push("[REDACTED PRIVATE KEY]".to_owned());
            continue;
        }
        if private_key {
            if trimmed.starts_with("-----END ") && trimmed.contains("PRIVATE KEY-----") {
                private_key = false;
            }
            continue;
        }
        if trimmed.len() >= 64
            && trimmed
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        {
            lines.push("[REDACTED ENCODED DATA]".to_owned());
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if [
            "\"x-api-key\"",
            "\"authorization\"",
            "\"cookie\"",
            "\"set-cookie\"",
            "\"password\"",
            "\"token\"",
            "\"secret\"",
            "\"api_key\"",
        ]
        .iter()
        .any(|key| {
            lower
                .find(key)
                .is_some_and(|index| lower[index + key.len()..].trim_start().starts_with(':'))
        }) {
            lines.push("[REDACTED SENSITIVE FIELD]".to_owned());
            continue;
        }
        if let Some((key, _)) = line.split_once(':') {
            let name = key
                .trim()
                .trim_start_matches(['{', ',', ' '])
                .trim()
                .trim_matches('"')
                .to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "authorization"
                    | "proxy-authorization"
                    | "cookie"
                    | "set-cookie"
                    | "password"
                    | "token"
                    | "secret"
                    | "x-api-key"
            ) || name.ends_with("-token")
                || name.ends_with("-secret")
                || name.ends_with("-key")
            {
                lines.push(format!("{key}: [REDACTED]"));
                continue;
            }
        }
        lines.push(line.to_owned());
    }
    let mut result = lines.join("\n");
    if text.ends_with('\n') {
        result.push('\n');
    }
    result
}

fn read_tail(root: &Path, path: &str) -> Result<(String, bool), String> {
    read_tail_bounded(root, path, LOG_LIMIT)
}

fn read_tail_bounded(root: &Path, path: &str, limit: u64) -> Result<(String, bool), String> {
    let root = root
        .canonicalize()
        .map_err(|_| "Workspace is unavailable".to_owned())?;
    let requested = Path::new(path);
    let requested = if requested.is_absolute() {
        requested.to_owned()
    } else {
        root.join(requested)
    };
    let path = requested
        .canonicalize()
        .map_err(|_| "Log is unavailable".to_owned())?;
    if !path.starts_with(&root) {
        return Err("Log must be inside the workspace".into());
    }
    let metadata = std::fs::metadata(&path).map_err(|_| "Log is unavailable".to_owned())?;
    if !metadata.is_file() {
        return Err("Log must be a regular file".into());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options
        .open(&path)
        .map_err(|_| "Log is unavailable".to_owned())?;
    let metadata = file
        .metadata()
        .map_err(|_| "Log is unavailable".to_owned())?;
    if !metadata.is_file() {
        return Err("Log must be a regular file".into());
    }
    let truncated = metadata.len() > limit;
    file.seek(SeekFrom::End(-(metadata.len().min(limit) as i64)))
        .map_err(|_| "Cannot read log".to_owned())?;
    let mut bytes = Vec::new();
    file.take(limit)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read log".to_owned())?;
    let text = String::from_utf8_lossy(&bytes);
    let text = if truncated {
        text.split_once('\n').map_or("", |(_, tail)| tail)
    } else {
        &text
    };
    Ok((redact_log(text), truncated))
}

async fn process_snapshot() -> Result<ProcessSnapshot, String> {
    let mut child = mast_harness::command_async("/bin/ps")
        .args(["-axo", "pid=,etime=,command="])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Process list is unavailable".to_owned())?;
    let query_pid = child.id();
    let stdout = child.stdout.take().ok_or("Process list is unavailable")?;
    let mut bytes = Vec::new();
    tokio::time::timeout(
        Duration::from_secs(3),
        stdout
            .take(PROCESS_LIMIT as u64 + 1)
            .read_to_end(&mut bytes),
    )
    .await
    .map_err(|_| "Process list timed out".to_owned())?
    .map_err(|_| "Process list is unavailable".to_owned())?;
    let truncated = bytes.len() > PROCESS_LIMIT;
    if truncated {
        bytes.truncate(PROCESS_LIMIT);
        let _ = child.kill().await;
    } else if !tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .map_err(|_| "Process list timed out".to_owned())?
        .map_err(|_| "Process list is unavailable".to_owned())?
        .success()
    {
        return Err("Process list is unavailable".into());
    }
    let mut processes = Vec::new();
    for line in String::from_utf8_lossy(&bytes).lines() {
        let line = line.trim();
        let Some((pid, rest)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        let rest = rest.trim_start();
        let Some((elapsed, command)) = rest.split_once(char::is_whitespace) else {
            continue;
        };
        if let Ok(pid) = pid.parse::<u32>() {
            if Some(pid) == query_pid {
                continue;
            }
            processes.push(Process {
                pid,
                elapsed: elapsed.into(),
                command: command.trim_start().into(),
            });
        }
    }
    Ok(ProcessSnapshot {
        captured: Instant::now(),
        processes,
        truncated,
    })
}

fn process_alive(pid: u32) -> Result<bool, String> {
    if pid == 0 || pid > i32::MAX as u32 {
        return Err("pid must be a positive process id".into());
    }
    // Signal zero checks existence without sending a signal.
    if unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 {
        return Ok(true);
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => Ok(false),
        Some(libc::EPERM) => Ok(true),
        _ => Err("Process state is unavailable".into()),
    }
}

impl Tools {
    async fn display_workspace(&self, origin: &AgentOrigin) -> Result<PathBuf, String> {
        if origin.space_id.is_empty() {
            self.zeron
                .chats()
                .await
                .map_err(|_| "Chat is unavailable".to_owned())?
                .iter()
                .find(|chat| chat.id == origin.chat_id)
                .and_then(|chat| chat.cwd.as_ref())
                .map(PathBuf::from)
                .ok_or_else(|| "Workspace is unavailable".into())
        } else {
            self.zeron
                .spaces()
                .await
                .map_err(|_| "Space is unavailable".to_owned())?
                .iter()
                .find(|space| space.id == origin.space_id)
                .map(|space| PathBuf::from(&space.path))
                .ok_or_else(|| "Workspace is unavailable".into())
        }
    }

    pub(super) async fn display_job(
        &self,
        origin: &AgentOrigin,
        args: Value,
    ) -> Result<(Value, String), String> {
        let args: JobArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.pid.is_some() && args.process_match.is_some() {
            return Err("Provide pid or processMatch, not both".into());
        }
        if args.pid.is_none()
            && args
                .process_match
                .as_deref()
                .is_none_or(|value| value.trim().is_empty())
            && args.log_path.is_none()
            && args.label.is_none()
        {
            return Err("Provide pid, processMatch, logPath or label".into());
        }
        for (name, value, max) in [
            ("processMatch", args.process_match.as_deref(), 120),
            ("label", args.label.as_deref(), 100),
            ("note", args.note.as_deref(), 140),
        ] {
            if value.is_some_and(|value| {
                value.trim().is_empty()
                    || value.chars().count() > max
                    || value.contains(['\n', '\r'])
            }) {
                return Err(format!("{name} must be 1 to {max} characters on one line"));
            }
        }
        let lines = args.lines.unwrap_or(8);
        if !(1..=20).contains(&lines) {
            return Err("lines must be between 1 and 20".into());
        }
        let (alive, elapsed, matching_count, process_partial) =
            if args.pid.is_some() || args.process_match.is_some() {
                let pid_alive = args.pid.map(process_alive).transpose()?;
                let mut cache = self.process_snapshot.lock().await;
                let refresh = if cache
                    .as_ref()
                    .is_none_or(|snapshot| snapshot.captured.elapsed() > Duration::from_secs(2))
                {
                    match process_snapshot().await {
                        Ok(snapshot) => {
                            *cache = Some(snapshot);
                            Ok(())
                        }
                        Err(error) => {
                            *cache = None;
                            Err(error)
                        }
                    }
                } else {
                    Ok(())
                };
                if let Err(error) = refresh {
                    if pid_alive.is_none() {
                        return Err(error);
                    }
                    (pid_alive, None, None, true)
                } else {
                    let snapshot = cache.as_ref().expect("snapshot was just filled");
                    let matches: Vec<_> = snapshot
                        .processes
                        .iter()
                        .filter(|process| {
                            args.pid.is_some_and(|pid| pid == process.pid)
                                || args.process_match.as_ref().is_some_and(|needle| {
                                    process.command.contains(needle)
                                        && process.pid != std::process::id()
                                })
                        })
                        .take(20)
                        .collect();
                    let alive = pid_alive.or_else(|| {
                        if matches.is_empty() && snapshot.truncated {
                            None
                        } else {
                            Some(!matches.is_empty())
                        }
                    });
                    let elapsed = matches.first().map(|process| short(&process.elapsed, 100));
                    (
                        alive,
                        elapsed,
                        args.process_match.as_ref().map(|_| matches.len()),
                        snapshot.truncated,
                    )
                }
            } else {
                (None, None, None, true)
            };
        let state = match alive {
            Some(true) => "Running",
            Some(false) => "Stopped",
            None => "State unavailable",
        };
        let label = args
            .label
            .as_deref()
            .map(|label| short(label, 100))
            .unwrap_or_else(|| "Job".into());
        let mut rows = Vec::new();
        if args.label.is_some() {
            rows.push(DisplayRow::KeyValue {
                key: "Label (agent)".into(),
                value: label.clone(),
            });
        }
        if let Some(pid) = args.pid {
            rows.push(DisplayRow::KeyValue {
                key: "PID".into(),
                value: pid.to_string(),
            });
        }
        if let Some(elapsed) = elapsed {
            rows.push(DisplayRow::KeyValue {
                key: if matching_count.is_some_and(|count| count > 1) {
                    "Elapsed (first match)"
                } else {
                    "Elapsed"
                }
                .into(),
                value: elapsed,
            });
        }
        if let Some(count) = matching_count {
            rows.push(DisplayRow::KeyValue {
                key: "Matching processes".into(),
                value: format!("{count}{}", if count == 20 { "+" } else { "" }),
            });
        }
        if let Some(path) = args.log_path {
            let root = self.display_workspace(origin).await?;
            let (tail, truncated) = tokio::task::spawn_blocking(move || read_tail(&root, &path))
                .await
                .map_err(|_| "Log read failed".to_owned())??;
            let selected: Vec<_> = tail.lines().rev().take(lines).collect();
            for line in selected.iter().rev() {
                let value = short(line, 300);
                if !value.is_empty() {
                    rows.push(DisplayRow::KeyValue {
                        key: "Log".into(),
                        value,
                    });
                }
            }
            if truncated {
                rows.push(DisplayRow::KeyValue {
                    key: "Log".into(),
                    value: "Showing the end of the log".into(),
                });
            }
        }
        if let Some(note) = args.note {
            rows.push(DisplayRow::KeyValue {
                key: "Note (agent)".into(),
                value: short(&note, 140),
            });
        }
        if alive == Some(false) {
            rows.push(DisplayRow::KeyValue {
                key: "Exit status".into(),
                value: "Unavailable".into(),
            });
        }
        let card = DisplayCard {
            version: 2,
            kind: "display_job".into(),
            state_line: format!("{state} · {label}"),
            rows,
        };
        card.validate()?;
        let fallback = card_fallback(&card);
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if alive.is_none() || process_partial {
            "partial"
        } else {
            "ok"
        });
        Ok((card, fallback))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_is_bounded_redacted_and_confined() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("log"),
            format!("{}\npassword=secret-value\nlast line\n", "a".repeat(70_000)),
        )
        .unwrap();
        let (tail, truncated) = read_tail(root.path(), "log").unwrap();
        assert!(truncated);
        assert!(!tail.contains("secret-value"));
        assert!(tail.ends_with("last line\n"));
        std::fs::write(outside.path().join("log"), "outside").unwrap();
        assert!(read_tail(root.path(), outside.path().join("log").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path().join("log"), root.path().join("escape"))
                .unwrap();
            assert!(read_tail(root.path(), "escape").is_err());
            use std::os::unix::ffi::OsStrExt;
            let fifo = root.path().join("fifo");
            let path = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
            assert!(read_tail(root.path(), "fifo").is_err());
        }
    }

    #[test]
    fn log_redaction_masks_private_key_blocks_and_sensitive_headers() {
        let text = "x-api-key: example-sensitive\n-----BEGIN PRIVATE KEY-----\nfake-key-material\n-----END PRIVATE KEY-----\nfinished\n";
        let cleaned = redact_log(text);
        assert!(!cleaned.contains("example-sensitive"));
        assert!(!cleaned.contains("fake-key-material"));
        assert!(cleaned.contains("finished"));
        assert!(
            !redact_log("{\"x-api-key\":\"example-sensitive\"}\n").contains("example-sensitive")
        );
        let partial = redact_log("short-tail\n-----END PRIVATE KEY-----\nfinished\n");
        assert!(!partial.contains("short-tail"));
        assert!(partial.contains("finished"));
    }

    #[test]
    fn current_process_is_alive_and_invalid_pid_is_rejected() {
        assert_eq!(process_alive(std::process::id()), Ok(true));
        assert!(process_alive(0).is_err());
    }

    #[test]
    fn parses_cargo_suites_and_failure_names() {
        let results = parse_test_log(
            "Running unittests src/lib.rs\ntest alpha ... ok\ntest beta ... FAILED\nfailures:\n    beta\ntest result: FAILED. 1 passed; 1 failed; 2 ignored; 0 measured; 0 filtered out\nRunning tests/other.rs\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n",
        );
        assert_eq!(results.suites.len(), 2);
        assert_eq!(
            (
                results.suites[0].passed,
                results.suites[0].failed,
                results.suites[0].skipped
            ),
            (1, 1, 2)
        );
        assert_eq!(results.failures, ["beta"]);
        let incomplete = parse_test_log(
            "Running suite A\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\nRunning suite B\n",
        );
        assert!(incomplete.incomplete);
    }

    #[test]
    fn parses_nextest_summary_and_failure() {
        let results = parse_test_log(
            "FAIL [ 0.123s] mast-engine test::broken\nSummary [ 2.00s] 10 tests run: 9 passed, 1 failed, 2 skipped\n",
        );
        assert_eq!(
            (
                results.suites[0].passed,
                results.suites[0].failed,
                results.suites[0].skipped
            ),
            (9, 1, 2)
        );
        assert_eq!(results.failures, ["mast-engine test::broken"]);
    }

    #[test]
    fn release_paths_and_commit_arguments_are_confined() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        assert_eq!(
            release_directory(root.path(), None).unwrap(),
            root.path().canonicalize().unwrap()
        );
        assert!(release_directory(root.path(), outside.path().to_str()).is_err());
        assert!(commit_argument("deadbeef").is_ok());
        assert!(commit_argument("--help").is_err());
        assert!(commit_argument("HEAD").is_err());
        assert_eq!(selected_merge_subject("parent\nordinary commit"), "");
        assert_eq!(
            selected_merge_subject("parent1 parent2\nMerge feature"),
            "Merge feature"
        );
    }

    #[tokio::test]
    async fn reads_commit_from_local_repository() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let commit = git_read(&repo, &["rev-parse", "--verify", "HEAD^{commit}"])
            .await
            .unwrap();
        assert_eq!(commit.len(), 40);
        assert!(commit.bytes().all(|byte| byte.is_ascii_hexdigit()));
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
struct SuiteResult {
    name: String,
    passed: u64,
    failed: u64,
    skipped: u64,
}
#[derive(Default, Debug)]
struct TestResults {
    suites: Vec<SuiteResult>,
    failures: Vec<String>,
    truncated: bool,
    incomplete: bool,
}

fn add_failure(results: &mut TestResults, name: String) {
    if name.is_empty() || results.failures.contains(&name) {
        return;
    }
    if results.failures.len() == 40 {
        results.truncated = true;
    } else {
        results.failures.push(name);
    }
}

fn parse_counts(line: &str, suffix: &str) -> Option<u64> {
    let before = line.split_once(suffix)?.0;
    before
        .split_whitespace()
        .last()?
        .trim_matches(|c: char| !c.is_ascii_digit())
        .parse()
        .ok()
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
            result.incomplete = true;
        }
        if let Some(name) = trimmed.strip_prefix("Doc-tests ") {
            suite = format!("Doc-tests {}", short(name, 80));
            result.incomplete = true;
        }
        if trimmed.starts_with("test result:") {
            if let (Some(passed), Some(failed), Some(skipped)) = (
                parse_counts(trimmed, " passed"),
                parse_counts(trimmed, " failed"),
                parse_counts(trimmed, " ignored"),
            ) {
                if result.suites.len() < 30 {
                    result.suites.push(SuiteResult {
                        name: suite.clone(),
                        passed,
                        failed,
                        skipped,
                    });
                } else {
                    result.truncated = true;
                }
            }
            failures_section = false;
            result.incomplete = false;
        }
        if let Some(name) = trimmed
            .strip_prefix("test ")
            .and_then(|line| line.strip_suffix(" ... FAILED"))
        {
            let name = short(name, 200);
            add_failure(&mut result, name);
        }
        if trimmed == "failures:" {
            failures_section = true;
            continue;
        }
        if failures_section
            && line.starts_with("    ")
            && !trimmed.contains(' ')
            && !trimmed.is_empty()
        {
            let name = short(trimmed, 200);
            add_failure(&mut result, name);
        } else if failures_section && !trimmed.is_empty() && !line.starts_with(' ') {
            failures_section = false;
        }
        if trimmed.starts_with("Summary ") && trimmed.contains(" tests run:") {
            if let (Some(run), Some(passed), Some(skipped)) = (
                parse_counts(trimmed, " tests run"),
                parse_counts(trimmed, " passed"),
                parse_counts(trimmed, " skipped"),
            ) {
                if result.suites.is_empty() {
                    result.suites.push(SuiteResult {
                        name: "All suites".into(),
                        passed,
                        failed: run.saturating_sub(passed),
                        skipped,
                    });
                }
                result.incomplete = false;
            }
        }
        if let Some(rest) = trimmed.strip_prefix("FAIL ") {
            let name = rest
                .rsplit_once(']')
                .map(|(_, name)| name.trim())
                .unwrap_or(rest);
            let name = short(name, 200);
            add_failure(&mut result, name);
        }
    }
    result
}

impl Tools {
    pub(super) async fn display_tests(
        &self,
        origin: &AgentOrigin,
        args: Value,
    ) -> Result<(Value, String), String> {
        let args: TestsArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.note.as_ref().is_some_and(|note| {
            note.trim().is_empty() || note.chars().count() > 140 || note.contains(['\n', '\r'])
        }) {
            return Err("note must be 1 to 140 characters on one line".into());
        }
        if args.known_failures.as_ref().is_some_and(|list| {
            list.len() > 100
                || list.iter().any(|name| {
                    name.trim().is_empty()
                        || name.chars().count() > 200
                        || name.contains(['\n', '\r'])
                })
        }) {
            return Err("knownFailures allows at most 100 names of 1 to 200 characters".into());
        }
        let root = self.display_workspace(origin).await?;
        let path = args.log_path;
        let baseline = args.baseline_log;
        let (log, baseline) = tokio::task::spawn_blocking(move || {
            let log = read_tail(&root, &path)?;
            let baseline = baseline.map(|path| read_tail(&root, &path)).transpose()?;
            Ok::<_, String>((log, baseline))
        })
        .await
        .map_err(|_| "Log read failed".to_owned())??;
        let results = parse_test_log(&log.0);
        let list_supplied = args.known_failures.is_some();
        let mut known: std::collections::HashSet<String> = args
            .known_failures
            .unwrap_or_default()
            .into_iter()
            .collect();
        let baseline_results = baseline.as_ref().map(|(text, _)| parse_test_log(text));
        let baseline_partial = baseline.as_ref().is_some_and(|(_, truncated)| *truncated)
            || baseline_results.as_ref().is_some_and(|results| {
                results.truncated
                    || results.incomplete
                    || (results.suites.is_empty() && results.failures.is_empty())
                    || results.suites.iter().map(|suite| suite.failed).sum::<u64>()
                        > results.failures.len() as u64
            });
        let classification_available = (baseline.is_some() && !baseline_partial) || list_supplied;
        if let Some(baseline) = baseline_results {
            known.extend(baseline.failures);
        }
        let failed: u64 = results.suites.iter().map(|suite| suite.failed).sum();
        let passed: u64 = results.suites.iter().map(|suite| suite.passed).sum();
        let state = if failed > 0 || !results.failures.is_empty() {
            "Failed"
        } else if results.incomplete {
            "Results incomplete"
        } else if results.suites.is_empty() {
            "Results unavailable"
        } else {
            "Passed"
        };
        let mut rows = Vec::new();
        if !results.suites.is_empty() {
            rows.push(DisplayRow::Table {
                columns: vec![
                    "Suite".into(),
                    "Passed".into(),
                    "Failed".into(),
                    "Skipped".into(),
                ],
                rows: results
                    .suites
                    .iter()
                    .map(|suite| {
                        vec![
                            suite.name.clone(),
                            suite.passed.to_string(),
                            suite.failed.to_string(),
                            suite.skipped.to_string(),
                        ]
                    })
                    .collect(),
            });
        }
        for failure in &results.failures {
            let classification = if known.contains(failure) {
                "Known pre-existing"
            } else if classification_available {
                "New"
            } else {
                "Not classified"
            };
            rows.push(DisplayRow::Status {
                state: mast_proto::display_card::DisplayState::Failed,
                label: failure.clone(),
                detail: Some(classification.into()),
                link: None,
            });
        }
        if log.1 {
            rows.push(DisplayRow::KeyValue {
                key: "Log".into(),
                value: "Showing the end of the log; earlier results may be missing".into(),
            });
        }
        if results.truncated {
            rows.push(DisplayRow::KeyValue {
                key: "Results".into(),
                value: "Some suites or failures are omitted".into(),
            });
        }
        if baseline_partial {
            rows.push(DisplayRow::KeyValue {
                key: "Baseline".into(),
                value: "The baseline is incomplete".into(),
            });
        }
        if list_supplied {
            rows.push(DisplayRow::KeyValue {
                key: "Known failures".into(),
                value: "Agent-supplied list".into(),
            });
        }
        if let Some(note) = args.note {
            rows.push(DisplayRow::KeyValue {
                key: "Note (agent)".into(),
                value: short(&note, 140),
            });
        }
        let state_line = if results.suites.is_empty() {
            state.to_owned()
        } else {
            format!("{state} · {passed} passed · {failed} failed")
        };
        let card = DisplayCard {
            version: 2,
            kind: "display_tests".into(),
            state_line,
            rows,
        };
        card.validate()?;
        let fallback = card_fallback(&card);
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if log.1
            || results.truncated
            || results.incomplete
            || baseline_partial
            || state == "Results unavailable"
        {
            "partial"
        } else {
            "ok"
        });
        Ok((card, fallback))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReleaseArgs {
    release_number: Option<u64>,
    commit: Option<String>,
    base_commit: Option<String>,
    repo_path: Option<String>,
    release_tests_log: Option<String>,
    outcome: Option<String>,
    backup_path: Option<String>,
    override_reason: Option<String>,
    restart: Option<String>,
    try_next: Option<String>,
    note: Option<String>,
}

fn release_directory(root: &Path, requested: Option<&str>) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|_| "Workspace is unavailable".to_owned())?;
    let path = requested.map(PathBuf::from).unwrap_or_else(|| {
        let nested = root.join("zeron");
        if nested.join(".git").exists() {
            nested
        } else {
            root.clone()
        }
    });
    let path = if path.is_absolute() {
        path
    } else {
        root.join(path)
    };
    let path = path
        .canonicalize()
        .map_err(|_| "Repository is unavailable".to_owned())?;
    if !path.starts_with(root) || !path.is_dir() {
        return Err("Repository must be a directory inside the workspace".into());
    }
    Ok(path)
}

fn commit_argument(value: &str) -> Result<&str, String> {
    if !(4..=40).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("commit must be a hexadecimal commit id".into());
    }
    Ok(value)
}

fn merge_branch(subject: &str) -> &str {
    let name = subject.strip_prefix("Merge ").unwrap_or(subject);
    let name = name
        .strip_prefix("branch ")
        .unwrap_or(name)
        .trim_start_matches('\'');
    name.split([':', '\'', ' '])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(subject)
}

fn selected_merge_subject(selected: &str) -> &str {
    let (parents, subject) = selected.split_once('\n').unwrap_or(("", ""));
    if parents.split_whitespace().count() >= 2 {
        subject
    } else {
        ""
    }
}

async fn git_read(repo: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = mast_harness::git_command_async();
    let mut child = command
        .args(args)
        .current_dir(repo)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Git is unavailable".to_owned())?;
    let stdout = child.stdout.take().ok_or("Git output is unavailable")?;
    let mut bytes = Vec::new();
    tokio::time::timeout(
        Duration::from_secs(3),
        stdout.take(65537).read_to_end(&mut bytes),
    )
    .await
    .map_err(|_| "Git timed out".to_owned())?
    .map_err(|_| "Git output is unavailable".to_owned())?;
    if bytes.len() > 65536 {
        let _ = child.kill().await;
        return Err("Git output exceeds the limit".into());
    }
    if !tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .map_err(|_| "Git timed out".to_owned())?
        .map_err(|_| "Git failed".to_owned())?
        .success()
    {
        return Err("Commit or repository is unavailable".into());
    }
    Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
}

impl Tools {
    pub(super) async fn display_release(
        &self,
        origin: &AgentOrigin,
        args: Value,
    ) -> Result<(Value, String), String> {
        let args: ReleaseArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.release_number.is_none() && args.commit.is_none() {
            return Err("Provide releaseNumber or commit".into());
        }
        if args.release_number == Some(0) {
            return Err("releaseNumber must be positive".into());
        }
        if args.base_commit.is_some() && args.commit.is_none() {
            return Err("baseCommit requires commit".into());
        }
        for (field, value, limit) in [
            ("outcome", args.outcome.as_deref(), 20),
            ("backupPath", args.backup_path.as_deref(), 300),
            ("overrideReason", args.override_reason.as_deref(), 300),
            ("restart", args.restart.as_deref(), 300),
            ("tryNext", args.try_next.as_deref(), 300),
            ("note", args.note.as_deref(), 140),
        ] {
            if value.is_some_and(|value| {
                value.trim().is_empty()
                    || value.chars().count() > limit
                    || value.contains(['\n', '\r'])
            }) {
                return Err(format!(
                    "{field} must be 1 to {limit} characters on one line"
                ));
            }
        }
        let outcome = match args.outcome.as_deref() {
            Some("released") => "Released",
            Some("failed") => "Failed",
            Some("inProgress") => "Running",
            None | Some("unknown") => "Release",
            _ => return Err("outcome must be released, failed, inProgress or unknown".into()),
        };
        let root = self.display_workspace(origin).await?;
        let repo = release_directory(&root, args.repo_path.as_deref())?;
        let mut rows = Vec::new();
        let mut partial = false;
        if args.outcome.is_some() {
            rows.push(DisplayRow::KeyValue {
                key: "Outcome (agent)".into(),
                value: outcome.into(),
            });
        }
        if let Some(number) = args.release_number {
            rows.push(DisplayRow::KeyValue {
                key: "Release number (agent)".into(),
                value: number.to_string(),
            });
        }
        let resolved_commit = args.release_number.and_then(|number| {
            let path = repo.join("docs/internal/plans/work-outline/HANDOFF.md");
            let text = std::fs::read_to_string(path).ok()?;
            if text.len() > 2_000_000 {
                return None;
            }
            let marker = format!("Installed: release {number}** (");
            let candidate = text.lines().find_map(|line| {
                line.split_once(&marker).map(|(_, rest)| {
                    rest.split(|c: char| !c.is_ascii_hexdigit())
                        .next()
                        .unwrap_or("")
                })
            })?;
            commit_argument(candidate).ok().map(str::to_owned)
        });
        let mut automatic_log = None;
        if let Some(commit) = args.commit.as_deref().or(resolved_commit.as_deref()) {
            let commit = commit_argument(commit)?;
            let object = format!("{commit}^{{commit}}");
            let full = git_read(
                &repo,
                &["rev-parse", "--verify", "--end-of-options", &object],
            )
            .await?;
            if full.len() != 40 || !full.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err("Git returned an invalid commit".into());
            }
            rows.push(DisplayRow::KeyValue {
                key: "Commit".into(),
                value: full[..12].into(),
            });
            let history = if let Some(base) = args.base_commit.as_deref() {
                let base = commit_argument(base)?;
                git_read(&repo, &["merge-base", "--is-ancestor", base, &full])
                    .await
                    .map_err(|_| "baseCommit must be an ancestor of commit".to_owned())?;
                let range = format!("{base}..{full}");
                git_read(
                    &repo,
                    &[
                        "log",
                        "--first-parent",
                        "--merges",
                        "-n",
                        "40",
                        "--format=%s",
                        &range,
                    ],
                )
                .await?
            } else {
                let selected = git_read(&repo, &["show", "-s", "--format=%P%n%s", &full]).await?;
                selected_merge_subject(&selected).to_owned()
            };
            let merges: Vec<_> = history
                .lines()
                .map(|line| short(line, 200))
                .filter(|line| !line.is_empty())
                .collect();
            if merges.len() == 40 {
                partial = true;
                rows.push(DisplayRow::KeyValue {
                    key: "Merged branches".into(),
                    value: "Showing up to 40 merge commits".into(),
                });
            }
            if !merges.is_empty() {
                rows.push(DisplayRow::Checklist {
                    items: merges
                        .iter()
                        .map(|label| mast_proto::display_card::ChecklistItem {
                            label: merge_branch(label).to_owned(),
                            done: true,
                            detail: Some(label.clone()),
                        })
                        .collect(),
                });
            }
            if args.base_commit.is_none() {
                partial = true;
                rows.push(DisplayRow::KeyValue {
                    key: "Merged branches".into(),
                    value: "Only the selected commit was checked; supply baseCommit for a range"
                        .into(),
                });
            }
            let overrides = repo.join("docs/internal/perf-gate-overrides.md");
            if let Ok(text) = std::fs::read_to_string(overrides) {
                if text.len() <= 1_000_000 {
                    let used = text
                        .lines()
                        .any(|line| line.split_whitespace().any(|word| word == full));
                    rows.push(DisplayRow::KeyValue {
                        key: "Perf gate override".into(),
                        value: if used { "Used" } else { "None recorded" }.into(),
                    });
                }
            }
            automatic_log = Some(repo.join("target/release-logs").join(format!("{full}.log")));
            let stamp_path = repo.join("target/perf-gate").join(format!("{full}.json"));
            let stamp_root = root.clone();
            let stamp = tokio::task::spawn_blocking(move || {
                read_tail(&stamp_root, &stamp_path.to_string_lossy())
                    .ok()
                    .and_then(|(text, truncated)| {
                        (!truncated)
                            .then(|| serde_json::from_str::<Value>(&text).ok())
                            .flatten()
                    })
            })
            .await
            .map_err(|_| "Perf stamp read failed".to_owned())?;
            if let Some(stamp) =
                stamp.filter(|stamp| stamp["commit"].as_str() == Some(full.as_str()))
            {
                if let Some(result) = stamp["release_tests"].as_str() {
                    rows.push(DisplayRow::KeyValue {
                        key: "Release tests".into(),
                        value: short(result, 100),
                    });
                } else {
                    partial = true;
                }
                if let Some(soak) = stamp["soak"].as_object() {
                    for (key, label, unit) in [
                        ("cpu_pct", "Soak CPU", "%"),
                        ("steady_cpu_pct", "Steady CPU", "%"),
                        ("footprint_mb", "Footprint", "MB"),
                        ("git_spawns_per_min", "Git spawns", "/min"),
                    ] {
                        if let Some(after) = soak.get(key).and_then(Value::as_f64) {
                            if let Some(before) = soak
                                .get("baseline")
                                .and_then(|baseline| baseline.get(key))
                                .and_then(Value::as_f64)
                            {
                                rows.push(DisplayRow::Compare {
                                    label: label.into(),
                                    before,
                                    after,
                                    unit: unit.into(),
                                    better: mast_proto::display_card::BetterDirection::Lower,
                                });
                            } else {
                                partial = true;
                                rows.push(DisplayRow::KeyValue {
                                    key: label.into(),
                                    value: format!("{after} {unit}"),
                                });
                            }
                        } else {
                            partial = true;
                        }
                    }
                    if let Some(pass) = soak.get("pass").and_then(Value::as_bool) {
                        rows.push(DisplayRow::KeyValue {
                            key: "Soak".into(),
                            value: if pass { "Passed" } else { "Failed" }.into(),
                        });
                    } else {
                        partial = true;
                    }
                } else {
                    partial = true;
                }
            } else {
                partial = true;
            }
        } else {
            partial = true;
        }
        if let Some(path) = args.release_tests_log.or_else(|| {
            automatic_log
                .filter(|path| path.is_file())
                .map(|path| path.to_string_lossy().into_owned())
        }) {
            let root = root.clone();
            let (text, truncated) = tokio::task::spawn_blocking(move || {
                let requested = Path::new(&path);
                let requested = if requested.is_absolute() {
                    requested.to_owned()
                } else {
                    root.join(requested)
                };
                let requested = requested
                    .canonicalize()
                    .map_err(|_| "Log is unavailable".to_owned())?;
                let temp_roots = [std::env::temp_dir(), PathBuf::from("/tmp")];
                let temp_root = temp_roots
                    .iter()
                    .filter_map(|path| path.canonicalize().ok())
                    .find(|path| requested.starts_with(path));
                let allowed_root = temp_root.as_deref().unwrap_or(&root);
                read_tail_bounded(allowed_root, &requested.to_string_lossy(), 8 * 1024 * 1024)
            })
            .await
            .map_err(|_| "Log read failed".to_owned())??;
            let results = parse_test_log(&text);
            if results.suites.is_empty() || truncated || results.truncated || results.incomplete {
                partial = true;
            }
            if !results.suites.is_empty() {
                rows.push(DisplayRow::Table {
                    columns: vec![
                        "Suite".into(),
                        "Passed".into(),
                        "Failed".into(),
                        "Skipped".into(),
                    ],
                    rows: results
                        .suites
                        .into_iter()
                        .map(|suite| {
                            vec![
                                suite.name,
                                suite.passed.to_string(),
                                suite.failed.to_string(),
                                suite.skipped.to_string(),
                            ]
                        })
                        .collect(),
                });
            }
        } else {
            partial = true;
        }
        for (label, value) in [
            ("Backup (agent)", args.backup_path),
            ("Override (agent)", args.override_reason),
            ("Restart (agent)", args.restart),
            ("Try (agent)", args.try_next),
            ("Note (agent)", args.note),
        ] {
            if let Some(value) = value {
                rows.push(DisplayRow::KeyValue {
                    key: label.into(),
                    value: short(&value, 300),
                });
            }
        }
        let title = args
            .release_number
            .map(|number| format!("{outcome} · release {number}"))
            .unwrap_or_else(|| format!("{outcome} · commit"));
        let card = DisplayCard {
            version: 2,
            kind: "display_release".into(),
            state_line: title.clone(),
            rows,
        };
        card.validate()?;
        let fallback = card_fallback(&card);
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if partial { "partial" } else { "ok" });
        Ok((card, fallback))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QuestionsArgs {
    questions: Vec<QuestionInput>,
    note: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QuestionInput {
    question: String,
    options: Vec<mast_proto::display_card::DisplayOption>,
    recommended: Option<String>,
    action_id: Option<String>,
}

impl Tools {
    pub(super) fn display_questions(&self, args: Value) -> Result<(Value, String), String> {
        validate_input_size(&args)?;
        let args: QuestionsArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        if args.questions.is_empty() || args.questions.len() > 10 {
            return Err("questions must contain 1 to 10 questions".into());
        }
        if args.note.as_ref().is_some_and(|note| {
            note.trim().is_empty() || note.chars().count() > 140 || note.contains(['\n', '\r'])
        }) {
            return Err("note must be 1 to 140 characters on one line".into());
        }
        if args.questions.iter().any(|question| {
            question.question.trim().is_empty()
                || question.question.chars().count() > 300
                || question.question.contains(['\n', '\r'])
                || question.options.iter().any(|option| {
                    option.label.trim().is_empty()
                        || option.label.chars().count() > 200
                        || option.label.contains(['\n', '\r'])
                })
        }) {
            return Err(
                "question and option labels must be nonempty single lines within their limits"
                    .into(),
            );
        }
        let count = args.questions.len();
        let mut rows: Vec<_> = args
            .questions
            .into_iter()
            .map(|question| DisplayRow::Options {
                question: short(&question.question, 300),
                options: question
                    .options
                    .into_iter()
                    .map(|option| mast_proto::display_card::DisplayOption {
                        id: option.id,
                        label: short(&option.label, 200),
                    })
                    .collect(),
                recommended: question.recommended,
                action_id: question.action_id,
            })
            .collect();
        rows.push(DisplayRow::KeyValue {
            key: "Answer".into(),
            value: "Reply in chat or use Required Actions; these options are read-only".into(),
        });
        if let Some(note) = args.note {
            rows.push(DisplayRow::KeyValue {
                key: "Note (agent)".into(),
                value: short(&note, 140),
            });
        }
        let title = if count == 1 {
            "1 question needs an answer".to_owned()
        } else {
            format!("{count} questions need an answer")
        };
        let card = DisplayCard {
            version: 2,
            kind: "display_questions".into(),
            state_line: title.clone(),
            rows,
        };
        card.validate()?;
        let fallback = card_fallback(&card);
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!("partial");
        Ok((card, fallback))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompareArgs {
    title: String,
    values: Vec<CompareValue>,
    note: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CompareValue {
    label: String,
    before: f64,
    after: f64,
    unit: String,
    #[serde(default)]
    better: mast_proto::display_card::BetterDirection,
}
fn valid_note(note: &Option<String>) -> Result<(), String> {
    if note.as_ref().is_some_and(|note| {
        note.trim().is_empty() || note.chars().count() > 140 || note.contains(['\n', '\r'])
    }) {
        Err("note must be 1 to 140 characters on one line".into())
    } else {
        Ok(())
    }
}

fn validate_input_size(args: &Value) -> Result<(), String> {
    if serde_json::to_vec(args).map_or(true, |bytes| bytes.len() > 32768) {
        Err("Card input exceeds 32768 bytes".into())
    } else {
        Ok(())
    }
}
fn publish_filled_card(
    kind: &str,
    title: String,
    rows: Vec<DisplayRow>,
) -> Result<(Value, String), String> {
    let card = DisplayCard {
        version: 2,
        kind: kind.into(),
        state_line: title.clone(),
        rows,
    };
    card.validate()?;
    let fallback = card_fallback(&card);
    let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
    card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
    card["state"] = json!("agent-filled");
    Ok((card, fallback))
}

impl Tools {
    pub(super) fn display_compare(&self, args: Value) -> Result<(Value, String), String> {
        validate_input_size(&args)?;
        let args: CompareArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        valid_note(&args.note)?;
        if args.values.is_empty() || args.values.len() > 50 {
            return Err("values must contain 1 to 50 comparisons".into());
        }
        let mut rows = Vec::new();
        for value in args.values {
            rows.push(DisplayRow::Compare {
                label: mast_harness::redact::redact_secrets(&value.label),
                before: value.before,
                after: value.after,
                unit: mast_harness::redact::redact_secrets(&value.unit),
                better: value.better,
            });
        }
        if let Some(note) = args.note {
            rows.push(DisplayRow::KeyValue {
                key: "Note (agent)".into(),
                value: mast_harness::redact::redact_secrets(&note),
            });
        }
        publish_filled_card(
            "display_compare",
            mast_harness::redact::redact_secrets(&args.title),
            rows,
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkerReportArgs {
    chat_id: Option<String>,
    required_action_id: Option<String>,
    note: Option<String>,
}

fn worker_requests<'a>(node: &'a Value, output: &mut Vec<(&'a Value, &'a Value)>) {
    if output.len() >= 1000 {
        return;
    }
    for request in node["openUserActionRequests"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if output.len() == 1000 {
            break;
        }
        output.push((node, request));
    }
    for child in node["children"].as_array().into_iter().flatten() {
        worker_requests(child, output);
    }
}

impl Tools {
    pub(super) async fn display_worker_report(
        &self,
        origin: &AgentOrigin,
        args: Value,
    ) -> Result<(Value, String), String> {
        let args: WorkerReportArgs =
            serde_json::from_value(args).map_err(|error| format!("invalid arguments: {error}"))?;
        valid_note(&args.note)?;
        if args.chat_id.is_none() && args.required_action_id.is_none() {
            return Err("Provide chatId or requiredActionId".into());
        }
        if args
            .required_action_id
            .as_ref()
            .is_some_and(|id| id.len() < 6 || id.len() > 64)
        {
            return Err("requiredActionId must contain 6 to 64 characters".into());
        }
        let chat = if let Some(id) = args.chat_id.as_deref() {
            Some(
                self.reach_chat(Some(origin), id, Reach::ReadScope)
                    .await
                    .map_err(|error| error.to_string())?,
            )
        } else {
            None
        };
        let scope = self
            .zeron
            .agent_tool(agent_tool_names::DISPLAY_SCOPE, json!({}))
            .await
            .map_err(|error| error.to_string())?;
        let mut requests = Vec::new();
        worker_requests(&scope["tree"], &mut requests);
        let candidates: Vec<_> = requests
            .iter()
            .filter(|(_, request)| {
                let request_matches = args.required_action_id.as_deref().map_or_else(
                    || {
                        request["text"].as_str().is_some_and(|text| {
                            text.to_ascii_lowercase().starts_with("ready to merge:")
                        })
                    },
                    |id| {
                        request["id"]
                            .as_str()
                            .is_some_and(|candidate| candidate.starts_with(id))
                    },
                );
                request_matches
                    && chat.as_ref().is_none_or(|chat| {
                        request["originChatId"].as_str() == Some(chat.id.as_str())
                    })
            })
            .collect();
        if candidates.len() > 1 {
            return Err(
                "More than one matching Ready to merge request; provide requiredActionId".into(),
            );
        }
        if args.required_action_id.is_some() && candidates.is_empty() {
            return Err("Required Action not found in the visible item scope".into());
        }
        let candidate = candidates.first().copied();
        let chat = if let Some(chat) = chat {
            chat
        } else {
            let id = candidate
                .and_then(|(_, request)| request["originChatId"].as_str())
                .ok_or("Request has no originating chat")?;
            self.reach_chat(Some(origin), id, Reach::ReadScope)
                .await
                .map_err(|error| error.to_string())?
        };
        let title = chat
            .title
            .as_deref()
            .filter(|title| !title.trim().is_empty())
            .map(|title| short(title, 100))
            .unwrap_or_else(|| "Worker".into());
        let mut rows = Vec::new();
        if let Some(branch) = chat
            .branch
            .as_deref()
            .filter(|branch| !branch.trim().is_empty())
        {
            rows.push(DisplayRow::KeyValue {
                key: "Chat branch".into(),
                value: short(branch, 300),
            });
        }
        // The outline carries a bounded handoff, not independent commit and file facts.
        let partial = true;
        if let Some((item, request)) = candidate {
            if let Some(text) = request["text"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
            {
                let link = item["id"]
                    .as_str()
                    .filter(|_| !origin.space_id.is_empty())
                    .map(|id| mast_proto::display_card::DisplayLink {
                        title: "Open work item".into(),
                        target: format!("mast-item:{}/{id}", origin.space_id),
                    });
                rows.push(DisplayRow::Status {
                    state: mast_proto::display_card::DisplayState::Waiting,
                    label: short(text, 200),
                    detail: None,
                    link,
                });
            }
            for fact in request["facts"].as_array().into_iter().flatten().take(8) {
                if let (Some(label), Some(value)) = (fact["label"].as_str(), fact["value"].as_str())
                {
                    if !label.trim().is_empty() && !value.trim().is_empty() {
                        rows.push(DisplayRow::KeyValue {
                            key: format!("{} (worker)", short(label, 80)),
                            value: short(value, 300),
                        });
                    }
                }
            }
            if let Some(detail) = request["detail"].as_str() {
                for line in detail
                    .lines()
                    .filter(|line| !line.trim().is_empty())
                    .take(4)
                {
                    rows.push(DisplayRow::KeyValue {
                        key: "Report (worker)".into(),
                        value: short(line, 300),
                    });
                }
            }
            if request["detailTruncated"].as_bool().unwrap_or(false) {
                rows.push(DisplayRow::KeyValue {
                    key: "Report".into(),
                    value: "Only the start of the handoff is available".into(),
                });
            }
        } else {
            rows.push(DisplayRow::KeyValue {
                key: "Handoff".into(),
                value: "No open Ready to merge request found in scope".into(),
            });
        }
        if let Some(locator) = self.display_workspace_locator().await.ok().flatten() {
            rows.push(DisplayRow::Status {
                state: mast_proto::display_card::DisplayState::Neutral,
                label: title.clone(),
                detail: None,
                link: Some(mast_proto::display_card::DisplayLink {
                    title: "Open chat".into(),
                    target: format!("mast://open/chat/{}?workspace={locator}", chat.id),
                }),
            });
        }
        if let Some(note) = args.note {
            rows.push(DisplayRow::KeyValue {
                key: "Note (agent)".into(),
                value: short(&note, 140),
            });
        }
        let state_line = format!("Worker report · {title}");
        let card = DisplayCard {
            version: 2,
            kind: "display_worker_report".into(),
            state_line: state_line.clone(),
            rows,
        };
        card.validate()?;
        let fallback = card_fallback(&card);
        let mut card = serde_json::to_value(card).map_err(|error| error.to_string())?;
        card["capturedAtMillis"] = json!(chrono::Utc::now().timestamp_millis());
        card["state"] = json!(if partial { "partial" } else { "ok" });
        Ok((card, fallback))
    }
}
