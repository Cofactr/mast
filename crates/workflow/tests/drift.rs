//! The TypeScript validator (apps/mast-next/src/workflow/validate.ts) must say the same things as this crate.
//! This test computes the problems for a fixed set of cases and compares them with a checked-in fixture;
//! `validate.test.ts` computes the same cases in TypeScript and compares them with the same file.
//! Regenerate the fixture with `UPDATE_FIXTURES=1 cargo test -p mast-workflow --test drift`.
use mast_workflow::*;
use serde_json::{Value, json};

fn fixture(name: &str) -> Definition {
    serde_json::from_str(&std::fs::read_to_string(format!("tests/fixtures/{name}.json")).unwrap())
        .unwrap()
}
fn problems(d: &Definition) -> Value {
    let mut rows: Vec<(String, Option<String>, String)> = validate(d)
        .into_iter()
        .map(|p| (p.code, p.node, p.message))
        .collect();
    rows.sort();
    Value::Array(
        rows.into_iter()
            .map(|(code, node, message)| json!({"code": code, "node": node, "message": message}))
            .collect(),
    )
}
fn cases() -> Vec<(&'static str, Definition)> {
    let mut out = Vec::new();
    for name in ["project", "issues", "coordinator", "review"] {
        out.push((name, fixture(name)));
    }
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
    out.push(("project-broken", d));
    let mut d = fixture("issues");
    d.nodes.get_mut("merge").unwrap().tp = Some("guess".into());
    d.nodes.get_mut("merge").unwrap().inputs = Some(vec!["mystery".into()]);
    d.edges.push(d.edges[0].clone());
    out.push(("issues-bad-values", d));
    let mut d = fixture("issues");
    d.edges
        .iter_mut()
        .find(|e| e.from == "ci" && e.on == "failed")
        .unwrap()
        .loop_rule
        .as_mut()
        .unwrap()
        .on_cap = Some("build".into());
    out.push(("issues-cyclic-exit", d));
    let mut d = fixture("issues");
    d.edges
        .iter_mut()
        .find(|e| e.from == "ci" && e.on == "failed")
        .unwrap()
        .loop_rule = None;
    out.push(("issues-uncapped-loop", d));
    let mut d = fixture("issues");
    d.start = "nowhere".into();
    out.push(("issues-missing-start", d));
    out
}
#[test]
fn validator_problems_match_the_checked_in_fixture() {
    let mut actual = serde_json::Map::new();
    for (name, d) in cases() {
        actual.insert(name.into(), problems(&d));
    }
    let actual = Value::Object(actual);
    let path = "tests/fixtures/problems.json";
    if std::env::var("UPDATE_FIXTURES").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
    }
    let expected: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        actual, expected,
        "run with UPDATE_FIXTURES=1 to regenerate, then check the TypeScript test"
    );
}
