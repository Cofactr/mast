use mast_next_core::{Store, Workflow, WorkflowVersion};

#[test]
fn upgrade_records_a_normal_version_operation_and_preserves_other_workflows() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let definition =
        mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v1.json"))
            .unwrap();
    let workflow = Workflow {
        id: "cofactr-project".into(),
        name: "Cofactr project".into(),
    };
    let version = WorkflowVersion {
        id: "cofactr-project-initial".into(),
        workflow_id: workflow.id.clone(),
        definition,
        layout: None,
    };
    store
        .seed_workflow_if_empty("seed-cofactr-workflow", workflow, version.clone())
        .unwrap();
    let other = Workflow {
        id: "other".into(),
        name: "Other".into(),
    };
    let other_version = WorkflowVersion {
        id: "other-v1".into(),
        workflow_id: other.id.clone(),
        ..version.clone()
    };
    store
        .create_workflow("create-other", other.clone(), other_version.clone())
        .unwrap();
    store.upgrade_seeded_cofactr().unwrap();
    store.upgrade_seeded_cofactr().unwrap();
    let library = store.workflow_library().unwrap();
    assert!(library.workflows.contains(&other));
    assert!(library.versions.contains(&other_version));
    assert!(library.versions.contains(&version));
    assert_eq!(
        library
            .versions
            .iter()
            .filter(|v| v.workflow_id == "cofactr-project")
            .count(),
        2
    );
    let db = rusqlite::Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let command: String = db
        .query_row(
            "SELECT command FROM operations WHERE id='upgrade-seeded-cofactr-v2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let payload: serde_json::Value = serde_json::from_str(&command).unwrap();
    assert_eq!(payload[0], "save_workflow_version");
    assert_eq!(payload[1]["id"], "cofactr-project-v2");
}
