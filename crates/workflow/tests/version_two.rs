use mast_workflow::{Definition, migrate_definition, parse_definition, render_prose, validate};
use serde_json::{Value, json};

fn preset() -> Definition {
    parse_definition(include_str!("fixtures/cofactr-project.json")).unwrap()
}
fn has(d: &Definition, code: &str) -> bool {
    validate(d).iter().any(|problem| problem.code == code)
}

#[test]
fn migration_preserves_definition_and_extensions() {
    let mut input: Value = serde_json::from_str(include_str!("fixtures/project.json")).unwrap();
    input["extension"] = json!({"untouched": true});
    input["trigger"]["extension"] = json!([1, 2]);
    input["nodes"]["design"]["extension"] = json!({"nested": null});
    input["edges"][0]["extension"] = json!({"note": "preserve"});
    input["edges"][7]["loop"]["extension"] = json!("loop");
    input["nodes"]["items"]["body"]["extension"] = json!(true);
    input["nodes"]["review"]["reviewer"]["extension"] = json!(12);
    input["nodes"]["choose"]["ask"]["extension"] = json!(null);
    let migrated_json =
        mast_workflow::migrate_document(&serde_json::to_string(&input).unwrap()).unwrap();
    let mut expected_input = input.clone();
    expected_input["version"] = json!(2);
    assert_eq!(
        serde_json::from_str::<Value>(&migrated_json).unwrap(),
        expected_input
    );
    let original: Definition = serde_json::from_value(input.clone()).unwrap();
    assert_eq!(serde_json::to_value(&original).unwrap(), input);
    let mut expected = serde_json::to_value(&original).unwrap();
    expected["version"] = json!(2);
    let migrated = migrate_definition(original).unwrap();
    assert_eq!(serde_json::to_value(&migrated).unwrap(), expected);
    let round_trip: Definition =
        serde_json::from_str(&serde_json::to_string(&migrated).unwrap()).unwrap();
    assert_eq!(serde_json::to_value(round_trip).unwrap(), expected);
    let mut legacy = migrated.clone();
    legacy.version = 1;
    legacy.nodes.get_mut("build").unwrap().stay_open = Some(true);
    let legacy = migrate_definition(legacy).unwrap();
    assert!(!has(&legacy, "invalid_stay_open"));
    let mut future = migrated;
    future.version = 3;
    assert_eq!(migrate_definition(future).unwrap_err().code, "version");
}

#[test]
fn preset_has_planner_ticket_chat_human_gates_and_prose() {
    let d = preset();
    assert!(validate(&d).is_empty(), "{:?}", validate(&d));
    assert_eq!(d.version, 2);
    assert!(d.orchestrator.is_none());
    assert_eq!(d.nodes["planning"].stay_open, Some(true));
    assert_eq!(
        d.nodes["planning"].chat_lifetime.as_deref(),
        Some("project")
    );
    assert_eq!(d.nodes["tickets"].body.as_ref().unwrap().entry, "design");
    assert_eq!(d.nodes["design"].when.as_ref().unwrap().flag, "ui");
    for (from, on, to) in [("design", "no_ui", "implement"), ("design", "designed", "ticket-choose-design"), ("ticket-choose-design", "chosen", "implement"), ("implement", "pushed", "ask-pr")] {
        assert!(d.edges.iter().any(|e| e.from == from && e.on == on && e.to == to));
    }
    assert_eq!(d.nodes["planning"].chat_key.as_deref(), Some("planner"));
    for node in ["implement", "design", "open-pr"] {
        assert_eq!(d.nodes[node].chat_key.as_deref(), Some("ticket"));
    }
    assert_eq!(
        d.nodes["review"].reviewer.as_ref().unwrap().kind,
        "agent-then-human"
    );
    for gate in [
        "answer-questions",
        "choose-design",
        "approve-plan",
        "ask-pr",
        "review",
        "ready",
    ] {
        assert!(d.nodes.contains_key(gate), "{gate}");
    }
    let text = render_prose(&d);
    for fragment in [
        "stays open until the project ends",
        "shared chat ‘ticket’",
        "Plan changes are sent to ‘Planning’",
        "Choose a design",
        "Approve plan",
        "Ready for review",
        "Ready to merge",
    ] {
        assert!(text.contains(fragment), "{fragment}");
    }
}

