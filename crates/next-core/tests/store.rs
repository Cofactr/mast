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
                execution_root: None,
                preset: None,
                source_workflow: None,
                ticket_prefix: None,
                state: None,
                space_id: None,
                last_start_config: None,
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
        description: None,
        node_id: Some("implement".into()),
        group: "Building".into(),
        status: TicketStatus::Running,
        skip_reason: None,
        created_at: "2026-12-04T10:00:00Z".into(),
        updated_at: "2026-12-04T11:00:00Z".into(),
        chat_config: None,
        hold: None,
        flags: Default::default(),
        pull_request: None,
        side_gate: None,
        source: None,
        linear: None,
    }
}
#[test]
fn ticket_description_survives_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let mut item = ticket();
    item.description = Some("Describe the planned work".into());
    store.add_ticket("ticket-description", item, vec![]).unwrap();
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.project_snapshot("p").unwrap().tickets[0].description.as_deref(), Some("Describe the planned work"));
}
#[test]
fn existing_ticket_approval_without_open_tickets_stays_an_explanatory_ask() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let run: Run = serde_json::from_value(serde_json::json!({"id":"plan-run","projectId":"p","ticketId":null,"workflowVersionId":"v1","title":"Plan","state":"waiting","currentNode":"approve-plan"})).unwrap();
    store.start_run("start-plan", run).unwrap();
    let mut gate = ask();
    gate.ticket_id = None;
    gate.run_id = Some("plan-run".into());
    gate.node_id = Some("approve-plan".into());
    gate.category = Some("existingTickets".into());
    gate.options[0].key = "approved".into();
    store.raise_ask("raise-plan", gate).unwrap();
    store.resolve_ask("approve-empty", "a", AskResolution { key: "approved".into(), label: "Approve".into(), by: "you".into() }).unwrap();
    let snapshot = store.runner_snapshot("plan-run").unwrap();
    assert_eq!(snapshot.run.state, RunState::Waiting);
    assert!(snapshot.asks[0].resolution.is_none());
    assert!(snapshot.asks[0].proposal_error.as_deref().unwrap().contains("no open tickets"));
}

#[test]
fn plan_approval_creates_all_tickets_atomically_and_replays() {
    use mast_next_core::ticket_proposal::ProposedTicket;
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let run: Run = serde_json::from_value(serde_json::json!({"id":"plan-run","projectId":"p","ticketId":null,"workflowVersionId":"v1","title":"Plan","state":"waiting","currentNode":"approve-plan"})).unwrap();
    store.start_run("start-plan", run).unwrap();
    let proposed = vec![
        ProposedTicket { key: "a".into(), title: "Foundation".into(), description: "Build it".into(), depends_on: vec![] },
        ProposedTicket { key: "b".into(), title: "Interface".into(), description: "Add it".into(), depends_on: vec!["a".into()] },
    ];
    let mut gate = ask();
    gate.ticket_id = None;
    gate.run_id = Some("plan-run".into());
    gate.node_id = Some("approve-plan".into());
    gate.proposed_tickets = Some(proposed.clone());
    gate.options[0].key = "approved".into();
    store.raise_ask("raise-plan", gate).unwrap();
    let resolution = AskResolution { key: "approved".into(), label: "Approve".into(), by: "you".into() };
    assert!(store.resolve_ask("bypass-plan", "a", resolution.clone()).is_err());
    let mut invalid = proposed.clone();
    invalid[0].depends_on.push("b".into());
    assert!(store.approve_plan_tickets("invalid-plan", "a", proposed.clone(), None, invalid, resolution.clone()).is_err());
    assert!(store.project_snapshot("p").unwrap().tickets.is_empty());
    store.request_plan_revision("feedback", "a", proposed.clone(), None, "changes", "Clarify the work").unwrap();
    assert!(store.approve_plan_tickets("pending-plan", "a", proposed.clone(), None, proposed.clone(), resolution.clone()).is_err());
    let generation = store.runner_snapshot("plan-run").unwrap().run.generation;
    let mut revised = proposed.clone();
    revised[1].description = "Add it".into();
    revised[1].title = "Revised interface".into();
    store.revise_plan_proposal("revision", "a", generation, None, Some("feedback".into()), "turn-2".into(), Some(revised.clone()), None).unwrap();
    assert!(store.approve_plan_tickets("stale-plan", "a", proposed.clone(), None, proposed, resolution.clone()).is_err());
    assert!(store.approve_plan_tickets("stale-turn", "a", revised.clone(), None, revised.clone(), resolution.clone()).is_err());
    store.approve_plan_tickets("approve-plan", "a", revised.clone(), Some("turn-2".into()), revised.clone(), resolution.clone()).unwrap();
    store.approve_plan_tickets("approve-plan", "a", revised.clone(), Some("turn-2".into()), revised.clone(), resolution).unwrap();
    assert!(store.revise_plan_proposal("after-approval", "a", generation + 1, Some("turn-2".into()), None, "turn-3".into(), Some(revised), None).is_err());
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    let snapshot = store.runner_snapshot("plan-run").unwrap();
    assert_eq!(snapshot.tickets.len(), 2);
    let foundation = snapshot.tickets.iter().find(|ticket| ticket.title == "Foundation").unwrap();
    let interface = snapshot.tickets.iter().find(|ticket| ticket.title == "Revised interface").unwrap();
    assert_eq!(interface.description.as_deref(), Some("Add it"));
    assert_eq!(snapshot.dependencies, vec![TicketDependency { ticket_id: interface.id.clone(), depends_on_ticket_id: foundation.id.clone() }]);
    assert!(snapshot.asks[0].resolution.is_some());
}
#[test]
fn ticket_chat_choice_survives_restart_and_replays() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let choice = ChatConfig { harness:Some("mock".into()), model:Some("model-a".into()), ..Default::default() };
    let mut stale = store.project_snapshot("p").unwrap().tickets[0].clone();
    store.set_ticket_chat_config("choice", "ENG-1", Some(choice.clone())).unwrap();
    store.set_ticket_chat_config("choice", "ENG-1", Some(choice.clone())).unwrap();
    stale.title = "Updated title".into();
    store.update_ticket("update", stale).unwrap();
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.project_snapshot("p").unwrap().tickets[0].chat_config, Some(choice));
}
#[test]
fn resumed_hold_notice_survives_reopen_and_receipt_replay() {
    let dir = tempfile::tempdir().unwrap();
    {
        let mut store = setup(dir.path());
        store.add_ticket("ticket", ticket(), vec![]).unwrap();
        store.hold_ticket("hold", "ENG-1", "API decision").unwrap();
        store.resume_ticket("resume", "ENG-1").unwrap();
        store.resume_ticket("resume", "ENG-1").unwrap();
    }
    let mut store = Store::open(dir.path()).unwrap();
    let notice = store.hold_notice("ENG-1").unwrap();
    assert_eq!(notice.reason, "API decision");
    assert!(notice.held_at.is_some());
    let resumed_at = notice.resumed_at.unwrap();
    assert!(!notice.notice_delivered);
    store.claim_ticket_notices("claim", "ENG-1", "command").unwrap();
    store.mark_hold_notice_delivered("notice", "ENG-1", &resumed_at, "command").unwrap();
    store.mark_hold_notice_delivered("notice", "ENG-1", &resumed_at, "command").unwrap();
    drop(store);
    assert!(Store::open(dir.path()).unwrap().hold_notice("ENG-1").unwrap().notice_delivered);
}

#[test]
fn flagged_ticket_notice_waits_for_a_claimed_turn() {
    let dir = tempfile::tempdir().unwrap();
    {
        let mut store = setup(dir.path());
        store.add_ticket("ticket", ticket(), vec![]).unwrap();
        store.flag_ticket("flag", "ENG-1", "api", "API changed").unwrap();
        store.flag_ticket("flag", "ENG-1", "api", "API changed").unwrap();
    }
    let mut store = Store::open(dir.path()).unwrap();
    let notices = store.ticket_notices("ENG-1");
    assert_eq!(notices.len(), 1);
    assert!(!notices[0].delivered);
    assert_eq!(notices[0].command_id, None);
    store.claim_ticket_notices("claim", "ENG-1", "command").unwrap();
    assert_eq!(store.ticket_notices("ENG-1")[0].command_id.as_deref(), Some("command"));
    store.reassign_ticket_notices("reassign", "ENG-1", "command", "retry").unwrap();
    assert_eq!(store.ticket_notices("ENG-1")[0].command_id.as_deref(), Some("retry"));
    store.mark_ticket_notice_delivered("delivered", "flag", "retry").unwrap();
    drop(store);
    assert!(Store::open(dir.path()).unwrap().ticket_notices("ENG-1")[0].delivered);
}

