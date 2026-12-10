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
        4
    );
    assert!(library.versions.iter().any(|version| version.id == "cofactr-project-v3"));
    assert!(library.versions.iter().any(|version| version.id == "cofactr-project-v4"));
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

#[test]
fn preset_upgrade_and_later_versions_follow_creation_order() {
    let directory = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    let workflow = Workflow { id: "cofactr-project".into(), name: "Cofactr project".into() };
    let initial = WorkflowVersion { id: "cofactr-project-initial".into(), workflow_id: workflow.id.clone(), definition: mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v1.json")).unwrap(), layout: None };
    store.seed_workflow_if_empty("seed-cofactr-workflow", workflow, initial.clone()).unwrap();
    store.upgrade_seeded_cofactr().unwrap();
    let library = store.workflow_library().unwrap();
    let versions: Vec<_> = library.versions.iter().filter(|v| v.workflow_id == "cofactr-project").collect();
    assert_eq!(versions.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(), vec!["cofactr-project-initial", "cofactr-project-v2", "cofactr-project-v3", "cofactr-project-v4"]);
    let latest = versions.last().unwrap();
    store.create_project_record("latest-project", "Latest", root.path().to_str().unwrap(), Some(&latest.id), "create-latest").unwrap();
    assert_eq!(store.project_workflow("latest-project").unwrap().unwrap().version_id, "cofactr-project-v4");
    store.create_project_record("older-project", "Older", root.path().to_str().unwrap(), Some(&initial.id), "create-older").unwrap();
    let preview = store.preview_project_workflow("older-project", &latest.id, vec![]).unwrap();
    assert_eq!(preview.current.as_ref().unwrap().version_id, initial.id);
    store.set_project_workflow("upgrade-project", "older-project", Some(&initial.id), &latest.id, vec![], &latest.id).unwrap();
    assert_eq!(store.project_workflow("older-project").unwrap().unwrap().effective_definition, latest.definition);
    let mut newer = (*latest).clone(); newer.id = "000-newer".into();
    store.save_workflow_version("save-newer", newer.clone()).unwrap();
    drop(store);
    let store = Store::open(directory.path()).unwrap();
    assert_eq!(store.workflow_library().unwrap().versions.iter().filter(|v| v.workflow_id == "cofactr-project").last().unwrap().id, newer.id);
}
