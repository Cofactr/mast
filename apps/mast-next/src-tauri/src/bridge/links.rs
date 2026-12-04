use mast_proto::{AuthState, EngineInfo, WorkspaceScope};
use sha2::{Digest, Sha256};

/// Matches the locator in crates/ui/src/links.rs and the MCP display tools.
pub fn workspace_locator(info: &EngineInfo, auth: Option<&AuthState>) -> Option<String> {
    let identity = match info.workspace_scope {
        WorkspaceScope::Local if !info.device_id.is_empty() => format!("device:{}",info.device_id),
        WorkspaceScope::Local => return None,
        _ => match auth? {
            AuthState::SignedIn {user,org_id} => format!("user:{}:org:{}",user.id,org_id.as_deref().unwrap_or("personal")),
            _ => return None,
        },
    };
    let digest = Sha256::digest(format!("{:?}\0{}",info.workspace_scope,identity));
    Some(format!("{digest:x}")[..16].to_owned())
}

pub fn chat_link(chat_id:&str, locator:Option<&str>) -> Option<String> {
    let locator = locator?;
    if chat_id.is_empty() {return None}
    let encode = |s:&str|s.bytes().map(|b|if b.is_ascii_alphanumeric() || matches!(b,b'-'|b'_'|b'.'|b'~') {(b as char).to_string()} else {format!("%{b:02X}")}).collect::<String>();
    Some(format!("mast://open/chat/{}?workspace={}",encode(chat_id),encode(locator)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_mast_locator_algorithm_and_escapes_chat_ids() {
        let info = EngineInfo {device_id:"device-a".into(),workspace_scope:WorkspaceScope::Local,cursor_sdk_version:None,capabilities:vec![]};
        // Independently constructed using the exact preimage in the existing UI helper.
        let digest = Sha256::digest(b"Local\0device:device-a");
        let expected = format!("{digest:x}")[..16].to_string();
        assert_eq!(workspace_locator(&info,None).as_deref(),Some(expected.as_str()));
        assert_eq!(chat_link("chat /1",Some("abc")),Some("mast://open/chat/chat%20%2F1?workspace=abc".into()));
    }
}