fn ask() -> Ask {
    Ask {
        id: "a".into(),
        project_id: "p".into(),
        ticket_id: Some("ENG-1".into()),
        run_id: None,
        node_id: Some("ask-pr".into()),
        kind: AskKind::Approval,
        proposed_tickets: None,
        proposal_turn_id: None,
        plan_feedback: None,
        proposal_error: None,
        owner_chat_id: None,
        owner_role: None,
        raised_at: None,
        category: None,
        destructive: false,
        round: None,
        inputs: vec![],
        batch_label: None,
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
fn global_change_identifies_project_for_ticket_rename() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("add-ticket", ticket(), vec![]).unwrap();
    let events = store.subscribe_global().unwrap();
    assert!(matches!(events.recv().unwrap(), Change::Global(snapshot) if snapshot.changed_project_id.is_none()));
    store.rename_ticket("rename-ticket", "ENG-1", "Renamed").unwrap();
    assert!(matches!(events.recv().unwrap(), Change::Global(snapshot) if snapshot.changed_project_id.as_deref() == Some("p")));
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
                execution_root: None,
                preset: None,
                source_workflow: None,
                ticket_prefix: None,
                state: None,
                space_id: None,
                last_start_config: None,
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
    let global_size = serde_json::to_vec(&global).unwrap().len();
    let start = std::time::Instant::now();
    let project = s.project_snapshot("p0").unwrap();
    let project_time = start.elapsed();
    let project_size = serde_json::to_vec(&project).unwrap().len();
    let changes = s.subscribe_global().unwrap();
    changes.recv().unwrap();
    let start = std::time::Instant::now();
    s.append_event(
        "measure-update",
        Event {
            id: "event".into(),
            project_id: Some("p0".into()),
            kind: "run".into(),
            text: "Run completed".into(),
            timestamp: "2026-12-04T00:00:00Z".parse().unwrap(),
        },
    )
    .unwrap();
    changes.recv().unwrap();
    let update = start.elapsed();
    println!(
        "prototype-shaped 8 projects / 240 tickets / 800 asks: global snapshot {snapshot:?} ({global_size} bytes), project snapshot {project_time:?} ({project_size} bytes), update to subscription {update:?}"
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
#[test]
fn run_execution_and_dependency_commands_are_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = setup(dir.path());
    s.add_ticket("one", ticket(), vec![]).unwrap();
    let mut updated = ticket();
    updated.status = TicketStatus::Waiting;
    updated.updated_at = "2026-12-04T12:00:00Z".into();
    s.update_ticket("update", updated.clone()).unwrap();
    s.update_ticket("update", updated).unwrap();
    let second = Ticket {
        id: "ENG-2".into(),
        ..ticket()
    };
    let dependency = TicketDependency {
        ticket_id: second.id.clone(),
        depends_on_ticket_id: "ENG-1".into(),
    };
    s.add_ticket("two", second, vec![dependency.clone()])
        .unwrap();
    let run = Run {
        id: "run".into(),
        project_id: "p".into(),
        ticket_id: Some("ENG-2".into()),
        workflow_version_id: "v1".into(),
        title: "Build".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: None,
        checkout: None,
        cwd: None,
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    s.start_run("run-op", run.clone()).unwrap();
    s.start_run("run-op", run).unwrap();
    let execution = NodeExecution {
        id: "execution".into(),
        run_id: "run".into(),
        node_id: "implement".into(),
        state: NodeState::Running,
        chat: Some(ChatRef {
            chat_id: "engine-chat".into(),
        }),
        visit: 0,
        command_id: None,
        checkout_base: None,
        outcome: None,
        proposed_tickets: None,
        proposal_turn_id: None,
        proposal_error: None,
        started_at: None,
        deadline_ms: None,
        child_run_ids: vec![],
        elapsed_ms: None,
        panels: vec![],
    };
    s.advance_node("node-op", execution.clone()).unwrap();
    s.advance_node("node-op", execution).unwrap();
    let snapshot = s.project_snapshot("p").unwrap();
    assert_eq!(snapshot.dependencies, vec![dependency]);
    assert_eq!(snapshot.node_executions.len(), 1);
    assert_eq!(snapshot.runs[0].current_node.as_deref(), Some("implement"));
    assert_eq!(
        s.global_snapshot().unwrap().map.projects[0].running_count,
        1
    );
}
#[test]
fn subscriptions_observe_other_handles_in_revision_order() {
    let dir = tempfile::tempdir().unwrap();
    let mut reader = setup(dir.path());
    let mut writer = Store::open(dir.path()).unwrap();
    let changes = reader.subscribe_global().unwrap();
    changes.recv().unwrap();
    writer.add_ticket("ticket", ticket(), vec![]).unwrap();
    let Change::Global(snapshot) = changes.recv().unwrap() else {
        panic!("expected global snapshot")
    };
    assert_eq!(snapshot.revision, 2);
    assert_eq!(snapshot.map.projects[0].ticket_count, 1);
}

#[test]
fn board_includes_unmapped_and_done_tickets_and_counts_open_asks() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let mut unmapped = ticket();
    unmapped.id = "ENG-2".into();
    unmapped.node_id = None;
    store.add_ticket("unmapped", unmapped, vec![]).unwrap();
    let mut done = ticket();
    done.id = "ENG-3".into();
    done.status = TicketStatus::Done;
    store.add_ticket("done", done, vec![]).unwrap();
    store.raise_ask("ask", ask()).unwrap();
    let board = store.project_snapshot("p").unwrap().board;
    let build = board
        .columns
        .iter()
        .find(|column| column.label == "Build")
        .unwrap();
    assert_eq!(build.node_id.as_deref(), Some("implement"));
    assert_eq!(build.open_ask_count, 1);
    assert_eq!(build.tickets.len(), 1);
    let other = board
        .columns
        .iter()
        .find(|column| column.label == "Other")
        .unwrap();
    assert_eq!(other.tickets[0].id, "ENG-2");
    let done = board
        .columns
        .iter()
        .find(|column| column.label == "Done")
        .unwrap();
    assert!(done.folded);
    assert_eq!(done.tickets[0].id, "ENG-3");
}

#[test]
fn chats_and_map_layout_persist_and_notify_subscribers() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let project = store.subscribe_project("p").unwrap();
    let global = store.subscribe_global().unwrap();
    project.recv().unwrap();
    global.recv().unwrap();
    let chat = Chat {
        id: "chat".into(),
        project_id: None,
        ticket_id: Some("ENG-1".into()),
        role: Some("implementer".into()),
        name: "Implementer".into(),
        harness: Some("codex".into()),
        model: None,
        reasoning: None,
        model_options: Default::default(),
        state: ChatState::Working,
        started_at: None,
        waiting_on_ask_id: None,
        archived: false,
    };
    store.put_chat("chat", chat.clone()).unwrap();
    store.put_chat("chat", chat.clone()).unwrap();
    assert!(
        matches!(project.recv().unwrap(), Change::Project(snapshot) if snapshot.chats == vec![chat.clone()])
    );
    assert!(project.try_recv().is_err());
    global.recv().unwrap();
    let layout = MapLayout {
        regions: vec![MapRegion {
            id: "region".into(),
            name: "Work".into(),
            subtitle: None,
            x: 10.0,
            y: 20.0,
            width: 100.0,
            height: 200.0,
        }],
        project_positions: [(
            "p".into(),
            MapPosition {
                region_id: Some("region".into()),
                x: 2.0,
                y: 3.0,
            },
        )]
        .into(),
        workflow_positions: [(
            "w".into(),
            MapPosition {
                region_id: Some("region".into()),
                x: 4.0,
                y: 5.0,
            },
        )]
        .into(),
    };
    store.put_map_layout("layout", layout.clone()).unwrap();
    assert!(
        matches!(global.recv().unwrap(), Change::Global(snapshot) if snapshot.map.layout == layout)
    );
    assert!(project.try_recv().is_err());
    let mut invalid = layout.clone();
    invalid.project_positions.get_mut("p").unwrap().region_id = Some("missing".into());
    assert!(store.put_map_layout("invalid", invalid).is_err());
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.global_snapshot().unwrap().map.layout, layout);
    assert_eq!(store.project_snapshot("p").unwrap().chats, vec![chat]);
}

