use mast_next_core::*;
use serde_json::json;

fn setup() -> (tempfile::TempDir, Store) {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    let definition = mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap();
    for (project, workflow, version) in [("p1", "w1", "v1"), ("p2", "w2", "v2")] {
        let project: Project =
            serde_json::from_value(json!({"id":project,"name":project,"workflowId":workflow}))
                .unwrap();
        store
            .create_project(
                &format!("create-{workflow}"),
                project,
                Workflow {
                    id: workflow.into(),
                    name: workflow.into(),
                },
                WorkflowVersion {
                    id: version.into(),
                    workflow_id: workflow.into(),
                    definition: definition.clone(),
                    layout: None,
                },
            )
            .unwrap();
    }
    (directory, store)
}
fn ticket(id: &str) -> Ticket {
    serde_json::from_value(json!({"id":id,"projectId":"p1","title":id,"nodeId":"implement","group":"active","status":"queued","createdAt":"2026-12-05T00:00:00Z","updatedAt":"2026-12-05T00:00:00Z"})).unwrap()
}
fn run(id: &str, ticket_id: Option<&str>, version_id: &str) -> Run {
    serde_json::from_value(json!({"id":id,"projectId":"p1","ticketId":ticket_id,"workflowVersionId":version_id,"title":"Run","state":"running","currentNode":"implement"})).unwrap()
}
fn patch() -> Vec<mast_workflow::PatchOperation> {
    vec![mast_workflow::PatchOperation {
        op: "replace".into(),
        path: "/nodes/implement/board/col".into(),
        value: Some(json!("Edited build")),
    }]
}
#[test]
fn project_selections_are_independent_and_runs_remain_pinned() {
    let (directory, mut store) = setup();
    assert_eq!(
        store
            .project_workflow("p1")
            .unwrap()
            .unwrap()
            .effective_version_id,
        "v1"
    );
    store.add_ticket("add-a", ticket("a"), vec![]).unwrap();
    store.add_ticket("add-b", ticket("b"), vec![]).unwrap();
    store
        .start_run("start-a", run("old-run", Some("a"), "v1"))
        .unwrap();
    let events = store.subscribe_project("p1").unwrap();
    events.recv().unwrap();
    let preview = store.preview_project_workflow("p1", "v2", patch()).unwrap();
    assert_eq!(preview.pinned_runs.len(), 1);
    assert_eq!(preview.pinned_runs[0].run_id, "old-run");
    assert_eq!(
        preview
            .affected_tickets
            .iter()
            .map(|ticket| ticket.id.as_str())
            .collect::<Vec<_>>(),
        vec!["b"]
    );
    let effective = preview.proposed.effective_version_id.clone();
    store
        .set_project_workflow("select", "p1", Some("v1"), "v2", patch(), &effective)
        .unwrap();
    store
        .set_project_workflow("select", "p1", Some("v1"), "v2", patch(), &effective)
        .unwrap();
    let Change::Project(changed) = events.try_recv().unwrap() else {
        panic!("expected project snapshot")
    };
    let selected = changed.project_workflow.unwrap();
    assert_eq!(selected.effective_version_id, effective);
    assert_eq!(selected.shared_version_id, "v2");
    assert!(selected.has_overrides);
    assert!(events.try_recv().is_err());
    assert_eq!(
        store
            .project_workflow("p2")
            .unwrap()
            .unwrap()
            .effective_version_id,
        "v2"
    );
    let snapshot = store.project_snapshot("p1").unwrap();
    assert_eq!(snapshot.workflow_versions[0].id, effective);
    assert!(snapshot
        .board
        .columns
        .iter()
        .any(|column| column.label == "Edited build"));
    assert!(store
        .workflow_library()
        .unwrap()
        .versions
        .iter()
        .all(|version| version.id != effective));
    assert_eq!(
        store.runner_snapshot("old-run").unwrap().definition.id,
        "v1"
    );
    let mut child = run("old-child", None, "v1");
    child.parent_run_id = Some("old-run".into());
    store.start_run("old-child", child).unwrap();
    assert_eq!(
        store.runner_snapshot("old-child").unwrap().definition.id,
        "v1"
    );
    assert!(store
        .start_run("stale-run", run("stale", Some("b"), "v1"))
        .is_err());
    store
        .start_run("new-run", run("new", Some("b"), &effective))
        .unwrap();
    drop(store);
    let mut store = Store::open(directory.path()).unwrap();
    assert_eq!(
        store
            .project_workflow("p1")
            .unwrap()
            .unwrap()
            .effective_version_id,
        effective
    );
    assert_eq!(
        store.runner_snapshot("old-run").unwrap().definition.id,
        "v1"
    );
    store
        .set_project_workflow("restore", "p1", Some(&effective), "v2", vec![], "v2")
        .unwrap();
    assert_eq!(
        store
            .project_workflow("p1")
            .unwrap()
            .unwrap()
            .effective_version_id,
        "v2"
    );
    assert_eq!(
        store.runner_snapshot("new").unwrap().definition.id,
        effective
    );
}
#[test]
fn workflow_writes_validate_and_reject_stale_or_duplicate_ids() {
    let (_directory, mut store) = setup();
    let definition = store.project_snapshot("p1").unwrap().workflow_versions[0]
        .definition
        .clone();
    let wf = Workflow {
        id: "library".into(),
        name: "Library".into(),
    };
    let first = WorkflowVersion {
        id: "library-v1".into(),
        workflow_id: wf.id.clone(),
        definition: definition.clone(),
        layout: None,
    };
    store
        .create_workflow("lib-create", wf.clone(), first.clone())
        .unwrap();
    store.create_workflow("lib-create", wf, first).unwrap();
    let second = WorkflowVersion {
        id: "library-v2".into(),
        workflow_id: "library".into(),
        definition,
        layout: None,
    };
    store
        .save_workflow_version("lib-save", second.clone())
        .unwrap();
    assert!(store
        .save_workflow_version("lib-duplicate", second)
        .is_err());
    assert_eq!(
        store.project_workflow("p1").unwrap().unwrap().version_id,
        "v1"
    );
    let revision = store.global_snapshot().unwrap().revision;
    let invalid = vec![mast_workflow::PatchOperation {
        op: "replace".into(),
        path: "/nodes/missing/title".into(),
        value: Some(json!("Broken")),
    }];
    assert!(store
        .preview_project_workflow("p1", "library-v1", invalid)
        .is_err());
    assert!(store
        .set_project_workflow(
            "stale",
            "p1",
            Some("wrong"),
            "library-v1",
            vec![],
            "library-v1"
        )
        .is_err());
    assert_eq!(store.global_snapshot().unwrap().revision, revision);
    assert_eq!(
        store.project_workflow("p1").unwrap().unwrap().version_id,
        "v1"
    );
}

