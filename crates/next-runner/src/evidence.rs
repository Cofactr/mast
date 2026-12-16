use mast_next_core::{DiffFile, DiffLine, DiffLineKind, EvidenceDetails, Finding, FindingSeverity};
use std::path::Path;

pub(crate) fn git_text(path: &Path, args: &[&str]) -> Result<String, String> {
    let output = mast_harness::git_command()
        .current_dir(path)
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "git failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    String::from_utf8(output.stdout).map_err(|e| format!("git output is not UTF-8: {e}"))
}

pub(crate) fn diff(path: &Path, base: &str) -> Result<(String, EvidenceDetails), String> {
    if base.len() < 40 || !base.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid checkout base commit".into());
    }
    let range = format!("{base}...HEAD");
    let text = git_text(
        path,
        &[
            "diff",
            "--no-ext-diff",
            "--no-color",
            "--no-renames",
            &range,
            "--",
        ],
    )?;
    let mut files: Vec<DiffFile> = Vec::new();
    for line in text.lines() {
        if let Some(header) = line.strip_prefix("diff --git a/") {
            let path = header
                .split_once(" b/")
                .map(|(path, _)| path)
                .unwrap_or(header);
            files.push(DiffFile {
                path: path.into(),
                additions: 0,
                deletions: 0,
                lines: Vec::new(),
            });
        } else if let Some(file) = files.last_mut() {
            let kind = if line.starts_with("@@") {
                Some(DiffLineKind::Hunk)
            } else if line.starts_with('+') && !line.starts_with("+++") {
                file.additions += 1;
                Some(DiffLineKind::Addition)
            } else if line.starts_with('-') && !line.starts_with("---") {
                file.deletions += 1;
                Some(DiffLineKind::Deletion)
            } else if line.starts_with(' ') {
                Some(DiffLineKind::Context)
            } else {
                None
            };
            if let Some(kind) = kind {
                file.lines.push(DiffLine {
                    kind,
                    text: line.into(),
                    note: None,
                });
            }
        }
    }
    Ok((text, EvidenceDetails::Diff { files }))
}

pub(crate) fn findings(result: &str, id_prefix: &str) -> EvidenceDetails {
    let structured = crate::runner::response_object(result)
        .and_then(|value| value.get("findings").and_then(|v| v.as_array()).cloned());
    let findings = match structured {
        Some(values)
            if values
                .iter()
                .all(|v| v.get("text").and_then(|v| v.as_str()).is_some()) =>
        {
            values
                .iter()
                .enumerate()
                .map(|(index, value)| {
                    let severity = value
                        .get("severity")
                        .and_then(|v| v.as_str())
                        .and_then(|s| match s {
                            "info" => Some(FindingSeverity::Info),
                            "minor" => Some(FindingSeverity::Minor),
                            "major" | "high" => Some(FindingSeverity::Major),
                            "blocker" => Some(FindingSeverity::Blocker),
                            _ => None,
                        });
                    Finding {
                        id: format!("{id_prefix}-{index}"),
                        file: value
                            .get("file")
                            .and_then(|v| v.as_str())
                            .map(str::to_owned),
                        line: value
                            .get("line")
                            .and_then(|v| v.as_u64())
                            .and_then(|v| u32::try_from(v).ok()),
                        text: value["text"].as_str().unwrap().to_owned(),
                        severity,
                    }
                })
                .collect()
        }
        _ => vec![Finding {
            id: format!("{id_prefix}-0"),
            file: None,
            line: None,
            text: result.into(),
            severity: None,
        }],
    };
    EvidenceDetails::Findings { findings }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fenced_review_preserves_structured_findings() {
        let EvidenceDetails::Findings { findings } = findings("Review complete.\n```json\n{\"outcome\":\"approved\",\"findings\":[{\"text\":\"Check this\",\"file\":\"src/a.rs\",\"line\":4}]}\n```", "review") else { panic!("findings expected") };
        assert_eq!(findings[0].text, "Check this");
        assert_eq!(findings[0].line, Some(4));
    }

    #[test]
    fn unstructured_review_is_preserved_as_a_finding() {
        let EvidenceDetails::Findings { findings } = findings("Plain review notes", "review")
        else {
            panic!("findings expected")
        };
        assert_eq!(findings[0].text, "Plain review notes");
        assert!(findings[0].file.is_none());
    }
}
