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
        local: bool,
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
                async {
                    if local {
                        self.zeron.call(methods::DISPLAY_SCOPE_LOCAL, json!({"chatId":origin.chat_id})).await
                    } else {
                        self.zeron.agent_tool(agent_tool_names::DISPLAY_SCOPE, json!({})).await
                    }
                },
                self.zeron.chats(),
                self.zeron.sessions()
            )
        })
        .await;
        let (outline, chats, sessions) = match facts {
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
        let mut sessions_by_chat: std::collections::HashMap<&str, Vec<&Session>> = std::collections::HashMap::new();
        for session in &sessions { sessions_by_chat.entry(&session.chat_id).or_default().push(session); }
        let summaries: Vec<Value> = chats.iter().map(|chat| {
            let session = sessions_by_chat.get(chat.id.as_str()).and_then(|sessions| {
                sessions.iter().find(|session| session.device_id == chat.device_id).copied()
                    .or_else(|| sessions.iter().copied().max_by_key(|session| session.updated_at))
            });
            let (status, _) = status_of(session);
            json!({"id":chat.id, "title":chat.title, "parentChatId":chat.parent_chat_id,
                "archived":chat.archived, "status":status, "harness":chat.config.as_ref().map(|config| config.harness),
                "model":match chat.model_display() { ChatModelDisplay::Actual { actual, .. } => Some(actual), ChatModelDisplay::Configured(model) => Some(model), ChatModelDisplay::Default => None },
                "lastMessageAt":chat.last_message_at, "createdAt":chat.created_at, "startedAt":session.and_then(|session| session.started_at)})
        }).collect();
        let mut snapshot = crate::display_cards::gather_workers(
            &outline["tree"],
            &summaries,
            &origin.chat_id,
            !outline["spaceScope"].as_bool().unwrap_or(false),
            locator.as_deref(),
            chrono::Utc::now(),
        );
        snapshot.partial |= locator.is_none() || outline["truncated"].as_bool().unwrap_or(false);
        let scope = if outline["projectless"].as_bool().unwrap_or(false) {
            "this chat's workers; no Space".to_owned()
        } else if outline["spaceScope"].as_bool().unwrap_or(false) {
            "this chat's workers; Needs-you covers this Space".to_owned()
        } else {
            let item = outline["scopeTitle"].as_str().zip(outline["rootWorkItemId"].as_str())
                .map(|(title, id)| format!("[{}](mast-item:{}/{id})", title.replace(['[', ']'], ""), origin.space_id))
                .unwrap_or_else(|| "unknown reference".into());
            format!("this chat's workers and the {item} item subtree")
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
        let space_id = &origin.space_id;
        let requests: Vec<String> = outline["openRequests"].as_array().into_iter().flatten()
            .filter_map(|request| {
                let text = request["text"].as_str()?;
                let origin = request["originChatId"].as_str().and_then(|id| {
                    let title = titles.get(id).filter(|title| !title.trim().is_empty())?;
                    let locator = locator.as_deref()?;
                    Some(format!("[{}](mast://open/chat/{id}?workspace={locator})", title.replace(['[', ']'], "")))
                }).unwrap_or_else(|| "unknown reference".to_owned());
                let item = request["workItemId"].as_str().zip(request["workItemTitle"].as_str().filter(|title| !title.trim().is_empty())).map(|(id, title)| {
                    format!("[{}](mast-item:{space_id}/{id})", title.replace(['[', ']'], ""))
                });
                let links = request["links"].as_array().into_iter().flatten().filter_map(|link| {
                    let label = link["label"].as_str().filter(|label| !label.trim().is_empty())?.replace(['[', ']'], "");
                    let target = &link["target"];
                    let url = match target["type"].as_str()? {
                        "artifact" => format!("mast-artifact:{}", target["id"].as_str()?),
                        "pr" | "url" => target["url"].as_str().filter(|url| url.starts_with("https://"))?.to_owned(),
                        _ => return None,
                    };
                    Some(format!(" · [{label}]({url})"))
                }).collect::<String>();
                Some(format!("{text} · {origin}{}{links}", item.map(|item| format!(" · {item}")).unwrap_or_default()))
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
        let root = if origin.space_id.is_empty() {
            let chats = self.zeron.chats().await?;
            chats.iter().find(|chat| chat.id == origin.chat_id).and_then(|chat| chat.cwd.as_deref()).map(std::path::PathBuf::from)
        } else {
            let spaces = self.zeron.spaces().await?;
            let space = spaces.iter().find(|space| space.id == origin.space_id)
                .ok_or_else(|| anyhow::anyhow!("Space is unavailable"))?;
            Some(std::path::PathBuf::from(&space.path))
        };
        let paths = root.as_deref().map(configured_paths).unwrap_or_default();
        let volume = std::env::var_os("MAST_DATA_DIR")
            .or_else(|| std::env::var_os("ZERON_DATA_DIR"))
            .or_else(|| std::env::var_os("HOME"))
            .map(std::path::PathBuf::from)
            .or_else(|| root.clone())
            .unwrap_or_else(|| std::path::PathBuf::from("/"));
        // Serialize scans and reuse a recent result for repeated status checks.
        let mut cache = self.display_sizes.lock().await;
        let cached = cache.as_ref().filter(|entry| entry.is_fresh(&paths, std::time::Instant::now()));
        let previous_sizes = cached.map(|entry| (entry.sizes.clone(), entry.measured_at));
        let scan_paths = paths.clone();
        let fallback_volume = root.clone();
        let needs_scan = previous_sizes.is_none();
        let (free, measured) = tokio::task::spawn_blocking(move || {
            (crate::display_system::free_bytes(&volume).ok().or_else(|| fallback_volume.as_deref().and_then(|path| crate::display_system::free_bytes(path).ok())), needs_scan.then(|| crate::display_system::path_sizes(&scan_paths, Duration::from_secs(2), 100_000)))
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
        let cached_previous = free.and_then(|free| {
            let mut previous = self.previous_disk.lock().ok()?;
            if previous.len() >= 128 && !previous.contains_key(&origin.chat_id) {
                if let Some(key) = previous.keys().next().cloned() { previous.remove(&key); }
            }
            previous.insert(origin.chat_id.clone(), (format!("{:.1} GiB", free as f64 / (1024.0 * 1024.0 * 1024.0)), chrono::Utc::now()))
        });
        // On a fresh MCP process, recover the last saved card from a bounded
        // transcript suffix. Subsequent calls use the in-process cache.
        let previous = if cached_previous.is_some() || free.is_none() {
            cached_previous
        } else {
            tokio::time::timeout(Duration::from_secs(3), self.zeron.call(methods::DISPLAY_PREVIOUS_SYSTEM, json!({"chatId":origin.chat_id})))
                .await.ok().and_then(Result::ok).and_then(|value| {
                    Some((value["label"].as_str()?.to_owned(), chrono::DateTime::from_timestamp_millis(value["capturedAtMillis"].as_i64()?)?))
                })
        };
        let mut result = crate::display_cards::system(
            free,
            previous,
            &sizes,
            chrono::Utc::now(),
            note,
        );
        if root.is_none() {
            result.push_str("\nWorkspace directories: unavailable");
        }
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