#[test]
fn runner_transitions_are_atomic_replayable_and_respect_human_answers() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let run = Run {
        id: "runner".into(),
        project_id: "p".into(),
        ticket_id: Some("ENG-1".into()),
        workflow_version_id: "v1".into(),
        title: "Build".into(),
        task: None,
        state: RunState::Running,
        current_node: Some("ask-pr".into()),
        default_chat_config: None,
        checkout: None,
        cwd: Some("/workspace".into()),
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("start", run.clone()).unwrap();
    let mut raised = ask();
    raised.run_id = Some(run.id.clone());
    let execution = NodeExecution {
        id: "visit".into(),
        run_id: run.id.clone(),
        node_id: "ask-pr".into(),
        state: NodeState::Waiting,
        chat: None,
        visit: 1,
        command_id: None,
        checkout_base: None,
        outcome: None,
        proposed_tickets: None,
        proposal_turn_id: None,
        proposal_error: None,
        started_at: None,
        deadline_ms: Some(1000),
        child_run_ids: vec![],
        elapsed_ms: None,
        panels: vec![],
    };
    let mut waiting = run.clone();
    waiting.generation = 1;
    waiting.state = RunState::Waiting;
    let mut board_ticket = ticket();
    board_ticket.node_id = Some("ask-pr".into());
    board_ticket.status = TicketStatus::Waiting;
    let runner_chat = Chat {
        id: "runner-chat".into(),
        project_id: Some("p".into()),
        ticket_id: Some("ENG-1".into()),
        role: None,
        name: "Worker".into(),
        harness: Some("codex".into()),
        model: None,
        reasoning: Some("high".into()),
        model_options: [("temperature".into(), serde_json::json!(0.2))].into(),
        state: ChatState::Working,
        started_at: None,
        waiting_on_ask_id: None,
        archived: false,
    };
    let transition = RunnerTransition {
        run: waiting.clone(),
        executions: vec![execution],
        asks: vec![raised],
        child_runs: vec![],
        chats: vec![runner_chat.clone()],
        tickets: vec![board_ticket],
        reviews: vec![],
        evidence: vec![],
    };
    let choice = ChatConfig { harness:Some("codex".into()), model:Some("picked".into()), ..Default::default() };
    store.set_ticket_chat_config("concurrent-choice", "ENG-1", Some(choice.clone())).unwrap();
    assert_eq!(
        store
            .apply_runner_transition("wait", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(store.project_snapshot("p").unwrap().tickets[0].chat_config, Some(choice));
    assert_eq!(
        store
            .apply_runner_transition("wait", 0, transition.clone())
            .unwrap(),
        TransitionResult::Replayed
    );
    assert_eq!(
        store
            .apply_runner_transition("stale", 0, transition)
            .unwrap(),
        TransitionResult::Conflict
    );
    let snapshot = store.runner_snapshot("runner").unwrap();
    assert_eq!(snapshot.executions.len(), 1);
    assert_eq!(snapshot.asks.len(), 1);
    assert_eq!(
        store.project_snapshot("p").unwrap().chats,
        vec![runner_chat]
    );
    assert_eq!(snapshot.tickets[0].node_id.as_deref(), Some("ask-pr"));
    assert_eq!(snapshot.tickets[0].status, TicketStatus::Waiting);
    assert_eq!(snapshot.run.generation, 1);
    store
        .resolve_ask(
            "human",
            "a",
            AskResolution {
                key: "yes".into(),
                label: "Approve".into(),
                by: "Michael".into(),
            },
        )
        .unwrap();
    let mut expired = waiting;
    expired.generation = 2;
    expired.state = RunState::Completed;
    let timeout = RunnerTransition {
        run: expired,
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    assert_eq!(
        store
            .expire_ask_and_transition("timeout", "a", 1, timeout)
            .unwrap(),
        TransitionResult::Conflict
    );
    let snapshot = store.runner_snapshot("runner").unwrap();
    assert_eq!(snapshot.run.generation, 2);
    assert_eq!(snapshot.asks[0].resolution.as_ref().unwrap().by, "Michael");
    assert_eq!(snapshot.run.state, RunState::Waiting);
    drop(store);
    assert_eq!(
        Store::open(dir.path())
            .unwrap()
            .runner_snapshot("runner")
            .unwrap()
            .run
            .generation,
        2
    );
}

#[test]
fn runner_timeout_uses_declared_outcome_and_replays() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let mut definition = mast_workflow::parse_definition(include_str!(
        "../../workflow/tests/fixtures/cofactr-project.json"
    ))
    .unwrap();
    definition.nodes.get_mut("ask-pr").unwrap().timeout = Some(mast_workflow::Timeout {
        after: "1h".into(),
        outcome: "expired".into(),
        extra: Default::default(),
    });
    store
        .add_workflow_version(
            "version",
            "p",
            WorkflowVersion {
                id: "v2".into(),
                workflow_id: "w".into(),
                definition,
                layout: None,
            },
        )
        .unwrap();
    let run = Run {
        id: "run".into(),
        project_id: "p".into(),
        ticket_id: None,
        workflow_version_id: "v2".into(),
        title: "Run".into(),
        task: None,
        state: RunState::Waiting,
        current_node: Some("ask-pr".into()),
        default_chat_config: None,
        checkout: None,
        cwd: Some("/workspace".into()),
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("run", run.clone()).unwrap();
    let mut question = ask();
    question.ticket_id = None;
    question.run_id = Some(run.id.clone());
    store.raise_ask("ask", question).unwrap();
    let mut updated = run;
    updated.generation = 1;
    updated.state = RunState::Completed;
    let transition = RunnerTransition {
        run: updated,
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    assert_eq!(
        store
            .expire_ask_and_transition("expire", "a", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(
        store
            .expire_ask_and_transition("expire", "a", 0, transition)
            .unwrap(),
        TransitionResult::Replayed
    );
    let snapshot = store.runner_snapshot("run").unwrap();
    let resolution = snapshot.asks[0].resolution.as_ref().unwrap();
    assert_eq!(
        (&*resolution.key, &*resolution.label, &*resolution.by),
        ("expired", "Timed out", "system")
    );
    assert_eq!(snapshot.run.state, RunState::Completed);
    assert!(store.resumable_runs().unwrap().is_empty());
}

#[test]
fn structured_evidence_and_global_events_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let evidence = Evidence {
        id: "evidence".into(),
        project_id: "p".into(),
        ticket_id: None,
        kind: "tests".into(),
        title: "Tests".into(),
        content: String::new(),
        details: Some(EvidenceDetails::Tests {
            rows: vec![EvidenceRow {
                cells: vec!["suite".into(), "passed".into()],
            }],
        }),
    };
    let json = serde_json::to_value(&evidence).unwrap();
    assert_eq!(json["details"]["kind"], "tests");
    store.put_evidence("evidence", evidence.clone()).unwrap();
    let event = Event {
        id: "global".into(),
        project_id: None,
        kind: "release".into(),
        text: "Release".into(),
        timestamp: "2026-12-04T12:00:00Z".parse().unwrap(),
    };
    let global = store.subscribe_global().unwrap();
    global.recv().unwrap();
    store.append_event("event", event.clone()).unwrap();
    assert!(
        matches!(global.recv().unwrap(), Change::Global(snapshot) if snapshot.events == vec![event])
    );
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(
        store.project_snapshot("p").unwrap().evidence,
        vec![evidence]
    );
    assert_eq!(store.global_snapshot().unwrap().events.len(), 1);
}

#[test]
fn ticket_flags_and_gate_details_persist_on_add_and_update() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let mut item = ticket();
    item.flags = vec!["ui".into()];
    item.pull_request = Some(PullRequestRef {
        number: 123,
        url: None,
    });
    item.side_gate = Some(SideGate {
        question: "Choose a layout".into(),
        options: vec![AskOption {
            key: "one".into(),
            label: "One".into(),
            danger: false,
            primary: false,
        }],
    });
    store.add_ticket("add", item.clone(), vec![]).unwrap();
    item.flags.push("security".into());
    store.update_ticket("update", item.clone()).unwrap();
    drop(store);
    assert_eq!(
        Store::open(dir.path())
            .unwrap()
            .project_snapshot("p")
            .unwrap()
            .tickets,
        vec![item]
    );
}

#[test]
fn runner_checkout_is_set_once_and_survives_replay_and_restart() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let run = Run {
        id: "checkout-run".into(),
        project_id: "p".into(),
        ticket_id: None,
        workflow_version_id: "v1".into(),
        title: "Build".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: None,
        checkout: None,
        cwd: Some("/project".into()),
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("checkout-start", run.clone()).unwrap();
    let checkout = RunCheckout {
        path: "/worktrees/feature".into(),
        branch: "feature".into(),
        base_commit: Some("abc123".into()),
    };
    let mut updated = run;
    updated.generation = 1;
    updated.checkout = Some(checkout.clone());
    let transition = RunnerTransition {
        run: updated.clone(),
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    assert_eq!(
        store
            .apply_runner_transition("checkout-set", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(
        store
            .apply_runner_transition("checkout-set", 0, transition)
            .unwrap(),
        TransitionResult::Replayed
    );
    let mut changed = updated.clone();
    changed.generation = 2;
    changed.checkout.as_mut().unwrap().branch = "other".into();
    let mut next = RunnerTransition {
        run: changed,
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    assert_eq!(
        store
            .apply_runner_transition("checkout-change", 1, next.clone())
            .unwrap(),
        TransitionResult::Conflict
    );
    next.run.checkout = Some(checkout.clone());
    next.run.checkout.as_mut().unwrap().base_commit = Some("different".into());
    assert_eq!(
        store
            .apply_runner_transition("checkout-base-change", 1, next.clone())
            .unwrap(),
        TransitionResult::Conflict
    );
    next.run.checkout = None;
    assert_eq!(
        store
            .apply_runner_transition("checkout-clear", 1, next.clone())
            .unwrap(),
        TransitionResult::Conflict
    );
    next.run.checkout = Some(checkout.clone());
    assert_eq!(
        store
            .apply_runner_transition("checkout-retain", 1, next)
            .unwrap(),
        TransitionResult::Applied
    );
    drop(store);
    let restored = Store::open(dir.path())
        .unwrap()
        .runner_snapshot("checkout-run")
        .unwrap();
    assert_eq!(restored.run.checkout, Some(checkout));
    assert_eq!(restored.run.generation, 2);
}

#[test]
fn runner_transition_upserts_review_and_evidence_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let run = Run {
        id: "review-run".into(),
        project_id: "p".into(),
        ticket_id: None,
        workflow_version_id: "v1".into(),
        title: "Review".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: None,
        checkout: None,
        cwd: None,
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("review-start", run.clone()).unwrap();
    let review = Review {
        id: "review".into(),
        project_id: "p".into(),
        ticket_id: None,
        state: "open".into(),
        title: "Review".into(),
        comments: vec![],
            drafts: vec![],
        round: 2,
        post: None,
        reviewer: Some(ReviewerRef {
            kind: ReviewerKind::Agent,
            chat_id: Some("reviewer".into()),
            role: None,
        }),
    };
    let evidence = Evidence {
        id: "evidence".into(),
        project_id: "p".into(),
        ticket_id: None,
        kind: "tests".into(),
        title: "Tests".into(),
        content: String::new(),
        details: Some(EvidenceDetails::Tests { rows: vec![] }),
    };
    let mut updated = run;
    updated.generation = 1;
    let mut transition = RunnerTransition {
        run: updated,
        executions: vec![],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![review.clone()],
        evidence: vec![evidence.clone()],
    };
    transition.evidence[0].project_id = "other".into();
    assert!(
        store
            .apply_runner_transition("invalid-review", 0, transition.clone())
            .is_err()
    );
    assert_eq!(
        store.runner_snapshot("review-run").unwrap().run.generation,
        0
    );
    assert!(store.project_snapshot("p").unwrap().reviews.is_empty());
    transition.evidence[0] = evidence.clone();
    assert_eq!(
        store
            .apply_runner_transition("review-update", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(
        store
            .apply_runner_transition("review-update", 0, transition.clone())
            .unwrap(),
        TransitionResult::Replayed
    );
    let mut next = transition;
    next.run.generation = 2;
    next.reviews[0].state = "approved".into();
    next.evidence[0].title = "Updated tests".into();
    assert_eq!(
        store
            .apply_runner_transition("review-revise", 1, next.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    let snapshot = store.project_snapshot("p").unwrap();
    assert_eq!(snapshot.reviews, next.reviews);
    assert_eq!(snapshot.evidence, next.evidence);
}

#[test]
fn legacy_reviews_and_findings_have_unspecified_metadata() {
    let review: Review = serde_json::from_value(serde_json::json!({
        "id": "r", "projectId": "p", "ticketId": null, "state": "open", "title": "Review", "comments": []
    })).unwrap();
    assert_eq!(review.round, 0);
    assert!(review.reviewer.is_none());
    let finding: Finding = serde_json::from_value(serde_json::json!({
        "id": "f", "file": null, "line": null, "text": "Finding"
    }))
    .unwrap();
    assert!(finding.severity.is_none());
    let severity: FindingSeverity = serde_json::from_str("\"major\"").unwrap();
    assert_eq!(severity, FindingSeverity::Major);
    assert!(serde_json::from_str::<FindingSeverity>("\"critical\"").is_err());
    let checkout: RunCheckout =
        serde_json::from_value(serde_json::json!({"path": "/repo", "branch": "branch"})).unwrap();
    assert!(checkout.base_commit.is_none());
}

#[test]
fn execution_checkout_base_is_set_once_across_restart() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let run = Run {
        id: "base-run".into(),
        project_id: "p".into(),
        ticket_id: None,
        workflow_version_id: "v1".into(),
        title: "Build".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: None,
        checkout: None,
        cwd: None,
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("base-start", run.clone()).unwrap();
    let execution = NodeExecution {
        id: "base-node".into(),
        run_id: run.id.clone(),
        node_id: "implement".into(),
        state: NodeState::Planned,
        chat: None,
        visit: 1,
        command_id: None,
        checkout_base: Some("abc".into()),
        outcome: None,
        proposed_tickets: None,
        proposal_turn_id: None,
        proposal_error: None,
        started_at: None,
        deadline_ms: None,
        child_run_ids: vec![],
        elapsed_ms: None,
        panels: vec![],
    };
    let mut updated = run;
    updated.generation = 1;
    let mut transition = RunnerTransition {
        run: updated,
        executions: vec![execution],
        asks: vec![],
        child_runs: vec![],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    assert_eq!(
        store
            .apply_runner_transition("base-set", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(
        store
            .apply_runner_transition("base-set", 0, transition.clone())
            .unwrap(),
        TransitionResult::Replayed
    );
    transition.run.generation = 2;
    transition.executions[0].checkout_base = Some("def".into());
    assert_eq!(
        store
            .apply_runner_transition("base-change", 1, transition.clone())
            .unwrap(),
        TransitionResult::Conflict
    );
    transition.executions[0].checkout_base = None;
    assert_eq!(
        store
            .apply_runner_transition("base-clear", 1, transition.clone())
            .unwrap(),
        TransitionResult::Conflict
    );
    assert!(matches!(
        store.advance_node("base-advance", transition.executions[0].clone()),
        Err(Error::RunnerConflict)
    ));
    drop(store);
    let snapshot = Store::open(dir.path())
        .unwrap()
        .runner_snapshot("base-run")
        .unwrap();
    assert_eq!(snapshot.executions[0].checkout_base.as_deref(), Some("abc"));
    assert_eq!(snapshot.run.generation, 1);
}

#[test]
fn run_chat_defaults_are_immutable_and_inherited_by_children() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let config = ChatConfig {
        harness: Some("codex".into()),
        model: Some("model".into()),
        reasoning: Some("high".into()),
        model_options: [("temperature".into(), serde_json::json!(0.2))].into(),
    };
    let parent = Run {
        id: "parent".into(),
        project_id: "p".into(),
        ticket_id: None,
        workflow_version_id: "v1".into(),
        title: "Project".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: Some(config.clone()),
        checkout: None,
        cwd: None,
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("config-start", parent.clone()).unwrap();
    let mut child = parent.clone();
    child.id = "child".into();
    child.parent_run_id = Some(parent.id.clone());
    child.default_chat_config = None;
    let mut updated = parent.clone();
    updated.generation = 1;
    let mut transition = RunnerTransition {
        run: updated,
        executions: vec![],
        asks: vec![],
        child_runs: vec![child.clone()],
        chats: vec![],
        tickets: vec![],
        reviews: vec![],
        evidence: vec![],
    };
    let mut invalid = transition.clone();
    invalid.child_runs[0].default_chat_config = Some(ChatConfig::default());
    assert!(
        store
            .apply_runner_transition("config-invalid-child", 0, invalid)
            .is_err()
    );
    assert_eq!(
        store
            .apply_runner_transition("config-child", 0, transition.clone())
            .unwrap(),
        TransitionResult::Applied
    );
    assert_eq!(
        store
            .apply_runner_transition("config-child", 0, transition.clone())
            .unwrap(),
        TransitionResult::Replayed
    );
    assert_eq!(
        store
            .runner_snapshot("child")
            .unwrap()
            .run
            .default_chat_config,
        Some(config.clone())
    );
    transition.run.generation = 2;
    transition.run.default_chat_config = None;
    transition.child_runs.clear();
    assert_eq!(
        store
            .apply_runner_transition("config-change", 1, transition)
            .unwrap(),
        TransitionResult::Conflict
    );
    child.id = "direct-child".into();
    store.start_run("config-direct-child", child).unwrap();
    drop(store);
    let reopened = Store::open(dir.path()).unwrap();
    assert_eq!(
        reopened
            .runner_snapshot("parent")
            .unwrap()
            .run
            .default_chat_config,
        Some(config.clone())
    );
    assert_eq!(
        reopened
            .runner_snapshot("direct-child")
            .unwrap()
            .run
            .default_chat_config,
        Some(config)
    );
}

fn imported_ticket(id: &str, source_id: &str) -> Ticket {
    let mut item = ticket();
    item.id = id.into();
    item.source = Some(TicketSource {
        kind: TicketSourceKind::MastWorkItem,
        id: source_id.into(),
    });
    item.linear = Some(LinearReference {
        id: Some("ENG-1".into()),
        url: None,
    });
    item
}
fn import_plan(store: &Store, tickets: Vec<Ticket>) -> ImportPlan {
    let snapshot = store.project_snapshot("p").unwrap();
    ImportPlan {
        project: snapshot.project,
        workflow: snapshot.workflows[0].clone(),
        version: snapshot.workflow_versions[0].clone(),
        tickets,
        dependencies: vec![],
    }
}
#[test]
fn import_matches_source_ids_and_undo_restores_prior_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let original = imported_ticket("local-id", "source-a");
    store
        .add_ticket("existing", original.clone(), vec![])
        .unwrap();
    let mut replacement = imported_ticket("proposed-id", "source-a");
    replacement.title = "Imported name".into();
    let second = imported_ticket("second-id", "source-b");
    let mut plan = import_plan(&store, vec![replacement, second]);
    plan.dependencies.push(TicketDependency {
        ticket_id: "second-id".into(),
        depends_on_ticket_id: "proposed-id".into(),
    });
    let project = store.subscribe_project("p").unwrap();
    project.recv().unwrap();
    store.apply_project_import(plan.clone(), "import").unwrap();
    assert!(project.try_recv().is_ok());
    store.apply_project_import(plan.clone(), "import").unwrap();
    assert!(project.try_recv().is_err());
    let snapshot = store.project_snapshot("p").unwrap();
    assert_eq!(
        snapshot
            .tickets
            .iter()
            .find(|ticket| ticket.id == "local-id")
            .unwrap()
            .title,
        "Imported name"
    );
    assert_eq!(snapshot.dependencies[0].depends_on_ticket_id, "local-id");
    let mut changed = plan;
    changed.tickets[0].title = "Different".into();
    assert!(store.apply_project_import(changed, "import").is_err());
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    store.undo_project_import("p", "undo").unwrap();
    store.undo_project_import("p", "undo").unwrap();
    let restored = store.project_snapshot("p").unwrap();
    assert_eq!(restored.tickets, vec![original]);
    assert!(restored.dependencies.is_empty());
}
#[test]
fn import_undo_refuses_ticket_activity_and_preserves_data() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let item = imported_ticket("ENG-1", "source-a");
    let plan = import_plan(&store, vec![item]);
    store.apply_project_import(plan, "import").unwrap();
    store.raise_ask("ask", ask()).unwrap();
    assert!(
        store
            .undo_project_import("p", "undo")
            .unwrap_err()
            .to_string()
            .contains("runs, chats or asks")
    );
    assert_eq!(store.project_snapshot("p").unwrap().tickets.len(), 1);
}
#[test]
fn import_new_project_can_be_undone_and_global_subscriber_notified() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let mut plan = import_plan(&store, vec![imported_ticket("new-ticket", "source")]);
    plan.project.id = "new-project".into();
    plan.project.workflow_id = "new-workflow".into();
    plan.workflow.id = "new-workflow".into();
    plan.version.id = "new-version".into();
    plan.version.workflow_id = "new-workflow".into();
    plan.tickets[0].project_id = "new-project".into();
    store.apply_project_import(plan, "new-import").unwrap();
    let global = store.subscribe_global().unwrap();
    global.recv().unwrap();
    let project = store.subscribe_project("new-project").unwrap();
    project.recv().unwrap();
    store
        .undo_project_import("new-project", "new-undo")
        .unwrap();
    assert!(matches!(global.try_recv().unwrap(), Change::Global(_)));
    assert!(matches!(
        project.try_recv(),
        Err(std::sync::mpsc::TryRecvError::Disconnected)
    ));
    assert!(store.project_snapshot("new-project").is_err());
}

#[test]
fn item_commands_preserve_state_and_refuse_active_run_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("item-add", ticket(), vec![]).unwrap();
    store
        .rename_ticket("item-rename", "ENG-1", " Renamed ")
        .unwrap();
    store
        .rename_ticket("item-rename", "ENG-1", " Renamed ")
        .unwrap();
    assert_eq!(
        store.project_snapshot("p").unwrap().tickets[0].title,
        "Renamed"
    );
    let run = Run {
        id: "active".into(),
        project_id: "p".into(),
        ticket_id: Some("ENG-1".into()),
        workflow_version_id: "v1".into(),
        title: "Run".into(),
        task: None,
        state: RunState::Running,
        current_node: None,
        default_chat_config: None,
        checkout: None,
        cwd: None,
        parent_run_id: None,
        parent_execution_id: None,
        generation: 0,
        loop_counts: Default::default(),
        started_at: None,
        elapsed_ms: None,
        panels: vec![],
    };
    store.start_run("item-run", run).unwrap();
    assert!(
        store
            .set_ticket_status("item-done", "ENG-1", TicketStatus::Done)
            .unwrap_err()
            .to_string()
            .contains("run is active")
    );
    assert_eq!(
        store.project_snapshot("p").unwrap().tickets[0].status,
        TicketStatus::Running
    );
}
#[test]
fn archive_chat_hides_it_and_cannot_be_undone_by_runtime_sync() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let chat = Chat {
        id: "archived".into(),
        project_id: Some("p".into()),
        ticket_id: None,
        role: None,
        name: "Chat".into(),
        harness: None,
        model: None,
        reasoning: None,
        model_options: Default::default(),
        state: ChatState::Idle,
        started_at: None,
        waiting_on_ask_id: None,
        archived: false,
    };
    store.put_chat("chat-add", chat.clone()).unwrap();
    store.archive_chat("archive", "archived").unwrap();
    store.archive_chat("archive", "archived").unwrap();
    assert!(store.global_snapshot().unwrap().chats.is_empty());
    assert!(store.project_snapshot("p").unwrap().chats.is_empty());
    assert!(store.put_chat("chat-sync", chat).is_err());
}

#[test]
fn run_subscriptions_report_committed_changes_across_handles() {
    let dir = tempfile::tempdir().unwrap();
    let mut reader = setup(dir.path());
    let mut writer = Store::open(dir.path()).unwrap();
    let changes = reader.subscribe_runs().unwrap();
    writer.add_ticket("event-ticket", ticket(), vec![]).unwrap();
    assert!(changes.try_recv().is_err());
    let run: Run = serde_json::from_value(serde_json::json!({"id":"event-run","projectId":"p","ticketId":"ENG-1","workflowVersionId":"v1","title":"Run","state":"running","currentNode":null})).unwrap();
    writer.start_run("event-run", run.clone()).unwrap();
    assert_eq!(
        changes.recv().unwrap(),
        RunChange {
            run_ids: vec![run.id.clone()],
            resolved_ask_ids: vec![]
        }
    );
    writer.start_run("event-run", run).unwrap();
    assert!(changes.try_recv().is_err());
    let mut question = ask();
    question.run_id = Some("event-run".into());
    writer.raise_ask("event-ask", question).unwrap();
    assert!(changes.try_recv().is_err());
    writer
        .resolve_ask(
            "event-resolve",
            "a",
            AskResolution {
                key: "yes".into(),
                label: "Approve".into(),
                by: "Michael".into(),
            },
        )
        .unwrap();
    assert_eq!(
        changes.recv().unwrap(),
        RunChange {
            run_ids: vec!["event-run".into()],
            resolved_ask_ids: vec!["a".into()]
        }
    );
    assert_eq!(
        reader.runner_snapshot("event-run").unwrap().run.generation,
        1
    );
    assert!(
        writer
            .resolve_ask(
                "event-resolve-again",
                "a",
                AskResolution {
                    key: "yes".into(),
                    label: "Approve".into(),
                    by: "Michael".into()
                }
            )
            .is_err()
    );
    assert!(changes.try_recv().is_err());
}

#[test]
fn child_run_changes_and_resolved_asks_wake_the_parent() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let changes = store.subscribe_runs().unwrap();
    let parent: Run = serde_json::from_value(serde_json::json!({"id":"parent-event","projectId":"p","ticketId":null,"workflowVersionId":"v1","title":"Parent","state":"running","currentNode":null})).unwrap();
    store.start_run("parent-event", parent.clone()).unwrap();
    changes.recv().unwrap();
    let mut child = parent;
    child.id = "child-event".into();
    child.parent_run_id = Some("parent-event".into());
    store.start_run("child-event", child).unwrap();
    assert_eq!(
        changes.recv().unwrap().run_ids,
        vec!["child-event", "parent-event"]
    );
    let mut question = ask();
    question.run_id = Some("child-event".into());
    store.raise_ask("child-ask", question).unwrap();
    store
        .resolve_ask(
            "child-answer",
            "a",
            AskResolution {
                key: "yes".into(),
                label: "Approve".into(),
                by: "Michael".into(),
            },
        )
        .unwrap();
    assert_eq!(
        changes.recv().unwrap(),
        RunChange {
            run_ids: vec!["child-event".into(), "parent-event".into()],
            resolved_ask_ids: vec!["a".into()]
        }
    );
}

#[test]
fn identical_import_is_noop_preserves_undo_and_can_be_reimported() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let original = imported_ticket("local", "source");
    store
        .add_ticket("existing-noop", original.clone(), vec![])
        .unwrap();
    let mut imported = imported_ticket("proposed", "source");
    imported.title = "Imported".into();
    let plan = import_plan(&store, vec![imported]);
    store
        .apply_project_import(plan.clone(), "first-import")
        .unwrap();
    let before = store.project_snapshot("p").unwrap();
    let events = store.subscribe_project("p").unwrap();
    events.recv().unwrap();
    store
        .apply_project_import(plan.clone(), "identical-import")
        .unwrap();
    assert_eq!(store.project_snapshot("p").unwrap(), before);
    assert!(events.try_recv().is_err());
    let mut different = plan.clone();
    different.tickets[0].title = "Different".into();
    assert!(
        store
            .apply_project_import(different, "identical-import")
            .is_err()
    );
    store.undo_project_import("p", "undo-noop").unwrap();
    assert_eq!(store.project_snapshot("p").unwrap().tickets, vec![original]);
    store.apply_project_import(plan, "reimport").unwrap();
    assert_eq!(
        store.project_snapshot("p").unwrap().tickets[0].title,
        "Imported"
    );
}

#[test]
fn project_execution_root_is_validated_canonicalized_and_replayable() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let project = root.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let alias = root.path().join("alias");
    symlink(&project, &alias).unwrap();
    let mut store = setup(&data);
    let changes = store.subscribe_project("p").unwrap();
    changes.recv().unwrap();
    for path in [
        "relative",
        "/path-that-does-not-exist/mast-next",
        data.to_str().unwrap(),
    ] {
        assert!(store
            .set_project_execution_root("p", path, "rejected")
            .is_err());
    }
    let protected_alias = root.path().join("protected-alias");
    symlink(&data, &protected_alias).unwrap();
    assert!(store
        .set_project_execution_root("p", protected_alias.to_str().unwrap(), "protected")
        .is_err());
    store
        .set_project_execution_root("p", alias.to_str().unwrap(), "set-root")
        .unwrap();
    store
        .set_project_execution_root("p", alias.to_str().unwrap(), "set-root")
        .unwrap();
    let Change::Project(snapshot) = changes.try_recv().unwrap() else {
        panic!("expected project snapshot")
    };
    assert_eq!(
        snapshot.project.execution_root.as_deref(),
        project.canonicalize().unwrap().to_str()
    );
    assert!(changes.try_recv().is_err());
    assert!(store
        .set_project_execution_root("p", project.to_str().unwrap(), "set-root")
        .is_err());
    drop(store);
    let store = Store::open(&data).unwrap();
    assert_eq!(
        store
            .project_snapshot("p")
            .unwrap()
            .project
            .execution_root
            .as_deref(),
        project.canonicalize().unwrap().to_str()
    );
}

#[test]
fn project_creation_is_atomic_and_accepts_an_optional_workflow() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    let folder = root.path().join("project");
    std::fs::create_dir(&folder).unwrap();
    let mut store = setup(&data);
    let path = folder.to_str().unwrap();
    assert!(store.create_project_record("bad", "Bad", path, Some("missing"), "bad").is_err());
    assert!(store.project_snapshot("bad").is_err());
    store.create_project_record("unattached", "New", path, None, "create-new").unwrap();
    store.create_project_record("unattached", "New", path, None, "create-new").unwrap();
    assert!(store.project_workflow("unattached").unwrap().is_none());
    assert_eq!(store.project_snapshot("unattached").unwrap().project.execution_root.as_deref(), folder.canonicalize().unwrap().to_str());
    store.create_project_record("attached", "Attached", path, Some("v1"), "create-attached").unwrap();
    assert_eq!(store.project_workflow("attached").unwrap().unwrap().effective_version_id, "v1");
    assert!(store.create_project_record("invalid", "Invalid", data.to_str().unwrap(), None, "invalid").is_err());
    assert!(store.project_snapshot("invalid").is_err());
}

#[test]
fn planner_records_notify_and_preserve_holds_across_ticket_updates() {
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("planner-ticket", ticket(), vec![]).unwrap();
    let run: Run = serde_json::from_value(json!({"id":"planner-run","projectId":"p","ticketId":"ENG-1","workflowVersionId":"v1","title":"Build","state":"running","currentNode":null})).unwrap();
    store.start_run("planner-start", run).unwrap();
    let project = store.subscribe_project("p").unwrap();
    let global = store.subscribe_global().unwrap();
    let runs = store.subscribe_runs().unwrap();
    project.recv().unwrap(); global.recv().unwrap();
    store.hold_ticket("hold", "ENG-1", "Waiting for API decision").unwrap();
    store.hold_ticket("hold", "ENG-1", "Waiting for API decision").unwrap();
    let held = store.project_snapshot("p").unwrap();
    assert_eq!(held.tickets[0].hold.as_ref().unwrap().reason, "Waiting for API decision");
    assert_eq!(held.tickets[0].status, TicketStatus::Running);
    assert_eq!(project.try_recv().unwrap(), Change::Project(held.clone()));
    assert!(project.try_recv().is_err());
    assert!(global.try_recv().is_ok());
    assert_eq!(runs.try_recv().unwrap().run_ids, vec!["planner-run"]);
    let mut stale = ticket(); stale.title = "Updated".into();
    store.update_ticket("stale-update", stale).unwrap();
    assert!(store.project_snapshot("p").unwrap().tickets[0].hold.is_some());
    let mut advanced = store.runner_snapshot("planner-run").unwrap().run;
    advanced.generation = 1;
    let transition = RunnerTransition { run: advanced, executions: vec![], asks: vec![], child_runs: vec![], chats: vec![], tickets: vec![ticket()], reviews: vec![], evidence: vec![] };
    assert_eq!(store.apply_runner_transition("held-transition", 0, transition).unwrap(), TransitionResult::Applied);
    assert!(store.project_snapshot("p").unwrap().tickets[0].hold.is_some());
    let change = PlanChange { id:"change".into(), project_id:"p".into(), ticket_id:"ENG-1".into(), run_id:"planner-run".into(), summary:"New API".into(), details:"Cases need an API".into(), state:PlanChangeState::Filed, planner_response:None };
    store.file_plan_change("file", change.clone()).unwrap();
    store.file_plan_change("file", change).unwrap();
    store.route_plan_change("route", "change").unwrap();
    let board = store.project_snapshot("p").unwrap().board;
    assert_eq!(board.open_plan_change_count, 1);
    assert_eq!(board.plan_change_counts.get("ENG-1"), Some(&1));
    assert!(board.columns.iter().flat_map(|column| &column.tickets).any(|ticket| ticket.hold.as_ref().is_some_and(|hold| hold.reason == "Waiting for API decision")));
    let inbox = store.global_snapshot().unwrap().inbox.groups.into_iter().find(|group| group.project_id == "p").unwrap();
    assert_eq!(inbox.open_plan_change_count, 1);
    assert_eq!(inbox.plan_change_counts.get("ENG-1"), Some(&1));
    assert_eq!(inbox.held_tickets.len(), 1);
    assert_eq!(inbox.plan_changes[0].state, PlanChangeState::Routed);
    assert_eq!(store.runner_snapshot("planner-run").unwrap().plan_changes.len(), 1);
    store.resolve_plan_change("resolve", "change", "Update the plan").unwrap();
    let revision = store.global_snapshot().unwrap().revision;
    store.resolve_plan_change("resolve-again", "change", "Different reply").unwrap();
    assert_eq!(store.global_snapshot().unwrap().revision, revision);
    let saved = store.project_snapshot("p").unwrap();
    assert_eq!(saved.plan_changes[0].planner_response.as_deref(), Some("Update the plan"));
    assert_eq!(saved.board.open_plan_change_count, 0);
    store.resume_ticket("resume", "ENG-1").unwrap();
    store.resume_ticket("resume-again", "ENG-1").unwrap();
    assert!(store.project_snapshot("p").unwrap().tickets[0].hold.is_none());
    drop(store);
    let reopened = Store::open(dir.path()).unwrap();
    assert_eq!(reopened.project_snapshot("p").unwrap().plan_changes[0].state, PlanChangeState::Resolved);
}

#[test]
fn chat_sessions_are_scoped_to_the_run_and_key() {
    use serde_json::json;
    let legacy: ChatSession = serde_json::from_value(json!({"runId":"session-run","chatKey":"ticket","chatId":"chat"})).unwrap();
    assert!(!legacy.ended);
    assert_eq!(serde_json::to_value(&legacy).unwrap(), json!({"runId":"session-run","chatKey":"ticket","chatId":"chat"}), "open sessions preserve legacy operation receipts");
    let mut ended = legacy; ended.ended = true;
    assert_eq!(serde_json::to_value(&ended).unwrap()["ended"], true);
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("session-ticket", ticket(), vec![]).unwrap();
    let run: Run = serde_json::from_value(json!({"id":"session-run","projectId":"p","ticketId":"ENG-1","workflowVersionId":"v1","title":"Build","state":"running","currentNode":null})).unwrap();
    store.start_run("session-start", run).unwrap();
    let chat: Chat = serde_json::from_value(json!({"id":"chat","projectId":null,"ticketId":"ENG-1","role":null,"name":"Ticket chat","harness":null,"model":null,"state":"idle","startedAt":null,"waitingOnAskId":null})).unwrap();
    store.put_chat("session-chat", chat).unwrap();
    let session = ChatSession { run_id:"session-run".into(), chat_key:"ticket".into(), chat_id:"chat".into(), ended:false };
    store.put_chat_session("save-session", session.clone()).unwrap();
    store.put_chat_session("save-session", session.clone()).unwrap();
    let revision = store.global_snapshot().unwrap().revision;
    store.put_chat_session("same-session", session.clone()).unwrap();
    assert_eq!(store.global_snapshot().unwrap().revision, revision);
    assert_eq!(store.runner_snapshot("session-run").unwrap().chat_sessions, vec![session.clone()]);
    assert_eq!(store.project_snapshot("p").unwrap().chat_sessions, vec![session.clone()]);
    let mut replacement: Chat = serde_json::from_value(json!({"id":"replacement","projectId":null,"ticketId":"ENG-1","role":null,"name":"Successor","harness":null,"model":null,"state":"idle","startedAt":null,"waitingOnAskId":null})).unwrap();
    store.put_chat("replacement-chat", replacement.clone()).unwrap();
    let successor = ChatSession { chat_id:"replacement".into(), ..session.clone() };
    store.put_chat_session("replace-session", successor.clone()).unwrap();
    assert_eq!(store.runner_snapshot("session-run").unwrap().chat_sessions, vec![successor.clone()]);
    let snapshot = store.runner_snapshot("session-run").unwrap();
    let mut run = snapshot.run.clone(); run.generation += 1; run.state = RunState::Completed;
    let transition = RunnerTransition { run, executions: vec![], asks: vec![], child_runs: vec![], chats: vec![], tickets: vec![], reviews: vec![], evidence: vec![] };
    assert!(store.end_sessions_and_transition("bad-end", snapshot.run.generation, transition.clone(), vec!["missing".into()]).is_err());
    assert_eq!(store.runner_snapshot("session-run").unwrap().run.state, RunState::Running);
    assert!(!store.runner_snapshot("session-run").unwrap().chat_sessions[0].ended);
    assert_eq!(store.end_sessions_and_transition("end-session", snapshot.run.generation, transition.clone(), vec!["ticket".into()]).unwrap(), TransitionResult::Applied);
    assert_eq!(store.end_sessions_and_transition("end-session", snapshot.run.generation, transition.clone(), vec!["ticket".into()]).unwrap(), TransitionResult::Replayed);
    assert_eq!(store.end_sessions_and_transition("end-session-conflict", snapshot.run.generation, transition, vec!["ticket".into()]).unwrap(), TransitionResult::Conflict);
    assert!(store.runner_snapshot("session-run").unwrap().chat_sessions[0].ended);
    assert!(store.put_chat_session("reopen-ended", successor).is_err());
    replacement.id = "other-project-chat".into(); replacement.ticket_id = None; replacement.project_id = Some("other".into());
    assert!(store.put_chat("wrong-project-chat", replacement).is_err());
    let missing = ChatSession { chat_id:"missing".into(), ..session };
    assert!(store.put_chat_session("bad-session", missing).is_err());
    drop(store);
    assert!(Store::open(dir.path()).unwrap().runner_snapshot("session-run").unwrap().chat_sessions[0].ended);
}

#[test]
fn version_one_store_migrates_without_losing_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("legacy-ticket", ticket(), vec![]).unwrap();
    let revision = store.global_snapshot().unwrap().revision;
    drop(store);
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    // Reconstruct the version-one single-row representation from a stand-in store.
    let mut json = serde_json::json!({"revision":0,"projects":{},"workflows":{},"versions":{},"tickets":{},"dependencies":[],"runs":{},"executions":{},"asks":{},"evidence":{},"reviews":{},"events":{},"active_versions":{},"chats":{},"spaces":{},"imports":{},"workflow_selections":{},"internal_versions":[],"unattached_projects":[],"import_placeholders":[]});
    {
        let mut query = db.prepare("SELECT collection, id, json FROM records").unwrap();
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))).unwrap();
        for row in rows {
            let (collection, id, value) = row.unwrap();
            let value: serde_json::Value = serde_json::from_str(&value).unwrap();
            if collection == "state" { json[&id] = value; }
            else if collection != "plan_changes" && collection != "chat_sessions" { json[&collection][&id] = value; }
        }
    }
    json["tickets"]["ENG-1"].as_object_mut().unwrap().remove("hold");
    db.execute("INSERT OR REPLACE INTO state(id, json) VALUES(1, ?1)", [json.to_string()]).unwrap();
    db.execute("DELETE FROM records", []).unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    drop(db);
    for _ in 0..2 {
        let store = Store::open(dir.path()).unwrap();
        let snapshot = store.project_snapshot("p").unwrap();
        assert_eq!(snapshot.revision, revision);
        assert_eq!(snapshot.tickets[0].title, "Build dashboard");
        assert!(snapshot.tickets[0].hold.is_none());
        assert!(snapshot.plan_changes.is_empty());
        drop(store);
    }
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
    assert_eq!(version, 4);
}

#[test]
fn ticket_write_persists_only_changed_records() {
    fn records(path: &std::path::Path) -> std::collections::BTreeMap<(String, String), String> {
        let db = Connection::open(path.join("mast-next.sqlite3")).unwrap();
        let mut query = db.prepare("SELECT collection,id,json FROM records").unwrap();
        query.query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?))).unwrap()
            .map(|row| row.unwrap()).collect()
    }
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let before = records(dir.path());
    store.rename_ticket("rename", "ENG-1", "Renamed ticket").unwrap();
    let after = records(dir.path());
    let changed: Vec<_> = after.iter().filter(|(key, value)| before.get(*key) != Some(*value)).map(|(key, _)| key.clone()).collect();
    assert_eq!(changed, vec![("state".into(), "revision".into()), ("tickets".into(), "ENG-1".into())]);
    assert_eq!(before.len(), after.len());
}