#[test]
fn workflow_preset_seed_is_atomic_and_idempotent() {
    let (_other, source) = setup();
    let definition = source.project_snapshot("p1").unwrap().workflow_versions[0]
        .definition
        .clone();
    let directory = tempfile::tempdir().unwrap();
    let first = Store::open(directory.path()).unwrap();
    let second = Store::open(directory.path()).unwrap();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let launch = |mut store: Store,
                  id: &'static str,
                  definition: mast_workflow::Definition,
                  barrier: std::sync::Arc<std::sync::Barrier>| {
        std::thread::spawn(move || {
            let workflow = Workflow {
                id: id.into(),
                name: id.into(),
            };
            let version = WorkflowVersion {
                id: format!("{id}-v"),
                workflow_id: id.into(),
                definition,
                layout: None,
            };
            barrier.wait();
            store
                .seed_workflow_if_empty(&format!("seed-{id}"), workflow.clone(), version.clone())
                .unwrap();
            store
                .seed_workflow_if_empty(&format!("seed-{id}"), workflow, version)
                .unwrap();
        })
    };
    let a = launch(first, "first", definition.clone(), barrier.clone());
    let b = launch(second, "second", definition, barrier);
    a.join().unwrap();
    b.join().unwrap();
    let store = Store::open(directory.path()).unwrap();
    let library = store.workflow_library().unwrap();
    assert_eq!(library.workflows.len(), 1);
    assert_eq!(library.versions.len(), 1);
    assert_eq!(store.global_snapshot().unwrap().revision, 1);
}

/// Generate the workflow contract into a caller-selected directory.
#[test]
#[ignore = "explicit TypeScript generation"]
fn export_workflow_types() {
    use ts_rs::TS;
    let destination = std::path::PathBuf::from(
        std::env::var_os("MAST_NEXT_TYPES_OUT").expect("set MAST_NEXT_TYPES_OUT"),
    );
    WorkflowLibrary::export_all_to(&destination).unwrap();
    ProjectWorkflow::export_all_to(&destination).unwrap();
    WorkflowUpgradePreview::export_all_to(&destination).unwrap();
    WorkflowPinnedRun::export_all_to(&destination).unwrap();
}
