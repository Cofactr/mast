use mast_workflow::*;
use serde_json::json;

fn fixture(name: &str) -> Definition {
    serde_json::from_str(&std::fs::read_to_string(format!("tests/fixtures/{name}.json")).unwrap())
        .unwrap()
}
#[test]
fn cofactr_preset_round_trips_a_patch_without_losing_extensions() {
    let mut value: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/cofactr-project.json")).unwrap();
    value["nodes"]["implement"]["extension"] = json!({"retained": true});
    let d: Definition = serde_json::from_value(value).unwrap();
    assert!(validate(&d).is_empty(), "{:?}", validate(&d));
    assert!(!render_prose(&d).is_empty());
    let changed = apply_patch(
        &d,
        &[PatchOperation {
            op: "replace".into(),
            path: "/nodes/implement/title".into(),
            value: Some(json!("Build it")),
        }],
    )
    .unwrap();
    let round_trip: Definition =
        serde_json::from_str(&serde_json::to_string(&changed).unwrap()).unwrap();
    assert_eq!(round_trip.nodes["implement"].title, "Build it");
    assert_eq!(
        round_trip.nodes["implement"].extra["extension"],
        json!({"retained": true})
    );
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
        extra: Default::default(),
    });
    let codes: Vec<_> = validate(&d).into_iter().map(|p| p.code).collect();
    assert!(codes.contains(&"unknown_kind".into()));
    assert!(codes.contains(&"missing_outcome_edge".into()));
    assert!(codes.contains(&"uncapped_cycle".into()));
}
#[test]
fn request_keys_are_bounded_and_parseable() {
    let key = request_key(&"a".repeat(200), "node:one", "item");
    assert_eq!(key, "wf:h5e49e11f8fafe00298:h5e5cc658440f0f7823:item");
    let hashed_part = parse_request_key(&key).unwrap().0;
    assert_ne!(
        request_key(&"a".repeat(200), "node", "item"),
        request_key(hashed_part, "node", "item")
    );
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

#[test]
fn review_position_requires_every_path_to_agree() {
    let mut value = serde_json::to_value(fixture("issues")).unwrap();
    value["nodes"]["review"]["outcomes"] = json!(["approved", "skip"]);
    value["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from":"review", "on":"skip", "to":"item-end"}));
    let d: Definition = serde_json::from_value(value).unwrap();
    assert_eq!(review_position(&d, "review"), ReviewPosition::Ambiguous);
    assert!(
        validate(&d)
            .iter()
            .any(|p| p.code == "ambiguous_review_position")
    );
}

#[test]
fn patches_support_root_and_json_pointer_escapes() {
    let d = fixture("project");
    let root = PatchOperation {
        op: "replace".into(),
        path: "".into(),
        value: Some(serde_json::to_value(&d).unwrap()),
    };
    assert_eq!(apply_patch(&d, &[root]).unwrap(), d);
    let operations: Vec<PatchOperation> = serde_json::from_value(json!([
        {"op":"add", "path":"/a~1b", "value":{"~key":1}},
        {"op":"replace", "path":"/a~1b/~0key", "value":2},
        {"op":"add", "path":"/edges/-", "value":{"from":"item-end","on":"none","to":"end"}},
        {"op":"remove", "path":format!("/edges/{}", d.edges.len())}
    ]))
    .unwrap();
    let result = apply_patch(&d, &operations).unwrap();
    assert_eq!(result.extra["a/b"]["~key"], json!(2));
    let invalid: Vec<PatchOperation> =
        serde_json::from_value(json!([{"op":"remove", "path":"/edges/01"}])).unwrap();
    assert!(matches!(
        apply_patch(&d, &invalid),
        Err(PatchError::Operation { .. })
    ));
}

#[test]
fn rejects_unknown_values_and_duplicate_edges() {
    let mut d = fixture("issues");
    d.nodes.get_mut("merge").unwrap().tp = Some("guess".into());
    d.nodes.get_mut("merge").unwrap().inputs = Some(vec!["mystery".into()]);
    d.edges.push(d.edges[0].clone());
    let codes: Vec<_> = validate(&d).into_iter().map(|p| p.code).collect();
    for code in [
        "unknown_gate_type",
        "unknown_input",
        "duplicate_outcome_edge",
    ] {
        assert!(codes.iter().any(|c| c == code));
    }
}

#[test]
fn loop_exits_and_body_entries_are_reachable() {
    let mut d = fixture("issues");
    assert!(validate(&d).is_empty(), "{:?}", validate(&d));
    let mut cyclic_exit = d.clone();
    cyclic_exit
        .edges
        .iter_mut()
        .find(|e| e.from == "ci" && e.on == "failed")
        .unwrap()
        .loop_rule
        .as_mut()
        .unwrap()
        .on_cap = Some("build".into());
    assert!(
        validate(&cyclic_exit)
            .iter()
            .any(|p| p.code == "uncapped_cycle")
    );
    d.edges
        .iter_mut()
        .find(|e| e.from == "ci" && e.on == "failed")
        .unwrap()
        .loop_rule = None;
    assert!(validate(&d).iter().any(|p| p.code == "uncapped_cycle"));
    assert!(
        validate(&d)
            .iter()
            .any(|p| p.code == "unreachable" && p.node.as_deref() == Some("escalate"))
    );
}

#[test]
fn duplicate_id_is_a_structured_parse_problem() {
    let text = r#"{"version":1,"name":"sample","title":"Sample","trigger":{"kind":"none"},"start":"a","nodes":{"a":{"kind":"end","title":"First"},"a":{"kind":"end","title":"Second"}},"edges":[]}"#;
    let problem = parse_definition(text).unwrap_err();
    assert_eq!(problem.code, "duplicate_id");
    assert_eq!(problem.node.as_deref(), Some("a"));
}

#[test]
fn open_loops_require_a_human_on_every_cycle() {
    let mut d = fixture("cofactr-project");
    let loops: Vec<_> = d
        .edges
        .iter()
        .filter(|edge| {
            edge.loop_rule
                .as_ref()
                .is_some_and(|rule| rule.open == Some(true))
        })
        .map(|edge| edge.from.clone())
        .collect();
    assert_eq!(loops.len(), 3);
    assert!(
        validate(&d)
            .iter()
            .all(|p| p.code != "open_loop_without_human")
    );
    // Remove the human touchpoint from the first cycle, preserving its graph.
    let node = d.nodes.get_mut("answer-questions").unwrap();
    node.kind = "agent".into();
    node.ask = None;
    assert!(
        validate(&d)
            .iter()
            .any(|p| p.code == "open_loop_without_human"
                && p.node.as_deref() == Some("answer-questions"))
    );
    let rule = d
        .edges
        .iter_mut()
        .find(|edge| edge.from == "answer-questions")
        .unwrap()
        .loop_rule
        .as_mut()
        .unwrap();
    rule.open = None;
    assert!(validate(&d).iter().any(|p| p.code == "invalid_loop"));
    let rule = d
        .edges
        .iter_mut()
        .find(|edge| edge.from == "answer-questions")
        .unwrap()
        .loop_rule
        .as_mut()
        .unwrap();
    rule.cap = Some(3);
    assert!(validate(&d).iter().any(|p| p.code == "invalid_loop"));
    let rule = d
        .edges
        .iter_mut()
        .find(|edge| edge.from == "answer-questions")
        .unwrap()
        .loop_rule
        .as_mut()
        .unwrap();
    rule.on_cap = Some("approve-plan".into());
    assert!(validate(&d).iter().all(|p| p.code != "invalid_loop"));
}