#[test]
fn project_rename_and_delete_preserve_folder_and_refuse_active_runs() {
    let dir = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let marker = folder.path().join("keep.txt");
    std::fs::write(&marker, "project files").unwrap();
    let mut store = setup(dir.path());
    store.set_project_execution_root("p", folder.path().to_str().unwrap(), "folder").unwrap();
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    store.rename_project("rename-project", "p", "  Renamed  ").unwrap();
    store.rename_project("rename-project", "p", "  Renamed  ").unwrap();
    assert_eq!(store.project_snapshot("p").unwrap().project.name, "Renamed");
    let mut run: Run = serde_json::from_value(serde_json::json!({"id":"run", "projectId":"p", "ticketId":"ENG-1", "workflowVersionId":"v1", "title":"Run", "state":"running", "currentNode":null})).unwrap();
    store.start_run("start", run.clone()).unwrap();
    store.raise_ask("ask", ask()).unwrap();
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"chat", "projectId":null, "ticketId":"ENG-1", "role":null, "name":"Chat", "harness":null, "model":null, "state":"idle", "startedAt":null, "waitingOnAskId":null})).unwrap();
    store.put_chat("chat", chat).unwrap();
    store.put_chat_session("session", ChatSession { run_id:"run".into(), chat_key:"ticket".into(), chat_id:"chat".into(), ended:false }).unwrap();
    assert_eq!(store.set_project_archived("archive-active", "p", true).unwrap_err().to_string(), "Stop the run first");
    assert_eq!(store.delete_project("delete", "p").unwrap_err().to_string(), "Stop the run first");
    assert_eq!(store.project_snapshot("p").unwrap().tickets.len(), 1);
    run.state = RunState::Stopped; run.generation = 1;
    let execution: NodeExecution = serde_json::from_value(serde_json::json!({"id":"execution", "runId":"run", "nodeId":"implement", "state":"stopped", "chat":null})).unwrap();
    let transition = RunnerTransition { run, executions: vec![execution], asks: vec![], child_runs: vec![], chats: vec![], tickets: vec![], reviews: vec![], evidence: vec![] };
    store.apply_runner_transition("stop", 0, transition).unwrap();
    fn records(path: &std::path::Path) -> std::collections::BTreeMap<(String, String), String> {
        let db = Connection::open(path.join("mast-next.sqlite3")).unwrap();
        let mut query = db.prepare("SELECT collection,id,json FROM records WHERE collection != 'deleted_projects' AND NOT (collection='state' AND id='revision')").unwrap();
        query.query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?))).unwrap().map(|row| row.unwrap()).collect()
    }
    let before = records(dir.path());
    let changes = store.subscribe_global().unwrap(); changes.recv().unwrap();
    store.delete_project("delete", "p").unwrap();
    store.delete_project("delete", "p").unwrap();
    assert!(matches!(changes.recv().unwrap(), Change::Global(snapshot) if snapshot.map.projects.is_empty()));
    assert!(store.project_snapshot("p").is_err());
    assert!(store.global_snapshot().unwrap().map.projects.is_empty());
    assert!(store.workflow_library().unwrap().workflows.iter().any(|workflow| workflow.id == "w"));
    assert_eq!(std::fs::read_to_string(marker).unwrap(), "project files");
    drop(store);
    assert!(Store::open(dir.path()).unwrap().global_snapshot().unwrap().map.projects.is_empty());
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let remaining: i64 = db.query_row("SELECT count(*) FROM records WHERE collection IN ('projects','tickets','runs','executions','asks','chats','chat_sessions','workflow_selections')", [], |row| row.get(0)).unwrap();
    assert_eq!(remaining, 0);
    drop(db);
    let mut store = Store::open(dir.path()).unwrap();
    assert_eq!(store.recovery_snapshot().unwrap().deleted_projects[0].id, "p");
    store.restore_project("restore", "p").unwrap();
    store.restore_project("restore", "p").unwrap();
    assert_eq!(records(dir.path()), before);
    assert!(store.recovery_snapshot().unwrap().deleted_projects.is_empty());
}

