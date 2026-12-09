use mast_next_core::Store;
use std::{path::Path, time::Instant};

#[test]
#[ignore = "manual stand-in performance measurement"]
fn measure_ticket_writes() {
    let root = std::env::var("NEXT_STORE_BENCHMARK_DIR").unwrap();
    for factor in [1, 2, 4, 16] {
        let directory = Path::new(&root).join(factor.to_string());
        let mut store = Store::open(&directory).unwrap();
        let mut durations = Vec::new();
        for i in 0..100 {
            let start = Instant::now();
            store
                .rename_ticket(
                    &format!("benchmark-{i}"),
                    "ticket-0",
                    &format!("Synthetic title {i}"),
                )
                .unwrap();
            durations.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        durations.sort_by(f64::total_cmp);
        let bytes = std::fs::metadata(directory.join("mast-next.sqlite3"))
            .unwrap()
            .len();
        println!(
            "factor={factor} tickets={} executions={} p50_ms={:.3} p95_ms={:.3} bytes={bytes}",
            944 * factor,
            812 * factor,
            durations[49],
            durations[94]
        );
    }
}

#[test]
fn large_legacy_store_migrates_on_default_stack() {
    use rusqlite::{params, Connection};
    use serde_json::{json, Map, Value};
    let fixture: Value = serde_json::from_str(include_str!("fixtures/real/fixture.json")).unwrap();
    let mut project = fixture["projects"][0].clone();
    project["id"] = json!("project");
    project["name"] = json!("Synthetic project");
    let mut tickets = Map::new();
    for index in 0..(944 * 16) {
        let mut ticket = fixture["tickets"][0].clone();
        ticket["id"] = json!(format!("ticket-{index}"));
        ticket["projectId"] = json!("project");
        ticket["title"] = json!(format!("Synthetic ticket {index}"));
        tickets.insert(format!("ticket-{index}"), ticket);
    }
    let mut runs = Map::new();
    let mut executions = Map::new();
    for index in 0..(812 * 16) {
        let run = format!("run-{index}");
        runs.insert(run.clone(), json!({"id":run,"projectId":"project","ticketId":format!("ticket-{index}"),"workflowVersionId":"version","title":"Synthetic run","state":"completed","currentNode":null}));
        let id = format!("execution-{index}");
        executions.insert(
            id.clone(),
            json!({"id":id,"runId":run,"nodeId":"build","state":"completed","chat":null}),
        );
    }
    let state = json!({"revision":1,"projects":{"project":project},"workflows":{},"versions":{},"tickets":tickets,"dependencies":[],"runs":runs,"executions":executions,"asks":{},"evidence":{},"reviews":{},"events":{}});
    let directory = tempfile::tempdir().unwrap();
    let db = Connection::open(directory.path().join("mast-next.sqlite3")).unwrap();
    db.execute_batch("CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE operations (id TEXT PRIMARY KEY, command TEXT NOT NULL); PRAGMA user_version=1;").unwrap();
    db.execute("INSERT INTO state VALUES(1,?1)", params![state.to_string()])
        .unwrap();
    drop(db);
    let path = directory.path().to_owned();
    std::thread::spawn(move || {
        let mut store = Store::open(&path).unwrap();
        store
            .rename_ticket("rename", "ticket-0", "Updated synthetic ticket")
            .unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        let project = store.project_snapshot("project").unwrap();
        assert_eq!(project.tickets.len(), 944 * 16);
        assert!(project
            .tickets
            .iter()
            .any(|ticket| ticket.id == "ticket-0" && ticket.title == "Updated synthetic ticket"));
    })
    .join()
    .unwrap();
}
