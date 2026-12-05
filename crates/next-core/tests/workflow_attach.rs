use mast_next_core::*;
use serde_json::json;

fn definition() -> mast_workflow::Definition {
    mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap()
}
fn import_plan() -> ImportPlan {
    ImportPlan {
        project: serde_json::from_value(
            json!({"id":"imported","name":"Imported","workflowId":"placeholder"}),
        )
        .unwrap(),
        workflow: Workflow {
            id: "placeholder".into(),
            name: "Imported project".into(),
        },
        version: WorkflowVersion {
            id: "placeholder-version".into(),
            workflow_id: "placeholder".into(),
            definition: definition(),
            layout: None,
        },
        tickets: vec![],
        dependencies: vec![],
    }
}
fn preset() -> (Workflow, WorkflowVersion) {
    (
        Workflow {
            id: "preset".into(),
            name: "Cofactr".into(),
        },
        WorkflowVersion {
            id: "preset-version".into(),
            workflow_id: "preset".into(),
            definition: definition(),
            layout: None,
        },
    )
}
#[test]
fn imported_project_is_unattached_until_preset_is_attached() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    store.apply_project_import(import_plan(), "import").unwrap();
    assert!(store.project_workflow("imported").unwrap().is_none());
    assert!(store.workflow_library().unwrap().workflows.is_empty());
    let snapshot = store.project_snapshot("imported").unwrap();
    assert!(snapshot.workflow_versions.is_empty());
    assert!(snapshot.project_workflow.is_none());
    let run: Run = serde_json::from_value(json!({"id":"run","projectId":"imported","ticketId":null,"workflowVersionId":"placeholder-version","title":"Run","state":"queued","currentNode":null})).unwrap();
    assert!(store
        .start_run("before-attach", run.clone())
        .unwrap_err()
        .to_string()
        .contains("Attach a workflow to this project before starting a run"));
    let (workflow, version) = preset();
    store
        .seed_workflow_if_empty("seed", workflow.clone(), version.clone())
        .unwrap();
    store
        .seed_workflow_if_empty("seed", workflow, version)
        .unwrap();
    assert_eq!(store.workflow_library().unwrap().workflows.len(), 1);
    let preview = store
        .preview_project_workflow("imported", "preset-version", vec![])
        .unwrap();
    assert!(preview.current.is_none());
    let notifications = store.subscribe_project("imported").unwrap();
    notifications.recv().unwrap();
    assert!(store
        .set_project_workflow(
            "stale",
            "imported",
            Some("placeholder-version"),
            "preset-version",
            vec![],
            "preset-version"
        )
        .is_err());
    store
        .set_project_workflow(
            "attach",
            "imported",
            None,
            "preset-version",
            vec![],
            "preset-version",
        )
        .unwrap();
    store
        .set_project_workflow(
            "attach",
            "imported",
            None,
            "preset-version",
            vec![],
            "preset-version",
        )
        .unwrap();
    let Change::Project(changed) = notifications.try_recv().unwrap() else {
        panic!("expected project snapshot")
    };
    assert_eq!(
        changed.project_workflow.unwrap().effective_version_id,
        "preset-version"
    );
    assert!(notifications.try_recv().is_err());
    assert!(store
        .set_project_workflow(
            "attach-stale",
            "imported",
            None,
            "preset-version",
            vec![],
            "preset-version"
        )
        .is_err());
    assert_eq!(
        store
            .project_workflow("imported")
            .unwrap()
            .unwrap()
            .effective_version_id,
        "preset-version"
    );
    assert_eq!(
        store
            .project_snapshot("imported")
            .unwrap()
            .workflow_versions[0]
            .id,
        "preset-version"
    );
    let mut run = run;
    run.workflow_version_id = "preset-version".into();
    store.start_run("after-attach", run).unwrap();
    drop(store);
    let store = Store::open(directory.path()).unwrap();
    assert_eq!(
        store
            .project_workflow("imported")
            .unwrap()
            .unwrap()
            .effective_version_id,
        "preset-version"
    );
}

#[test]
#[ignore = "explicit TypeScript generation"]
fn export_attach_types() {
    use ts_rs::TS;
    let destination = std::path::PathBuf::from(std::env::var_os("MAST_NEXT_TYPES_OUT").unwrap());
    ProjectSnapshot::export_all_to(&destination).unwrap();
    ProjectWorkflow::export_all_to(&destination).unwrap();
    WorkflowLibrary::export_all_to(&destination).unwrap();
}