#[test]
fn duplicate_project_preserves_workflow_without_copying_tickets() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    store.duplicate_project("duplicate", "p", "copy").unwrap();
    store.duplicate_project("duplicate", "p", "copy").unwrap();
    let original = store.project_snapshot("p").unwrap();
    let copy = store.project_snapshot("copy").unwrap();
    assert_eq!(copy.project.name, format!("Copy of {}", original.project.name));
    assert_eq!(copy.project.workflow_id, original.project.workflow_id);
    let selected = store.project_workflow("p").unwrap().unwrap();
    let copied_selection = store.project_workflow("copy").unwrap().unwrap();
    assert_eq!(copied_selection.version_id, selected.version_id);
    assert_eq!(copied_selection.effective_version_id, selected.effective_version_id);
    assert_eq!(copy.project.execution_root, original.project.execution_root);
    assert!(copy.tickets.is_empty());
    assert!(copy.runs.is_empty());
    drop(store);
    assert_eq!(Store::open(dir.path()).unwrap().project_snapshot("copy").unwrap().project.name, copy.project.name);
}

#[test]
fn project_archive_persists_and_can_be_reversed() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.set_project_archived("archive", "p", true).unwrap();
    assert!(store.global_snapshot().unwrap().map.projects.is_empty());
    assert_eq!(store.recovery_snapshot().unwrap().archived_projects[0].id, "p");
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    assert!(store.global_snapshot().unwrap().map.projects.is_empty());
    store.set_project_archived("unarchive", "p", false).unwrap();
    assert_eq!(store.global_snapshot().unwrap().map.projects[0].project.id, "p");
    assert!(store.recovery_snapshot().unwrap().archived_projects.is_empty());
}

