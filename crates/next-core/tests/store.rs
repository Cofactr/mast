use mast_next_core::*;
use rusqlite::Connection;
fn setup(dir: &std::path::Path) -> Store {
    let mut store = Store::open(dir).unwrap();
    let definition = mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap();
    store
        .create_project(
            "create",
            Project {
                id: "p".into(),
                name: "Warehouse".into(),
                workflow_id: "w".into(),
            },
            Workflow {
                id: "w".into(),
                name: "Cofactr".into(),
            },
            WorkflowVersion {
                id: "v1".into(),
                workflow_id: "w".into(),
                definition,
                layout: None,
            },
        )
        .unwrap();
    store
}
fn ticket() -> Ticket {
    Ticket {
        id: "ENG-1".into(),
        project_id: "p".into(),
        title: "Build dashboard".into(),
        node_id: Some("implement".into()),
        group: "Building".into(),
    }
}
fn ask() -> Ask {
    Ask {
        id: "a".into(),
        project_id: "p".into(),
        ticket_id: Some("ENG-1".into()),
        run_id: None,
        node_id: Some("ask-pr".into()),
        kind: "Approval".into(),
        title: "Open PR?".into(),
        detail: "Review changes".into(),
        options: vec![AskOption {
            key: "yes".into(),
            label: "Approve".into(),
            danger: false,
            primary: true,
        }],
        resolution: None,
    }
}
#[test]
fn persists_commands_and_emits_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = setup(dir.path());
    let project = s.subscribe_project("p").unwrap();
    let global = s.subscribe_global().unwrap();
    project.recv().unwrap();
    global.recv().unwrap();
    s.add_ticket("ticket", ticket(), vec![]).unwrap();
    s.add_ticket("ticket", ticket(), vec![]).unwrap();
    assert!(
        s.add_ticket(
            "ticket",
            Ticket {
                title: "changed".into(),
                ..ticket()
            },
            vec![]
        )
        .is_err()
    );
    assert!(project.try_recv().is_ok());
    assert!(project.try_recv().is_err());
    assert!(global.try_recv().is_ok());
    s.raise_ask("ask", ask()).unwrap();
    let resolution = AskResolution {
        key: "yes".into(),
        label: "Approve".into(),
        by: "Michael".into(),
    };
    s.resolve_ask("resolve", "a", resolution.clone()).unwrap();
    s.resolve_ask("resolve", "a", resolution.clone()).unwrap();
    assert!(s.resolve_ask("resolve-again", "a", resolution).is_err());
    drop(s);
    let s = Store::open(dir.path()).unwrap();
    let p = s.project_snapshot("p").unwrap();
    assert_eq!(p.revision, 4);
    assert_eq!(p.tickets.len(), 1);
    assert!(
        p.board
            .columns
            .iter()
            .any(|c| c.label == "Build" && c.tickets.len() == 1)
    );
    assert!(s.global_snapshot().unwrap().inbox.groups.is_empty());
}
#[test]
fn migration_is_idempotent_and_rejects_newer_schema() {
    let dir = tempfile::tempdir().unwrap();
    drop(Store::open(dir.path()).unwrap());
    drop(Store::open(dir.path()).unwrap());
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    db.pragma_update(None, "user_version", 999).unwrap();
    drop(db);
    assert!(matches!(
        Store::open(dir.path()),
        Err(Error::NewerSchema { found: 999, .. })
    ));
}
#[test]
fn measures_snapshots_and_updates_at_prototype_scale() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    let definition = mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap();
    for p in 0..8 {
        let pid = format!("p{p}");
        let wid = format!("w{p}");
        s.create_project(
            &format!("create{p}"),
            Project {
                id: pid.clone(),
                name: format!("Project {p}"),
                workflow_id: wid.clone(),
            },
            Workflow {
                id: wid.clone(),
                name: "Cofactr".into(),
            },
            WorkflowVersion {
                id: format!("v{p}"),
                workflow_id: wid,
                definition: definition.clone(),
                layout: None,
            },
        )
        .unwrap();
        for t in 0..30 {
            s.add_ticket(
                &format!("ticket{p}-{t}"),
                Ticket {
                    id: format!("{p}-{t}"),
                    project_id: pid.clone(),
                    ..ticket()
                },
                vec![],
            )
            .unwrap();
        }
        for a in 0..100 {
            s.raise_ask(
                &format!("ask{p}-{a}"),
                Ask {
                    id: format!("a{p}-{a}"),
                    project_id: pid.clone(),
                    ticket_id: Some(format!("{p}-{}", a % 30)),
                    ..ask()
                },
            )
            .unwrap();
        }
    }
    let start = std::time::Instant::now();
    let global = s.global_snapshot().unwrap();
    let snapshot = start.elapsed();
    let start = std::time::Instant::now();
    s.append_event(
        "measure-update",
        Event {
            id: "event".into(),
            project_id: "p0".into(),
            kind: "run".into(),
            text: "Run completed".into(),
            timestamp: "now".into(),
        },
    )
    .unwrap();
    let update = start.elapsed();
    println!(
        "prototype-shaped 8 projects / 240 tickets / 800 asks: global snapshot {snapshot:?}, update {update:?}"
    );
    assert_eq!(global.map.projects.len(), 8);
    assert_eq!(
        global
            .inbox
            .groups
            .iter()
            .map(|g| g.asks.len())
            .sum::<usize>(),
        800
    );
}
