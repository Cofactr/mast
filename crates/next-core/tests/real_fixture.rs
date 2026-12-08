use mast_next_core::{Ask, Project, Store, Ticket, TicketDependency, Workflow, WorkflowVersion};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    version: u32,
    projects: Vec<Project>,
    tickets: Vec<Ticket>,
    dependencies: Vec<TicketDependency>,
    asks: Vec<Ask>,
}

#[test]
fn fixture_loads_into_store() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("fixtures/real/fixture.json")).unwrap();
    assert_eq!(fixture.version, 1);
    assert!(
        fixture
            .projects
            .iter()
            .all(|project| project.space_id.is_none() && project.preset.is_none())
    );
    assert!(fixture.tickets.iter().all(|ticket| ticket.flags.is_empty()
        && ticket.pull_request.is_none()
        && ticket.side_gate.is_none()));
    assert!(
        fixture
            .asks
            .iter()
            .all(|ask| ask.owner_chat_id.is_none() && ask.raised_at.is_none())
    );
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    let definition = mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap();
    for project in &fixture.projects {
        let workflow = Workflow {
            id: project.workflow_id.clone(),
            name: "Workflow".into(),
        };
        let version = WorkflowVersion {
            id: format!("version-{}", project.id),
            workflow_id: workflow.id.clone(),
            definition: definition.clone(),
            layout: None,
        };
        store
            .create_project(
                &format!("create-{}", project.id),
                project.clone(),
                workflow,
                version,
            )
            .unwrap();
    }
    for ticket in &fixture.tickets {
        store
            .add_ticket(&format!("add-{}", ticket.id), ticket.clone(), vec![])
            .unwrap();
    }
    for (index, dependency) in fixture.dependencies.iter().enumerate() {
        store
            .add_dependency(&format!("dependency-{index}"), dependency.clone())
            .unwrap();
    }
    for ask in &fixture.asks {
        let mut open = ask.clone();
        let resolution = open.resolution.take();
        store.raise_ask(&format!("raise-{}", ask.id), open).unwrap();
        if let Some(resolution) = resolution {
            store
                .resolve_ask(&format!("resolve-{}", ask.id), &ask.id, resolution)
                .unwrap();
        }
    }
    let global = store.global_snapshot().unwrap();
    assert_eq!(global.map.projects.len(), fixture.projects.len());
    assert_eq!(
        global
            .map
            .projects
            .iter()
            .map(|p| p.ticket_count)
            .sum::<usize>(),
        fixture.tickets.len()
    );
    for project in &fixture.projects {
        let snapshot = store.project_snapshot(&project.id).unwrap();
        assert_eq!(
            snapshot.asks.len(),
            fixture
                .asks
                .iter()
                .filter(|a| a.project_id == project.id)
                .count()
        );
    }
    let ticket = fixture.tickets.first().unwrap();
    let run: mast_next_core::Run = serde_json::from_value(serde_json::json!({
        "id":"fixture-plan-run", "projectId":ticket.project_id, "ticketId":ticket.id,
        "workflowVersionId":format!("version-{}", ticket.project_id), "title":"Fixture run",
        "state":"queued", "currentNode":null
    })).unwrap();
    store.start_run("fixture-plan-start", run).unwrap();
    store.hold_ticket("fixture-hold", &ticket.id, "Waiting for planner").unwrap();
    store.file_plan_change("fixture-file", mast_next_core::PlanChange {
        id: "fixture-change".into(), project_id: ticket.project_id.clone(), ticket_id: ticket.id.clone(),
        run_id: "fixture-plan-run".into(), summary: "Fixture plan change".into(), details: "Review the API".into(),
        state: mast_next_core::PlanChangeState::Filed, planner_response: None,
    }).unwrap();
    let snapshot = store.project_snapshot(&ticket.project_id).unwrap();
    assert!(snapshot.board.columns.iter().flat_map(|column| &column.tickets).any(|item| item.id == ticket.id && item.hold.as_ref().is_some_and(|hold| hold.reason == "Waiting for planner")));
    assert_eq!(snapshot.board.open_plan_change_count, 1);
    assert_eq!(snapshot.board.plan_change_counts.get(&ticket.id), Some(&1));
    let global = store.global_snapshot().unwrap();
    assert_eq!(global.map.projects.iter().find(|item| item.project.id == ticket.project_id).unwrap().open_plan_change_count, 1);
    let inbox = global.inbox.groups.iter().find(|group| group.project_id == ticket.project_id).unwrap();
    assert_eq!(inbox.open_plan_change_count, 1);
    assert_eq!(inbox.plan_change_counts.get(&ticket.id), Some(&1));
    assert!(inbox.held_tickets.iter().any(|item| item.id == ticket.id));
}

#[test]
fn fixture_passes_scrub_gate() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let status = std::process::Command::new("python3")
        .arg(root.join("scripts/next-fixture/check.py"))
        .arg(root.join("crates/next-core/tests/fixtures/real/fixture.json"))
        .status()
        .unwrap();
    assert!(status.success());
}