#[test]
fn project_restore_refuses_existing_ids_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    store.delete_project("delete", "p").unwrap();
    store.create_project_record("p", "Replacement", folder.path().to_str().unwrap(), None, "replacement").unwrap();
    let before = store.global_snapshot().unwrap();
    assert!(store.restore_project("restore", "p").unwrap_err().to_string().contains("existing id"));
    assert_eq!(store.global_snapshot().unwrap(), before);
    assert_eq!(store.project_snapshot("p").unwrap().project.name, "Replacement");
}

#[test]
fn deleted_ticket_restores_dependencies_and_archive_after_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket-one", ticket(), vec![]).unwrap();
    let mut other = ticket();
    other.id = "ENG-2".into();
    let dependency = TicketDependency { ticket_id: other.id.clone(), depends_on_ticket_id: "ENG-1".into() };
    store.add_ticket("ticket-two", other, vec![dependency.clone()]).unwrap();
    store.set_ticket_archived("archive", "ENG-1", true).unwrap();
    store.delete_ticket("delete", "ENG-1").unwrap();
    assert!(store.project_snapshot("p").unwrap().dependencies.is_empty());
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    assert_eq!(store.recovery_snapshot().unwrap().deleted_tickets[0].id, "ENG-1");
    store.restore_ticket("restore", "ENG-1").unwrap();
    let project = store.project_snapshot("p").unwrap();
    assert_eq!(project.dependencies, vec![dependency]);
    assert_eq!(project.archived_tickets, vec!["ENG-1"]);
    store.set_ticket_archived("unarchive", "ENG-1", false).unwrap();
    assert!(store.project_snapshot("p").unwrap().archived_tickets.is_empty());
}

