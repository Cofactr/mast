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
        3
    );
    assert!(library.versions.iter().any(|version| version.id == "cofactr-project-v3"));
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

#[test]
fn legacy_store_with_preset_upgrade_migrates_and_replays() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let workflow = Workflow {
        id: "cofactr-project".into(),
        name: "Cofactr project".into(),
    };
    let version = WorkflowVersion {
        id: "cofactr-project-initial".into(),
        workflow_id: workflow.id.clone(),
        definition: mast_workflow::parse_definition(include_str!(
            "../fixtures/cofactr-project-v1.json"
        ))
        .unwrap(),
        layout: None,
    };
    store
        .seed_workflow_if_empty("seed-cofactr-workflow", workflow.clone(), version.clone())
        .unwrap();
    store.upgrade_seeded_cofactr().unwrap();
    let expected = store.workflow_library().unwrap();
    let revision = store.global_snapshot().unwrap().revision;
    drop(store);
    let db = rusqlite::Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let mut state = serde_json::json!({"revision":0,"projects":{},"workflows":{},"versions":{},"tickets":{},"dependencies":[],"runs":{},"executions":{},"asks":{},"evidence":{},"reviews":{},"events":{}});
    {
        let mut query = db
            .prepare("SELECT collection,id,json FROM records ORDER BY collection,id")
            .unwrap();
        let rows = query
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .unwrap();
        for row in rows {
            let (collection, id, json) = row.unwrap();
            let value: serde_json::Value = serde_json::from_str(&json).unwrap();
            if collection == "state" {
                state[&id] = value;
            } else {
                state[&collection][&id] = value;
            }
        }
    }
    db.execute(
        "INSERT INTO state(id,json) VALUES(1,?1)",
        [state.to_string()],
    )
    .unwrap();
    db.execute("DELETE FROM records", []).unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    drop(db);
    for _ in 0..2 {
        let mut store = Store::open(dir.path()).unwrap();
        let actual = store.workflow_library().unwrap();
        assert_eq!(actual.workflows, expected.workflows);
        assert_eq!(actual.versions, expected.versions);
        store
            .seed_workflow_if_empty("seed-cofactr-workflow", workflow.clone(), version.clone())
            .unwrap();
        store.upgrade_seeded_cofactr().unwrap();
        assert_eq!(store.global_snapshot().unwrap().revision, revision);
    }
}
