use std::collections::BTreeSet;
use mast_next_shell::bridge::contract;
use serde_json::{json, Value};

fn check<T: serde::de::DeserializeOwned + serde::Serialize>(name: &str, fixture: Value) {
    let typed: T = serde_json::from_value(fixture).unwrap();
    let value = serde_json::to_value(typed).unwrap();
    let source = include_str!("../../src/api/contract.ts");
    let body = source.split_once(&format!("export interface {name} {{")).unwrap().1.split_once('}').unwrap().0;
    let typescript: BTreeSet<_> = body.lines().map(str::trim).filter(|line|!line.starts_with('/') && !line.starts_with('*')).filter_map(|line|line.split_once(':').map(|(name,_)|name.trim().trim_end_matches('?'))).collect();
    let rust: BTreeSet<_> = value.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(rust, typescript, "{name} fields differ");
}

#[test]
fn serialized_records_match_typescript_fields() {
    check::<contract::Space>("Space",json!({"id":"s","name":"Space"}));
    check::<contract::Project>("Project",json!({"id":"p","spaceId":"s","name":"Project","workflow":{"name":"Flow","definitionId":"flow","version":1,"latestVersion":2,"hasOverrides":false,"definition":{},"problems":[],"layout":{}}}));
    check::<contract::ProjectWorkflow>("ProjectWorkflow",json!({"name":"Flow","definitionId":"flow","version":1,"latestVersion":2,"hasOverrides":false,"definition":{},"problems":[],"layout":{}}));
    check::<contract::WorkflowProblem>("WorkflowProblem",json!({"code":"missing","node":null,"message":"Missing"}));
    check::<mast_proto::WorkOutlineActor>("WorkOutlineActor",json!({"kind":"agent","deviceId":"device","chatId":"chat","messageId":"message"}));
    check::<contract::WorkflowStep>("WorkflowStep",json!({"nodeId":"review","updatedAt":1,"setBy":{"kind":"agent","deviceId":"device","chatId":"chat","messageId":"message"}}));
    check::<contract::ExternalReference>("ExternalReference",json!({"kind":"pr","url":"https://example.com","label":null}));
    check::<contract::Item>("Item",json!({"id":"i","spaceId":"s","projectId":null,"parentId":null,"depth":0,"isProject":false,"completedAt":null,"createdAt":1,"title":"Item","status":"active","statusLabel":"In progress","externalReferences":[],"chatIds":[],"itemUrl":null,"itemRef":null,"workflowStep":null}));
    check::<contract::DecisionLink>("DecisionLink",json!({"label":"Evidence","target":{"type":"artifact","id":"a"}}));
    check::<contract::DecisionFact>("DecisionFact",json!({"label":"Result","value":"Passed"}));
    check::<contract::DecisionDeepLink>("DecisionDeepLink",json!({"kind":"unavailable","chatId":null,"url":null,"note":"No chat"}));
    check::<contract::DecisionOption>("DecisionOption",json!({"id":"o","label":"Option","detail":null}));
    check::<contract::Decision>("Decision",json!({"id":"d","itemId":"i","itemTitle":null,"createdAt":1,"chatId":null,"kind":"ask","text":"Review","info":null,"links":[],"facts":[],"revision":"revision","options":[],"deepLink":{"kind":"unavailable","chatId":null,"url":null,"note":"No chat"}}));
    check::<contract::Chat>("Chat",json!({"id":"c","title":"Chat","displayTitle":"Chat","status":"idle","model":null,"harness":null,"parentId":null,"lastActivityAt":null,"isActive":false,"deepLink":null}));
    check::<contract::Account>("Account",json!({"id":"a","name":"Account","harness":"example","usagePercent":null,"usage":null,"usageUnavailableReason":"Unavailable","usageHistory":null}));
    check::<contract::RecentEntry>("RecentEntry",json!({"id":"event","at":1,"kind":"decisionResolved","title":"Review","projectId":null,"itemId":null,"chatId":null,"deepLink":null,"outcome":"approved","via":"card"}));
    let snapshot=json!({"connection":"connected","ready":false,"readOnly":true,"loading":["spaces"],"spaces":[],"projects":[],"items":[],"decisions":[],"chats":[],"accounts":[],"recent":[]});
    check::<contract::Snapshot>("Snapshot",snapshot.clone());
    check::<contract::SnapshotDelta>("SnapshotDelta",json!({"snapshot":snapshot}));
    check::<contract::SnapshotMessage>("SnapshotMessage",json!({"contractVersion":1,"type":"snapshot","seq":1,"snapshot":snapshot}));
    let empty=json!({"projects":[],"items":[],"decisions":[],"chats":[],"accounts":[],"recent":[]});
    let metadata=json!({"connection":"connected","ready":false,"readOnly":true,"loading":[],"spaces":[]});
    check::<contract::EntityUpserts>("EntityUpserts",empty.clone());
    check::<contract::EntityRemoves>("EntityRemoves",empty.clone());
    check::<contract::SnapshotMetadata>("SnapshotMetadata",metadata.clone());
    check::<contract::PatchMessage>("PatchMessage",json!({"contractVersion":1,"type":"patch","seq":2,"upserts":empty,"removes":empty,"metadata":metadata}));
    check::<contract::Transcript>("Transcript",json!({"chatId":"c","messages":[],"historyPending":false}));
    check::<contract::Vitals>("Vitals",json!({"working":0,"waiting":0,"idle":0,"cpuPercent":null,"memoryUsedBytes":null,"memoryTotalBytes":null,"diskFreeBytes":null,"accounts":[]}));
}
