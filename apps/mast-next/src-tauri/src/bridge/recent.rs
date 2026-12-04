use mast_proto::{Chat, Session, SessionStatus, WorkItemEffectiveStatus, WorkOutlineSnapshot};
use serde_json::{json,Value};
use std::collections::{HashMap,HashSet};

const WINDOW:i64=48*60*60*1000;
pub fn now()->i64 {std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64}

fn project_id(outline:&WorkOutlineSnapshot,id:&str)->Option<String> {
    let items:HashMap<_,_>=outline.items.iter().map(|item|(item.id.as_str(),item)).collect();
    let mut current=Some(id);let mut seen=HashSet::new();
    while let Some(id)=current {
        if !seen.insert(id) {break}
        let item=items.get(id)?;
        if item.is_project {return Some(item.id.clone())}
        current=item.parent_work_item_id.as_deref();
    }
    None
}

pub fn item_transitions(previous:&WorkOutlineSnapshot,current:&WorkOutlineSnapshot,at:i64)->Vec<Value> {
    let old:HashMap<_,_>=previous.items.iter().map(|item|(item.id.as_str(),item)).collect();
    current.items.iter().filter(|item|item.effective_status==WorkItemEffectiveStatus::Completed && old.get(item.id.as_str()).is_some_and(|previous|previous.effective_status!=WorkItemEffectiveStatus::Completed)).map(|item|json!({
        "id":format!("itemStatusChanged:{}:{at}",item.id),"at":at,"kind":"itemStatusChanged","title":item.title,
        "projectId":project_id(current,&item.id),"itemId":item.id,"chatId":null,"deepLink":null,"outcome":null,"via":null
    })).collect()
}

pub fn chat_transitions(previous:&[Session],current:&[Session],chats:&[Chat],outlines:&[WorkOutlineSnapshot],locator:Option<&str>)->Vec<Value> {
    let old:HashMap<_,_>=previous.iter().map(|session|(session.chat_id.as_str(),session)).collect();
    current.iter().filter_map(|session| {
        let prior=old.get(session.chat_id.as_str())?;
        if prior.status!=SessionStatus::Working || session.status!=SessionStatus::Idle || session.last_completed_turn.is_none() || session.last_completed_turn==prior.last_completed_turn {return None}
        let chat=chats.iter().find(|chat|chat.id==session.chat_id)?;
        let item=outlines.iter().find_map(|outline|outline.items.iter().find(|item|item.chat_ids.contains(&chat.id)).map(|item|(outline,item)));
        let at=session.updated_at.timestamp_millis();
        Some(json!({"id":format!("chatFinished:{}:{}",chat.id,session.last_completed_turn.as_deref().unwrap_or_default()),"at":at,"kind":"chatFinished","title":super::chat_titles::display_title(chat.title.as_deref(),None),"projectId":item.as_ref().and_then(|(outline,item)|project_id(outline,&item.id)),"itemId":item.map(|(_,item)|item.id.clone()),"chatId":chat.id,"deepLink":super::links::chat_link(&chat.id,locator),"outcome":null,"via":null}))
    }).collect()
}

pub fn snapshot(outlines:&[WorkOutlineSnapshot],observed:&[Value],at:i64,locator:Option<&str>)->Vec<Value> {
    let mut events=observed.to_vec();
    for outline in outlines {for request in &outline.user_action_requests {
        let Some(resolution)=request.resolution.as_ref() else {continue};
        if request.is_open() {continue}
        let chat_id=(!request.chat_id.is_empty()).then_some(request.chat_id.as_str());
        events.push(json!({"id":format!("decisionResolved:{}",request.id),"at":resolution.at,"kind":"decisionResolved","title":request.text,"projectId":project_id(outline,&request.work_item_id),"itemId":if request.work_item_id.is_empty(){None}else{Some(&request.work_item_id)},"chatId":chat_id,"deepLink":chat_id.and_then(|id|super::links::chat_link(id,locator)),"outcome":resolution.outcome,"via":resolution.via}));
    }}
    events.retain(|event|event["at"].as_i64().is_some_and(|time|time>=at-WINDOW && time<=at));
    events.sort_by(|a,b|b["at"].as_i64().cmp(&a["at"].as_i64()).then_with(||a["id"].as_str().cmp(&b["id"].as_str())));
    events.dedup_by(|a,b|a["id"]==b["id"]);
    events.truncate(200);events
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_sorts_and_caps_resolutions() {
        let at=1_000_000_000_i64;
        let requests=(0..205).map(|i|json!({"id":format!("request-{i}"),"workItemId":"item","text":"Review","state":"resolved","resolution":{"at":at-i,"outcome":"approved","via":"card"}})).chain([json!({"id":"stale","text":"Old","state":"resolved","resolution":{"at":at-WINDOW-1}}),json!({"id":"future","text":"Future","state":"resolved","resolution":{"at":at+1}})]).collect::<Vec<_>>();
        let outline:WorkOutlineSnapshot=serde_json::from_value(json!({"spaceId":"s","items":[{"id":"project","spaceId":"s","title":"Project","isProject":true},{"id":"item","spaceId":"s","title":"Item","parentWorkItemId":"project"}],"userActionRequests":requests})).unwrap();
        let events=snapshot(&[outline],&[],at,None);
        assert_eq!(events.len(),200);assert_eq!(events[0]["id"],"decisionResolved:request-0");
        assert_eq!(events[0]["projectId"],"project");assert_eq!(events[0]["outcome"],"approved");assert_eq!(events[0]["via"],"card");
        assert!(events.windows(2).all(|pair|pair[0]["at"].as_i64()>=pair[1]["at"].as_i64()));
    }
    #[test]
    fn records_only_observed_completion_and_successful_chat_turns() {
        let initial:WorkOutlineSnapshot=serde_json::from_value(json!({"spaceId":"s","items":[{"id":"project","spaceId":"s","isProject":true},{"id":"item","spaceId":"s","title":"Test item","parentWorkItemId":"project","effectiveStatus":"active","chatIds":["chat"]}]})).unwrap();
        let mut complete=initial.clone();complete.items[1].effective_status=WorkItemEffectiveStatus::Completed;
        let event=item_transitions(&initial,&complete,123);assert_eq!(event.len(),1);assert_eq!(event[0]["projectId"],"project");
        assert!(item_transitions(&complete,&complete,124).is_empty());
        let working:Session=serde_json::from_value(json!({"chatId":"chat","deviceId":"device","status":"working","startedAt":null,"updatedAt":"2026-01-01T00:00:00Z"})).unwrap();
        let mut idle=working.clone();idle.status=SessionStatus::Idle;
        let chat:Chat=serde_json::from_value(json!({"id":"chat","deviceId":"device","title":"Build","archived":false,"createdAt":"2026-01-01T00:00:00Z"})).unwrap();
        assert!(chat_transitions(&[working.clone()],&[idle.clone()],&[chat.clone()],&[initial.clone()],None).is_empty());
        idle.last_completed_turn=Some("turn-a".into());
        let events=chat_transitions(&[working],&[idle],&[chat],&[initial],None);
        assert_eq!(events.len(),1);assert_eq!(events[0]["kind"],"chatFinished");assert_eq!(events[0]["itemId"],"item");
    }
}
