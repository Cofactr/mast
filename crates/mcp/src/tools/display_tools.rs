use super::*;
use sha2::{Digest, Sha256};

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct DisplayArgs {
    note: Option<String>,
}

impl Tools {
    pub(super) async fn display(
        &self,
        name: &str,
        origin: &AgentOrigin,
        arguments: Value,
    ) -> anyhow::Result<String> {
        let args: DisplayArgs = serde_json::from_value(arguments)?;
        if args
            .note
            .as_ref()
            .is_some_and(|note| note.chars().count() > 140)
        {
            anyhow::bail!("note must be at most 140 characters");
        }
        if name == "display_system" {
            return self.display_system(origin, args.note.as_deref()).await;
        }
        let facts = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::try_join!(
                self.zeron
                    .agent_tool(agent_tool_names::DISPLAY_SCOPE, json!({})),
                self.zeron.chats(),
                self.zeron.spaces(),
                self.zeron.sessions()
            )
        })
        .await;
        let (outline, chats, spaces, sessions) = match facts {
            Ok(Ok(facts)) => facts,
            _ => {
                return Ok(crate::display_cards::unavailable(
                    name,
                    args.note.as_deref(),
                ));
            }
        };
        let locator =
            tokio::time::timeout(Duration::from_secs(3), self.display_workspace_locator())
                .await
                .ok()
                .and_then(Result::ok)
                .flatten();
        let summaries: Vec<Value> = chats
            .iter()
            .map(|chat| summarize_chat(chat, &spaces, &sessions))
            .collect();
        let mut snapshot = crate::display_cards::gather_workers(
            &outline["tree"],
            &summaries,
            &origin.chat_id,
            !outline["spaceScope"].as_bool().unwrap_or(false),
            locator.as_deref(),
            chrono::Utc::now(),
        );
        snapshot.partial |= locator.is_none() || outline["truncated"].as_bool().unwrap_or(false);
        let scope = if outline["spaceScope"].as_bool().unwrap_or(false) {
            "this chat's workers; Needs-you covers this Space".to_owned()
        } else {
            format!("this chat's workers and the {} item subtree", outline["scopeTitle"].as_str().unwrap_or("current"))
        };
        let with_scope = |card: String| match card.split_once('\n') {
            Some((first, rest)) => format!("{first}\nScope: {scope}\n{rest}"),
            None => format!("{card}\nScope: {scope}"),
        };
        if name == "display_workers" {
            return Ok(with_scope(crate::display_cards::workers(
                &snapshot,
                args.note.as_deref(),
            )));
        }
        let titles: std::collections::HashMap<&str, &str> = summaries.iter().filter_map(|chat| {
            Some((chat["id"].as_str()?, chat["title"].as_str()?))
        }).collect();
        let requests: Vec<String> = outline["openRequests"].as_array().into_iter().flatten()
            .filter_map(|request| {
                let text = request["text"].as_str()?;
                let origin = request["originChatId"].as_str().and_then(|id| {
                    let title = titles.get(id)?;
                    let locator = locator.as_deref()?;
                    Some(format!("[{}](mast://open/chat/{id}?workspace={locator})", title.replace(['[', ']'], "")))
                }).unwrap_or_else(|| "unknown reference".to_owned());
                Some(format!("{text} · {origin}"))
            }).collect();
        Ok(with_scope(crate::display_cards::status(
            &snapshot,
            &requests,
            args.note.as_deref(),
        )))
    }

    async fn display_workspace_locator(&self) -> anyhow::Result<Option<String>> {
        let value = self.zeron.engine_info().await?;
        let info: mast_proto::EngineInfo = serde_json::from_value(value)?;
        let identity = match info.workspace_scope {
            mast_proto::WorkspaceScope::Local => Some(format!("device:{}", info.device_id)),
            _ => {
                let value = self.zeron.snapshot(methods::AUTH_STATUS, json!({})).await?;
                match mast_proto::view::parse_auth_state(&value) {
                    Some(mast_proto::AuthState::SignedIn { user, org_id }) => Some(format!(
                        "user:{}:org:{}",
                        user.id,
                        org_id.as_deref().unwrap_or("personal")
                    )),
                    _ => None,
                }
            }
        };
        Ok(identity.map(|identity| {
            let hash = Sha256::digest(format!("{:?}\0{}", info.workspace_scope, identity));
            format!("{:x}", hash)[..16].to_owned()
        }))
    }

    async fn display_system(
        &self,
        origin: &AgentOrigin,
        note: Option<&str>,
    ) -> anyhow::Result<String> {
        let spaces = self.zeron.spaces().await?;
        let space = spaces
            .iter()
            .find(|space| space.id == origin.space_id)
            .ok_or_else(|| anyhow::anyhow!("Space is unavailable"))?;
        let root = std::path::PathBuf::from(&space.path);
        let paths = configured_paths(&root);
        let volume = std::env::var_os("MAST_DATA_DIR")
            .or_else(|| std::env::var_os("ZERON_DATA_DIR"))
            .or_else(|| std::env::var_os("HOME"))
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| root.clone());
        // Serialize scans and reuse a recent result for repeated status checks.
        let mut cache = self.display_sizes.lock().await;
        let cached = cache.as_ref().filter(|entry| entry.is_fresh(&paths, std::time::Instant::now()));
        let previous_sizes = cached.map(|entry| (entry.sizes.clone(), entry.measured_at));
        let scan_paths = paths.clone();
        let needs_scan = previous_sizes.is_none();
        let (free, measured) = tokio::task::spawn_blocking(move || {
            (crate::display_system::free_bytes(&volume).ok(), needs_scan.then(|| crate::display_system::path_sizes(&scan_paths, Duration::from_secs(2), 100_000)))
        }).await?;
        let (mut sizes, measured_at, cached) = if let Some(sizes) = measured {
            let measured_at = chrono::Utc::now();
            *cache = Some(crate::display_system::SizeCache { paths, measured_at, completed_at: std::time::Instant::now(), sizes: sizes.clone() });
            (sizes, measured_at, false)
        } else {
            let (sizes, measured_at) = previous_sizes.expect("cached size measurement");
            (sizes, measured_at, true)
        };
        drop(cache);
        sizes.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        // TODO: persist the previous snapshot across MCP server processes for
        // comparisons spanning turns. This cache covers calls in this process.
        let previous = free.and_then(|free| {
            self.previous_disk
                .lock()
                .ok()?
                .insert(origin.chat_id.clone(), free)
        });
        let mut result = crate::display_cards::system(
            free,
            previous,
            &sizes,
            chrono::Utc::now(),
            note,
        );
        if cached {
            result.push_str(&format!("\nDirectory sizes measured {}", crate::display_cards::local_time(measured_at)));
        }
        Ok(result)
    }
}

/// Configure up to four paths with MAST_DISPLAY_PATHS, separated as PATH is.
/// Resolve every path within the Space so a display cannot scan outside it.
fn configured_paths(root: &std::path::Path) -> Vec<std::path::PathBuf> {
    let candidates: Vec<_> = std::env::var_os("MAST_DISPLAY_PATHS")
        .map(|value| std::env::split_paths(&value).take(4).collect())
        .unwrap_or_else(|| vec!["target".into(), "zeron/target".into(), ".worktrees".into()]);
    let Ok(root) = root.canonicalize() else {
        return Vec::new();
    };
    candidates
        .into_iter()
        .filter_map(|path| {
            let path = if path.is_absolute() {
                path
            } else {
                root.join(path)
            };
            let resolved = path.canonicalize().ok().or_else(|| {
                let parent = path.parent()?.canonicalize().ok()?;
                Some(parent.join(path.file_name()?))
            })?;
            resolved.starts_with(&root).then_some(resolved)
        })
        .collect()
}
