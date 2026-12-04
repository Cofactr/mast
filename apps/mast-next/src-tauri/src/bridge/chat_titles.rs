use mast_doc::{MessagePart,MessageRole,SessionMessageEntry};

fn compact(text:&str)->Option<String> {
    let joined=text.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.is_empty() {return None}
    if joined.chars().count()<=80 {return Some(joined)}
    let mut shortened=joined.chars().take(79).collect::<String>();
    while shortened.ends_with(' ') {shortened.pop();}
    shortened.push('…');Some(shortened)
}

fn strip_prefixes(mut text:&str)->&str {
    loop {
        text=text.trim_start();
        if (text.starts_with("[Mast system message") || text.starts_with("[Message from Mast chat")) && let Some((_,tail))=text.split_once(']') {text=tail;continue}
        if let Some(rest)=text.strip_prefix("From agent-mode-tools:") {
            text=rest.split_once(':').map(|(_,tail)|tail).unwrap_or(rest);continue;
        }
        let stripped=text.trim_start_matches(['#','>','*','_','`','-','+']).trim_start();
        if stripped.len()!=text.len() {text=stripped;continue}
        if let Some((number,tail))=text.split_once('.') && !number.is_empty() && number.bytes().all(|b|b.is_ascii_digit()) && tail.starts_with(char::is_whitespace) {text=tail;continue}
        return text;
    }
}

pub fn display_title(title:Option<&str>,first_prompt:Option<&str>)->String {
    title.and_then(compact).or_else(||first_prompt.and_then(|p|compact(strip_prefixes(p)))).unwrap_or_else(||"Untitled chat".into())
}

pub fn first_prompt(entries:&[SessionMessageEntry])->Option<String> {
    entries.iter().filter(|entry|entry.role==MessageRole::User).find_map(|entry|{
        let text=entry.parts.iter().filter_map(|part|match part {MessagePart::Text {text,..}=>Some(text.as_str()),_=>None}).collect::<Vec<_>>().join(" ");
        compact(strip_prefixes(&text))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefers_title_and_cleans_prompt_prefixes() {
        assert_eq!(display_title(Some("  Project   review  "),Some("ignored")),"Project review");
        assert_eq!(display_title(None,Some("[Mast system message, not from the user: wake]\n## Review the plan")),"Review the plan");
        assert_eq!(display_title(None,Some("[Message from Mast chat Harbor (abc)]\n> **Inspect the build")),"Inspect the build");
        assert_eq!(display_title(None,Some("From agent-mode-tools: Harbor:  - Check the tests")),"Check the tests");
        assert_eq!(display_title(Some("  "),Some("1.  Review\n   the   changes")),"Review the changes");
        assert_eq!(display_title(None,None),"Untitled chat");
        assert_eq!(display_title(None,Some(&"é".repeat(100))).chars().count(),80);
    }
    #[test]
    fn finds_first_nonempty_user_prompt() {
        let entries:Vec<SessionMessageEntry>=serde_json::from_value(serde_json::json!([
            {"id":"a","role":"assistant","parts":[{"kind":"text","id":"p","text":"Ignore"}],"createdAt":1,"deviceId":"d"},
            {"id":"b","role":"user","parts":[{"kind":"text","id":"p","text":"[Mast system message: wake] # Review"}],"createdAt":2,"deviceId":"d"}
        ])).unwrap();
        assert_eq!(first_prompt(&entries).as_deref(),Some("Review"));
    }
}
