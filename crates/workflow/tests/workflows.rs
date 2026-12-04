use mast_workflow::*;
use serde_json::json;

fn fixture(name: &str) -> Definition {
    serde_json::from_str(&std::fs::read_to_string(format!("tests/fixtures/{name}.json")).unwrap())
        .unwrap()
}
#[test]
fn prose_snapshots() {
    for name in ["project", "issues", "coordinator", "review"] {
        let d = fixture(name);
        assert_eq!(
            render_prose(&d),
            std::fs::read_to_string(format!("tests/fixtures/{name}.prose.txt")).unwrap()
        );
        assert_eq!(
            managed_instructions(&d),
            std::fs::read_to_string(format!("tests/fixtures/{name}.instructions.txt")).unwrap()
        );
    }
}
#[test]
fn graph_facts_and_validation() {
    let d = fixture("project");
    assert_eq!(board_columns(&d, "items"), ["Design", "Build", "Review"]);
    assert_eq!(review_position(&d, "review"), ReviewPosition::AfterPr);
    assert!(validate(&d).is_empty(), "{:?}", validate(&d));
    let d = fixture("issues");
    assert_eq!(review_position(&d, "review"), ReviewPosition::BeforePr);
    assert!(validate(&d).is_empty(), "{:?}", validate(&d));
}
#[test]
fn validation_reports_graph_problems() {
    let mut d = fixture("project");
    d.nodes.get_mut("design").unwrap().kind = "unknown".into();
    d.nodes.get_mut("build").unwrap().outcomes = Some(vec!["missing".into()]);
    d.edges.push(Edge {
        from: "pr".into(),
        on: "again".into(),
        to: "build".into(),
        loop_rule: None,
    });
    let codes: Vec<_> = validate(&d).into_iter().map(|p| p.code).collect();
    assert!(codes.contains(&"unknown_kind".into()));
    assert!(codes.contains(&"missing_outcome_edge".into()));
    assert!(codes.contains(&"uncapped_cycle".into()));
}
#[test]
fn request_keys_are_bounded_and_parseable() {
    let key = request_key(&"a".repeat(200), "node:one", "item");
    assert_eq!(key, "wf:5e49e11f8fafe002989:5e5cc658440f0f78234:item");
    assert!(key.len() <= 64);
    assert!(parse_request_key(&key).is_some());
    assert!(parse_request_key("wf:a:b:c:d").is_none());
}
#[test]
fn patches_are_atomic_and_validated() {
    let d = fixture("project");
    let result = apply_patch(
        &d,
        &[PatchOperation {
            op: "replace".into(),
            path: "/title".into(),
            value: Some(json!("Changed")),
        }],
    )
    .unwrap();
    assert_eq!(result.title, "Changed");
    assert_eq!(d.title, "Project");
    let operation: PatchOperation =
        serde_json::from_value(json!({"op":"add","path":"/description","value":null})).unwrap();
    assert_eq!(
        apply_patch(&d, &[operation])
            .unwrap()
            .extra
            .get("description"),
        Some(&serde_json::Value::Null)
    );
    assert!(matches!(
        apply_patch(
            &d,
            &[PatchOperation {
                op: "remove".into(),
                path: "/nodes/design".into(),
                value: None
            }]
        ),
        Err(PatchError::Validation(_))
    ));
}

#[test]
fn duplicate_node_ids_are_rejected_during_deserialization() {
    let text = r#"{"version":1,"name":"sample","title":"Sample","trigger":{"kind":"none"},"start":"a","nodes":{"a":{"kind":"end","title":"First"},"a":{"kind":"end","title":"Second"}},"edges":[]}"#;
    assert!(
        serde_json::from_str::<Definition>(text)
            .unwrap_err()
            .to_string()
            .contains("duplicate node id: a")
    );
}

#[test]
fn existing_pull_request_needs_no_creation_step() {
    assert!(validate(&fixture("review")).is_empty());
}