#[test]
fn signal_requires_per_ticket_source_and_stay_open_ancestor() {
    let mut d = preset();
    d.signals.as_mut().unwrap()[0].to = "approve-plan".into();
    assert!(has(&d, "invalid_signal_target"));
    let mut d = preset();
    d.signals.as_mut().unwrap()[0].from = "planning".into();
    assert!(has(&d, "invalid_signal_target"));
    let mut d = preset();
    d.nodes.get_mut("planning").unwrap().stay_open = Some(false);
    assert!(has(&d, "invalid_signal_target"));
    let mut d = preset();
    d.nodes.get_mut("tickets").unwrap().over = Some("alerts".into());
    d.nodes
        .get_mut("tickets")
        .unwrap()
        .body
        .as_mut()
        .unwrap()
        .scope = None;
    assert!(has(&d, "invalid_signal_target"));
    let mut d = preset();
    d.signals.as_mut().unwrap()[0].payload.kind = "other".into();
    assert!(has(&d, "invalid_signal_payload"));
}

#[test]
fn stay_open_is_unique_with_explicit_project_lifetime() {
    let mut d = preset();
    let mut another = d.nodes["planning"].clone();
    another.title = "Second planner".into();
    d.nodes.insert("another".into(), another);
    d.nodes.get_mut("approve-plan").unwrap().outcomes = Some(
        vec!["approved", "second"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
    );
    d.edges.push(
        serde_json::from_value(json!({"from":"approve-plan","on":"second","to":"another"}))
            .unwrap(),
    );
    assert!(has(&d, "duplicate_stay_open"));
    let mut d = preset();
    d.nodes.get_mut("planning").unwrap().chat_lifetime = Some("ticket".into());
    assert!(has(&d, "invalid_stay_open"));
}

#[test]
fn parameters_require_unique_choices_and_valid_default() {
    let mut d = preset();
    d.nodes.get_mut("planning").unwrap().model = Some("${plannerModel}".into());
    assert!(!has(&d, "unknown_parameter"));
    let mut d = preset();
    d.parameters
        .as_mut()
        .unwrap()
        .get_mut("plannerModel")
        .unwrap()
        .default = "missing".into();
    assert!(has(&d, "invalid_parameter"));
    let mut d = preset();
    d.parameters
        .as_mut()
        .unwrap()
        .get_mut("ticketModel")
        .unwrap()
        .choices
        .push("terra".into());
    assert!(has(&d, "invalid_parameter"));
    let mut d = preset();
    d.nodes.get_mut("planning").unwrap().model = Some("${missing}".into());
    assert!(has(&d, "unknown_parameter"));
}

#[test]
fn automatic_gates_and_agent_only_reviews_do_not_make_open_loops_safe() {
    let mut d = preset();
    d.nodes
        .get_mut("answer-questions")
        .unwrap()
        .approve
        .as_mut()
        .unwrap()
        .by = "rule:allow".into();
    assert!(has(&d, "open_loop_without_human"));
    let mut d = preset();
    d.nodes
        .get_mut("review")
        .unwrap()
        .reviewer
        .as_mut()
        .unwrap()
        .kind = "agent".into();
    d.nodes
        .get_mut("ask-pr")
        .unwrap()
        .approve
        .as_mut()
        .unwrap()
        .by = "rule:allow".into();
    assert!(has(&d, "open_loop_without_human"));
}

#[test]
fn preset_prose_snapshot() {
    let path = "tests/fixtures/cofactr-project.prose.txt";
    let prose = render_prose(&preset());
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        std::fs::write(path, &prose).unwrap();
    }
    assert_eq!(prose, std::fs::read_to_string(path).unwrap());
}

#[test]
fn every_v1_fixture_migrates_without_other_json_changes() {
    for name in ["project", "issues", "coordinator", "review"] {
        let text = std::fs::read_to_string(format!("tests/fixtures/{name}.json")).unwrap();
        let mut expected: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(expected["version"], json!(1));
        expected["version"] = json!(2);
        let actual: Value =
            serde_json::from_str(&mast_workflow::migrate_document(&text).unwrap()).unwrap();
        assert_eq!(actual, expected, "{name}");
        let typed: Definition = serde_json::from_value(actual).unwrap();
        assert!(
            validate(&typed).is_empty(),
            "{name}: {:?}",
            validate(&typed)
        );
    }
}