#[test]
fn ticket_delete_refuses_working_chat() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("ticket", ticket(), vec![]).unwrap();
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"c","projectId":null,"ticketId":"ENG-1","name":"Worker","state":"working"})).unwrap();
    store.put_chat("chat", chat).unwrap();
    assert_eq!(store.global_snapshot().unwrap().chats[0].project_id.as_deref(), Some("p"));
    assert!(store.delete_ticket("delete", "ENG-1").unwrap_err().to_string().contains("finish"));
    assert_eq!(store.project_snapshot("p").unwrap().tickets.len(), 1);
}

#[test]
fn chat_rename_archive_delete_and_restore_survive_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"chat","projectId":"p","name":"Original","state":"idle"})).unwrap();
    store.put_chat("add-chat", chat.clone()).unwrap();
    store.rename_chat("rename-chat", "chat", "Renamed").unwrap();
    store.put_chat("sync-chat", chat.clone()).unwrap();
    assert_eq!(store.global_snapshot().unwrap().chats[0].name, "Renamed");
    store.archive_chat("archive-chat", "chat").unwrap();
    assert_eq!(store.recovery_snapshot().unwrap().archived_chats[0].name, "Renamed");
    store.restore_archived_chat("unarchive-chat", "chat").unwrap();
    store.delete_chat("delete-chat", "chat").unwrap();
    store.put_chat("sync-deleted", chat).unwrap();
    assert!(store.global_snapshot().unwrap().chats.is_empty());
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    assert_eq!(store.recovery_snapshot().unwrap().deleted_chats[0].id, "chat");
    store.restore_deleted_chat("restore-chat", "chat").unwrap();
    assert_eq!(store.global_snapshot().unwrap().chats[0].name, "Renamed");
}

