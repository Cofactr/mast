//! Typed, bounded display-card snapshots shared by the engine and UI.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayCard {
    pub version: u8,
    pub kind: String,
    pub state_line: String,
    #[serde(default)]
    pub rows: Vec<DisplayRow>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DisplayRow {
    Status {
        state: DisplayState,
        label: String,
        detail: Option<String>,
        link: Option<DisplayLink>,
    },
    KeyValue {
        key: String,
        value: String,
    },
    Progress {
        label: String,
        done: u64,
        total: u64,
        elapsed: Option<String>,
        eta: Option<String>,
    },
    Table {
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Checklist {
        items: Vec<ChecklistItem>,
    },
    Compare {
        label: String,
        before: f64,
        after: f64,
        unit: String,
        #[serde(default)]
        better: BetterDirection,
    },
    Options {
        question: String,
        options: Vec<DisplayOption>,
        recommended: Option<String>,
        action_id: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_rows_round_trip_and_validate() {
        let card = DisplayCard {
            version: 2,
            kind: "show".into(),
            state_line: "Results".into(),
            rows: vec![
                DisplayRow::Status {
                    state: DisplayState::Working,
                    label: "Build".into(),
                    detail: None,
                    link: None,
                },
                DisplayRow::KeyValue {
                    key: "Branch".into(),
                    value: "feature".into(),
                },
                DisplayRow::Progress {
                    label: "Tests".into(),
                    done: 1,
                    total: 2,
                    elapsed: None,
                    eta: None,
                },
                DisplayRow::Table {
                    columns: vec!["Name".into()],
                    rows: vec![vec!["Value".into()]],
                },
                DisplayRow::Checklist {
                    items: vec![ChecklistItem {
                        label: "Tests".into(),
                        done: true,
                        detail: None,
                    }],
                },
                DisplayRow::Compare {
                    label: "Time".into(),
                    before: 3.0,
                    after: 2.0,
                    unit: "s".into(),
                    better: BetterDirection::Neutral,
                },
                DisplayRow::Options {
                    question: "Choose".into(),
                    options: vec![
                        DisplayOption {
                            id: "a".into(),
                            label: "A".into(),
                        },
                        DisplayOption {
                            id: "b".into(),
                            label: "B".into(),
                        },
                    ],
                    recommended: Some("a".into()),
                    action_id: None,
                },
            ],
        };
        assert_eq!(card.validate(), Ok(()));
        let encoded = serde_json::to_value(&card).unwrap();
        assert_eq!(encoded["rows"][6]["actionId"], serde_json::Value::Null);
        assert_eq!(
            serde_json::from_value::<DisplayCard>(encoded).unwrap(),
            card
        );
    }

    #[test]
    fn rejects_invalid_tables_progress_and_options() {
        let mut card = DisplayCard {
            version: 2,
            kind: "show".into(),
            state_line: "Results".into(),
            rows: vec![DisplayRow::Table {
                columns: vec!["A".into()],
                rows: vec![vec![]],
            }],
        };
        assert!(card.validate().unwrap_err().contains("/rows/0/rows/0"));
        card.rows = vec![DisplayRow::Progress {
            label: "Tests".into(),
            done: 2,
            total: 1,
            elapsed: None,
            eta: None,
        }];
        assert!(card.validate().is_err());
        card.rows = vec![DisplayRow::Options {
            question: "Choose".into(),
            options: vec![
                DisplayOption {
                    id: "a".into(),
                    label: "A".into(),
                },
                DisplayOption {
                    id: "a".into(),
                    label: "B".into(),
                },
            ],
            recommended: None,
            action_id: None,
        }];
        assert!(card.validate().unwrap_err().contains("duplicate"));
        card.rows = vec![DisplayRow::Table {
            columns: vec!["Column".into(); 7],
            rows: vec![vec![String::new(); 7]; 172],
        }];
        assert!(card.validate().unwrap_err().contains("1200 table cells"));
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BetterDirection {
    Lower,
    Higher,
    #[default]
    Neutral,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DisplayState {
    Working,
    Waiting,
    Failed,
    Done,
    Idle,
    Neutral,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DisplayLink {
    pub title: String,
    pub target: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChecklistItem {
    pub label: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DisplayOption {
    pub id: String,
    pub label: String,
}

impl DisplayCard {
    /// Reject oversized or malformed cards before storage and rendering.
    pub fn validate(&self) -> Result<(), String> {
        fn field(value: &str, path: &str, limit: usize) -> Result<(), String> {
            if value.trim().is_empty()
                || value.chars().count() > limit
                || value.contains(['\n', '\r'])
            {
                return Err(format!(
                    "{path}: expected 1 to {limit} characters on one line"
                ));
            }
            Ok(())
        }
        if serde_json::to_vec(self).map_or(true, |bytes| bytes.len() > 32768) {
            return Err("/: card exceeds 32768 bytes".into());
        }
        if self.version != 2 {
            return Err("/version: expected 2".into());
        }
        field(&self.kind, "/kind", 64)?;
        field(&self.state_line, "/stateLine", 200)?;
        if self.rows.len() > 100 {
            return Err("/rows: maximum 100 rows".into());
        }
        let mut table_cells = 0usize;
        for (index, row) in self.rows.iter().enumerate() {
            let path = format!("/rows/{index}");
            match row {
                DisplayRow::Status {
                    label,
                    detail,
                    link,
                    ..
                } => {
                    field(label, &format!("{path}/label"), 200)?;
                    if let Some(detail) = detail {
                        field(detail, &format!("{path}/detail"), 300)?;
                    }
                    if let Some(link) = link {
                        field(&link.title, &format!("{path}/link/title"), 200)?;
                        field(&link.target, &format!("{path}/link/target"), 2048)?;
                        if !["mast://", "mast-item:", "mast-artifact:", "https://"]
                            .iter()
                            .any(|prefix| link.target.starts_with(prefix))
                        {
                            return Err(format!("{path}/link/target: unsupported link"));
                        }
                    }
                }
                DisplayRow::KeyValue { key, value } => {
                    field(key, &format!("{path}/key"), 100)?;
                    field(value, &format!("{path}/value"), 300)?;
                }
                DisplayRow::Progress {
                    label,
                    done,
                    total,
                    elapsed,
                    eta,
                } => {
                    field(label, &format!("{path}/label"), 200)?;
                    if *total == 0 || done > total {
                        return Err(format!("{path}: progress must be between zero and total"));
                    }
                    for (name, value) in [("elapsed", elapsed), ("eta", eta)] {
                        if let Some(value) = value {
                            field(value, &format!("{path}/{name}"), 100)?;
                        }
                    }
                }
                DisplayRow::Table { columns, rows } => {
                    table_cells =
                        table_cells.saturating_add(columns.len().saturating_mul(rows.len()));
                    if table_cells > 1200 {
                        return Err(format!("{path}: card allows at most 1200 table cells"));
                    }
                    if columns.is_empty() || columns.len() > 12 || rows.len() > 200 {
                        return Err(format!(
                            "{path}: table allows 1 to 12 columns and at most 200 rows"
                        ));
                    }
                    for (i, column) in columns.iter().enumerate() {
                        field(column, &format!("{path}/columns/{i}"), 100)?;
                    }
                    for (i, row) in rows.iter().enumerate() {
                        if row.len() != columns.len() {
                            return Err(format!("{path}/rows/{i}: column count differs"));
                        }
                        for (j, cell) in row.iter().enumerate() {
                            if !cell.is_empty() {
                                field(cell, &format!("{path}/rows/{i}/{j}"), 300)?;
                            }
                        }
                    }
                }
                DisplayRow::Checklist { items } => {
                    if items.len() > 100 {
                        return Err(format!("{path}/items: maximum 100 items"));
                    }
                    for (i, item) in items.iter().enumerate() {
                        field(&item.label, &format!("{path}/items/{i}/label"), 200)?;
                        if let Some(detail) = &item.detail {
                            field(detail, &format!("{path}/items/{i}/detail"), 300)?;
                        }
                    }
                }
                DisplayRow::Compare {
                    label,
                    before,
                    after,
                    unit,
                    ..
                } => {
                    field(label, &format!("{path}/label"), 200)?;
                    if !unit.is_empty() {
                        field(unit, &format!("{path}/unit"), 40)?;
                    }
                    if !before.is_finite() || !after.is_finite() || !(after - before).is_finite() {
                        return Err(format!("{path}: numbers must be finite"));
                    }
                }
                DisplayRow::Options {
                    question,
                    options,
                    recommended,
                    action_id,
                } => {
                    field(question, &format!("{path}/question"), 300)?;
                    if !(2..=5).contains(&options.len()) {
                        return Err(format!("{path}/options: expected 2 to 5 options"));
                    }
                    let mut ids = std::collections::HashSet::new();
                    for (i, option) in options.iter().enumerate() {
                        field(&option.id, &format!("{path}/options/{i}/id"), 64)?;
                        field(&option.label, &format!("{path}/options/{i}/label"), 200)?;
                        if !ids.insert(&option.id) {
                            return Err(format!("{path}/options/{i}/id: duplicate"));
                        }
                    }
                    if recommended.as_ref().is_some_and(|id| !ids.contains(id)) {
                        return Err(format!("{path}/recommended: option not found"));
                    }
                    if let Some(id) = action_id {
                        field(id, &format!("{path}/actionId"), 64)?;
                    }
                }
            }
        }
        Ok(())
    }
}