#[test]
fn workflow_delete_checks_usage_and_restores_archived_versions() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    assert!(store.delete_workflow("delete-used", "w", false).unwrap_err().to_string().contains("Warehouse"));
    assert!(store.delete_workflow("delete-used-version", "v1", true).unwrap_err().to_string().contains("Warehouse"));
    let mut version = store.workflow_library().unwrap().versions[0].clone();
    version.id = "v2".into();
    version.workflow_id = "w2".into();
    store.create_workflow("create-independent", Workflow { id: "w2".into(), name: "Independent".into() }, version).unwrap();
    store.set_workflow_archived("archive-version", "v2", true, true).unwrap();
    store.delete_workflow("delete-version", "v2", true).unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    assert_eq!(store.recovery_snapshot().unwrap().deleted_workflow_versions[0].id, "v2");
    store.restore_workflow("restore-version", "v2", true).unwrap();
    assert_eq!(store.workflow_library().unwrap().archived_versions, vec!["v2"]);
    store.delete_workflow("delete-workflow", "w2", false).unwrap();
    store.restore_workflow("restore-workflow", "w2", false).unwrap();
    assert!(store.workflow_library().unwrap().versions.iter().any(|v| v.id == "v2"));
}

#[test]
fn chat_delete_refuses_a_working_turn() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"working-chat","projectId":"p","name":"Working","state":"working"})).unwrap();
    store.put_chat("add-working-chat", chat).unwrap();
    assert!(store.delete_chat("delete-working-chat", "working-chat").unwrap_err().to_string().contains("turn"));
    assert_eq!(store.global_snapshot().unwrap().chats.len(), 1);
}

#[test]
fn purge_deleted_projects_only_removes_expired_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.delete_project("delete-old", "p").unwrap();
    store.create_project_record("recent", "Recent", folder.path().to_str().unwrap(), None, "create-recent").unwrap();
    store.delete_project("delete-recent", "recent").unwrap();
    drop(store);
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let old = (chrono::Utc::now() - chrono::Duration::days(31)).to_rfc3339();
    let json: String = db.query_row("SELECT json FROM records WHERE collection='deleted_projects' AND id='p'", [], |row| row.get(0)).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&json).unwrap();
    value["deleted_at"] = old.into();
    db.execute("UPDATE records SET json=?1 WHERE collection='deleted_projects' AND id='p'", [value.to_string()]).unwrap();
    drop(db);
    let mut store = Store::open(dir.path()).unwrap();
    store.purge_deleted_projects_before(chrono::Utc::now() - chrono::Duration::days(30)).unwrap();
    let deleted = store.recovery_snapshot().unwrap().deleted_projects;
    assert_eq!(deleted.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["recent"]);
    assert!(store.restore_project("restore-old", "p").is_err());
    store.restore_project("restore-recent", "recent").unwrap();
}

#[test]
fn purge_and_empty_cover_every_deleted_kind_and_keep_chat_tombstones() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("first-ticket", ticket(), vec![]).unwrap();
    let mut recent = ticket(); recent.id = "ENG-2".into();
    store.add_ticket("second-ticket", recent, vec![]).unwrap();
    store.delete_ticket("delete-first", "ENG-1").unwrap();
    store.delete_ticket("delete-second", "ENG-2").unwrap();
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"deleted-chat","projectId":"p","name":"Chat","state":"idle"})).unwrap();
    store.put_chat("add-chat-for-purge", chat.clone()).unwrap();
    store.delete_chat("delete-chat-for-purge", "deleted-chat").unwrap();
    let mut version = store.workflow_library().unwrap().versions[0].clone();
    version.id = "v2".into(); version.workflow_id = "w2".into();
    store.create_workflow("create-w2", Workflow { id:"w2".into(), name:"Workflow 2".into() }, version.clone()).unwrap();
    store.delete_workflow("delete-v2", "v2", true).unwrap();
    version.id = "v3".into(); version.workflow_id = "w3".into();
    store.create_workflow("create-w3", Workflow { id:"w3".into(), name:"Workflow 3".into() }, version).unwrap();
    store.delete_workflow("delete-w3", "w3", false).unwrap();
    store.delete_project("delete-p", "p").unwrap();
    drop(store);
    let db = Connection::open(dir.path().join("mast-next.sqlite3")).unwrap();
    let old = (chrono::Utc::now() - chrono::Duration::days(31)).to_rfc3339();
    for (collection, id) in [("deleted_projects", "p"), ("deleted_tickets", "ENG-1"), ("deleted_chats", "deleted-chat"), ("deleted_workflows", "w3"), ("deleted_workflow_versions", "v2")] {
        let json: String = db.query_row("SELECT json FROM records WHERE collection=?1 AND id=?2", [collection, id], |row| row.get(0)).unwrap();
        let mut value: serde_json::Value = serde_json::from_str(&json).unwrap();
        value["deleted_at"] = old.clone().into();
        db.execute("UPDATE records SET json=?1 WHERE collection=?2 AND id=?3", rusqlite::params![value.to_string(), collection, id]).unwrap();
    }
    drop(db);
    let mut store = Store::open(dir.path()).unwrap();
    store.purge_deleted_projects_before(chrono::Utc::now() - chrono::Duration::days(30)).unwrap();
    let global = store.recovery_snapshot().unwrap();
    assert!(global.deleted_projects.is_empty());
    assert_eq!(global.deleted_tickets.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), vec!["ENG-2"]);
    assert!(global.deleted_chats.is_empty() && global.deleted_workflows.is_empty() && global.deleted_workflow_versions.is_empty());
    store.put_chat("sync-after-purge", chat).unwrap();
    assert!(store.global_snapshot().unwrap().chats.is_empty());
    store.empty_deleted_projects("empty-all").unwrap();
    assert!(store.recovery_snapshot().unwrap().deleted_tickets.is_empty());
}

#[test]
fn permanent_chat_deletion_survives_runtime_sync_and_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    let chat: Chat = serde_json::from_value(serde_json::json!({"id":"chat","projectId":"p","name":"Chat","state":"idle"})).unwrap();
    store.put_chat("add", chat.clone()).unwrap();
    store.delete_chat("delete", "chat").unwrap();
    store.delete_snapshot("permanent", "chat", "chat").unwrap();
    drop(store);
    let mut store = Store::open(dir.path()).unwrap();
    store.put_chat("sync", chat).unwrap();
    assert!(store.global_snapshot().unwrap().chats.is_empty());
    assert!(store.restore_deleted_chat("restore", "chat").is_err());
}

#[test]
fn permanent_deletion_removes_ticket_and_workflow_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = setup(dir.path());
    store.add_ticket("add-ticket", ticket(), vec![]).unwrap();
    store.delete_ticket("delete-ticket", "ENG-1").unwrap();
    store.delete_snapshot("permanent-ticket", "ticket", "ENG-1").unwrap();
    assert!(store.restore_ticket("restore-ticket", "ENG-1").is_err());
    let mut version = store.workflow_library().unwrap().versions[0].clone();
    version.id = "v2".into(); version.workflow_id = "w2".into();
    store.create_workflow("create-w2", Workflow { id: "w2".into(), name: "Workflow 2".into() }, version).unwrap();
    store.delete_workflow("delete-v2", "v2", true).unwrap();
    store.delete_snapshot("permanent-v2", "workflowVersion", "v2").unwrap();
    assert!(store.restore_workflow("restore-v2", "v2", true).is_err());
    store.delete_workflow("delete-w2", "w2", false).unwrap();
    store.delete_snapshot("permanent-w2", "workflow", "w2").unwrap();
    assert!(store.restore_workflow("restore-w2", "w2", false).is_err());
}

#[test]
fn start_choices_and_review_drafts_survive_store_reopen_and_deletion() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = setup(directory.path());
    let config = LastStartConfig { harness: "mock".into(), model: Some("model-x".into()), reasoning: Some("high".into()), model_options: Default::default(), worktree: "shared".into() };
    let review: Review = serde_json::from_value(serde_json::json!({"id":"review-draft","projectId":"p","state":"open","title":"Review","comments":[]})).unwrap();
    store.put_review("review-draft", review).unwrap();
    let draft = ReviewDraft { id:"draft".into(), path:"src/main.rs".into(), line:12, text:"Check this".into() };
    store.set_last_start_config("start-config", "p", config.clone()).unwrap();
    store.set_review_draft("save-draft", "review-draft", draft.clone(), false).unwrap();
    drop(store);
    let mut reopened = Store::open(directory.path()).unwrap();
    let snapshot = reopened.project_snapshot("p").unwrap();
    assert_eq!(snapshot.project.last_start_config, Some(config));
    assert_eq!(snapshot.reviews[0].drafts, vec![draft.clone()]);
    reopened.set_review_draft("delete-draft", "review-draft", draft, true).unwrap();
    drop(reopened);
    let reopened = Store::open(directory.path()).unwrap();
    assert!(reopened.project_snapshot("p").unwrap().reviews[0].drafts.is_empty());
}
