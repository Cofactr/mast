use super::*;

fn display_text_container(theme: &Theme) -> gpui::Div {
    div()
        .w_full()
        .min_w_0()
        .font_family(theme.font_sans.clone())
        .whitespace_normal()
}

fn display_delta_color(
    better: mast_proto::display_card::BetterDirection,
    before: f64,
    after: f64,
    theme: &Theme,
) -> gpui::Hsla {
    use mast_proto::display_card::BetterDirection;
    match (better, after.partial_cmp(&before)) {
        (BetterDirection::Lower, Some(std::cmp::Ordering::Less))
        | (BetterDirection::Higher, Some(std::cmp::Ordering::Greater)) => theme.success,
        (BetterDirection::Lower, Some(std::cmp::Ordering::Greater))
        | (BetterDirection::Higher, Some(std::cmp::Ordering::Less)) => theme.danger,
        _ => theme.text_muted,
    }
}

fn render_typed_display_row(
    row: &mast_proto::display_card::DisplayRow,
    key: SharedString,
    theme: &Theme,
    link_ui: Option<render::LinkUi>,
    expanded: bool,
) -> gpui::Div {
    use mast_proto::display_card::{DisplayRow, DisplayState};
    let line = || {
        div()
            .w_full()
            .min_w_0()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(8.0))
            .font_family(theme.font_sans.clone())
    };
    let muted = |text: String| {
        div()
            .text_color(theme.text_muted)
            .child(SharedString::from(text))
    };
    let content = match row {
        DisplayRow::Status {
            state,
            label,
            detail,
            link,
        } => {
            let color = match state {
                DisplayState::Working => theme.accent,
                DisplayState::Waiting => theme.warning,
                DisplayState::Failed => theme.danger,
                DisplayState::Done => theme.success,
                DisplayState::Idle => theme.text_muted,
                DisplayState::Neutral => theme.text_muted,
            };
            let mut result = line()
                .child(div().size(px(8.0)).rounded_full().bg(color))
                .child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .child(SharedString::from(label.clone())),
                );
            if let Some(detail) = detail {
                result = result.child(muted(detail.clone()));
            }
            if let Some(link) = link {
                let target = render::LinkTarget::new(&link.title, &link.target);
                result = result.child(
                    div()
                        .id(key)
                        .cursor_pointer()
                        .text_color(theme.accent)
                        .child(SharedString::from(link.title.clone()))
                        .on_click(move |_, window, cx| {
                            render::activate_link(
                                target.clone(),
                                render::LinkAction::Primary,
                                link_ui.as_ref(),
                                window,
                                cx,
                            )
                        }),
                );
            }
            result.into_any_element()
        }
        DisplayRow::KeyValue { key, value } => line()
            .child(muted(key.trim_end_matches(" (agent)").to_owned()))
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .when(
                        matches!(
                            key.trim_end_matches(" (agent)"),
                            "Commit" | "Backup" | "Path"
                        ),
                        |value| value.font_family(theme.font_mono.clone()),
                    )
                    .child(SharedString::from(value.clone())),
            )
            .into_any_element(),
        DisplayRow::Progress {
            label,
            done,
            total,
            elapsed,
            eta,
        } => {
            let mut result = line().child(SharedString::from(label.clone())).child(
                crate::components::outline_metadata_chip(format!("{done} / {total}"), theme),
            );
            if let Some(elapsed) = elapsed {
                result = result.child(muted(elapsed.clone()));
            }
            if let Some(eta) = eta {
                result = result.child(muted(format!("ETA {eta}")));
            }
            result.into_any_element()
        }
        DisplayRow::Table { columns, rows } => {
            let mut table = div().w_full().flex().flex_col().gap(px(4.0));
            let mut header = line();
            for column in columns {
                header = header.child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .text_color(theme.text_muted)
                        .child(SharedString::from(column.clone())),
                );
            }
            table = table.child(header);
            for cells in rows.iter().take(if expanded { rows.len() } else { 6 }) {
                let mut line = line();
                for cell in cells {
                    line = line.child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .child(SharedString::from(cell.clone())),
                    );
                }
                table = table.child(line);
            }
            table.into_any_element()
        }
        DisplayRow::Checklist { items } => {
            let mut list = div().flex().flex_col().gap(px(4.0));
            for item in items.iter().take(if expanded { items.len() } else { 5 }) {
                let mut entry = line().child(if item.done { "✓" } else { "○" }).child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .child(SharedString::from(item.label.clone())),
                );
                if expanded {
                    if let Some(detail) = &item.detail {
                        entry = entry.child(muted(detail.clone()));
                    }
                }
                list = list.child(entry);
            }
            list.into_any_element()
        }
        DisplayRow::Compare {
            label,
            before,
            after,
            unit,
            better,
        } => line()
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .child(SharedString::from(label.clone())),
            )
            .child(muted(format!("{before} → {after} {unit}")))
            .child(
                crate::components::outline_metadata_chip(
                    format!("{:+} {unit}", after - before),
                    theme,
                )
                .text_color(display_delta_color(*better, *before, *after, theme)),
            )
            .into_any_element(),
        DisplayRow::Options {
            question,
            options,
            recommended,
            ..
        } => {
            let mut list = div()
                .flex()
                .flex_col()
                .gap(px(4.0))
                .child(SharedString::from(question.clone()));
            for option in options {
                let label = if recommended.as_deref() == Some(&option.id) {
                    format!("{} · Recommended", option.label)
                } else {
                    option.label.clone()
                };
                list = list.child(muted(label));
            }
            list.into_any_element()
        }
    };
    display_text_container(theme).child(content)
}

fn display_agent_footnote(
    card: &mast_proto::display_card::DisplayCard,
    state: &str,
) -> Option<String> {
    if state == "agent-filled" {
        return Some("Agent-filled".into());
    }
    let fields: Vec<_> = card
        .rows
        .iter()
        .filter_map(|row| match row {
            mast_proto::display_card::DisplayRow::KeyValue { key, .. } => {
                key.strip_suffix(" (agent)").map(str::to_lowercase)
            }
            _ => None,
        })
        .collect();
    (!fields.is_empty()).then(|| format!("Partly agent-filled: {}", fields.join(", ")))
}

fn display_snapshot_age(captured: i64, now: i64) -> String {
    let seconds = now.saturating_sub(captured).max(0) / 1000;
    if seconds < 60 {
        "just now".into()
    } else if seconds < 3600 {
        format!("{} min ago", seconds / 60)
    } else if seconds < 86400 {
        format!("{} hr ago", seconds / 3600)
    } else {
        format!("{} days ago", seconds / 86400)
    }
}

#[cfg(test)]
mod display_age_tests {
    use super::display_snapshot_age;
    #[gpui::test]
    fn display_rows_use_interface_font_and_wrap(cx: &mut gpui::TestAppContext) {
        use super::*;
        use gpui::Styled;
        let theme = Theme::dark();
        let rows = serde_json::json!([
            {"type":"status","state":"working","label":"Build"},
            {"type":"keyValue","key":"Outcome (agent)","value":"Done"},
            {"type":"progress","label":"Tests","done":1,"total":2},
            {"type":"table","columns":["Name"],"rows":[["Value"]]},
            {"type":"checklist","items":[{"label":"Merged","done":true}]},
            {"type":"compare","label":"Disk","before":1.0,"after":2.0,"unit":"GB"},
            {"type":"options","question":"Choose","options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}
        ]);
        for row in rows.as_array().unwrap() {
            let row: mast_proto::display_card::DisplayRow =
                serde_json::from_value(row.clone()).unwrap();
            let mut element = render_typed_display_row(&row, "row".into(), &theme, None, false);
            let style = element.style();
            assert_eq!(style.text.font_family.as_ref(), Some(&theme.font_sans));
            assert_eq!(style.text.white_space, Some(gpui::WhiteSpace::Normal));
        }
        cx.update(|_| {});
    }

    #[gpui::test]
    fn display_delta_colors_follow_direction_in_both_themes(cx: &mut gpui::TestAppContext) {
        use super::*;
        use mast_proto::display_card::BetterDirection::*;
        for theme in [Theme::light(), Theme::dark()] {
            assert_eq!(display_delta_color(Higher, 1.0, 2.0, &theme), theme.success);
            assert_eq!(display_delta_color(Lower, 2.0, 1.0, &theme), theme.success);
            assert_eq!(display_delta_color(Higher, 2.0, 1.0, &theme), theme.danger);
            assert_eq!(display_delta_color(Lower, 1.0, 2.0, &theme), theme.danger);
            assert_eq!(
                display_delta_color(Neutral, 1.0, 2.0, &theme),
                theme.text_muted
            );
            assert_eq!(
                display_delta_color(Lower, 1.0, 1.0, &theme),
                theme.text_muted
            );
        }
        cx.update(|_| {});
    }

    #[gpui::test]
    fn display_rows_expand_for_wrapped_values(cx: &mut gpui::TestAppContext) {
        use super::*;
        struct Fixture;
        impl Render for Fixture {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                let theme = Theme::dark();
                let short = mast_proto::display_card::DisplayRow::KeyValue {
                    key: "Outcome".into(),
                    value: "Done".into(),
                };
                let long = mast_proto::display_card::DisplayRow::KeyValue { key: "Outcome".into(), value: "A long release description with enough words to occupy several lines in the display card".into() };
                div()
                    .w(px(180.0))
                    .flex()
                    .flex_col()
                    .child(
                        render_typed_display_row(&short, "short".into(), &theme, None, false)
                            .debug_selector(|| "display-short".into()),
                    )
                    .child(
                        render_typed_display_row(&long, "long".into(), &theme, None, false)
                            .debug_selector(|| "display-long".into()),
                    )
            }
        }
        let (_, vcx) = cx.add_window_view(|_, _| Fixture);
        vcx.run_until_parked();
        let short = vcx.debug_bounds("display-short").unwrap();
        let long = vcx.debug_bounds("display-long").unwrap();
        assert!(
            long.size.height > short.size.height,
            "long values should wrap"
        );
    }

    #[gpui::test]
    fn display_agent_fields_share_one_footnote(cx: &mut gpui::TestAppContext) {
        let card: mast_proto::display_card::DisplayCard =
            serde_json::from_value(serde_json::json!({
            "version":2,"kind":"display_release","stateLine":"Release", "rows":[
                {"type":"keyValue","key":"Outcome (agent)","value":"Released"},
                {"type":"keyValue","key":"Backup (agent)","value":"Backup"},
                {"type":"keyValue","key":"Commit","value":"12345678"}
            ]}))
            .unwrap();
        assert_eq!(
            super::display_agent_footnote(&card, "partial").as_deref(),
            Some("Partly agent-filled: outcome, backup")
        );
        assert_eq!(
            super::display_agent_footnote(&card, "agent-filled").as_deref(),
            Some("Agent-filled")
        );
        cx.update(|_| {});
    }

    #[gpui::test]
    fn display_footnote_has_no_card_chrome(cx: &mut gpui::TestAppContext) {
        use gpui::Styled;
        let theme = super::Theme::dark();
        let mut footnote = crate::components::outline_muted_line("1 min ago", &theme);
        let style = footnote.style();
        assert!(style.background.is_none());
        assert!(style.border_widths.top.is_none());
        assert_eq!(style.text.color, Some(theme.text_muted));
        cx.update(|_| {});
    }

    #[test]
    fn age_uses_elapsed_time_and_handles_clock_changes() {
        assert_eq!(display_snapshot_age(1_000, 2_000), "just now");
        assert_eq!(display_snapshot_age(1_000, 121_000), "2 min ago");
        assert_eq!(display_snapshot_age(2_000, 1_000), "just now");
    }
}

struct RowFrame {
    theme: Theme,
    identity: gpui::Hsla,
    workspace_root: Option<SharedString>,
    top_gap: f32,
    bottom_pad: f32,
}

impl Transcript {
    pub(super) fn render_row(
        &mut self,
        ix: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        #[cfg(test)]
        RENDERED_ROW_COUNT.with(|count| count.set(count.get() + 1));
        let Some(row) = self.rows.get(ix).cloned() else {
            return gpui::Empty.into_any_element();
        };
        self.rendered_rows.insert(row.id.clone());
        let theme = Theme::of(cx).clone();
        let identity = {
            let state = self.state.read(cx);
            let chat = self
                .chat_id
                .as_deref()
                .and_then(|id| state.chats.iter().find(|chat| chat.id == id))
                .or_else(|| {
                    self.chat_id
                        .is_none()
                        .then(|| state.selected_chat_row())
                        .flatten()
                });
            let config = chat.and_then(|chat| chat.config.as_ref());
            theme.agent_identity_color(
                config.map(|config| config.harness),
                config
                    .and_then(|config| config.model.as_deref())
                    .or_else(|| chat.and_then(|chat| chat.actual_model.as_deref())),
            )
        };
        let workspace_root = {
            let state = self.state.read(cx);
            self.chat_id
                .as_deref()
                .and_then(|chat_id| state.chats.iter().find(|chat| chat.id == chat_id))
                .or_else(|| state.selected_chat_row())
                .and_then(|chat| chat.cwd.as_deref())
                .map(SharedString::from)
        };
        // The viewport spans the full window (under the titlebar): the first
        // row's gap adds the titlebar's height so a top-scrolled transcript
        // rests below the chrome it fades under. The right pane already pads
        // for the titlebar — an override instance's first row keeps only the
        // ordinary turn gap, or the content sits double-chrome low.
        // (`top_inset` defaults to the titlebar inset; the overview's chat
        // panel sets a small one — its header doesn't overlay the list.)
        let top_gap = if ix == 0 {
            Self::first_row_top_gap(self.doc_override.is_some(), self.top_inset)
        } else {
            top_gap_for(ix.checked_sub(1).and_then(|i| self.rows.get(i)), &row)
        };
        // The last row must clear the composer/status stack the transcript
        // scrolls under PLUS the fade band above it, or the timestamp strip
        // (the row's lowest content) renders half-faded (or hidden) when the
        // transcript is pinned to the bottom.
        let is_last = ix + 1 == self.rows.len();
        let bottom_pad = if is_last {
            self.bottom_clearance + Theme::TRANSCRIPT_FADE_BAND + 8.0
        } else {
            0.0
        };
        // Live-run loader rides under the LAST row's content (above its
        // clearance pad), so it sits right beneath the working reply.
        let trailer = (ix + 1 == self.rows.len())
            .then(|| self.render_working_trailer(cx))
            .flatten();

        let frame = RowFrame {
            theme,
            identity,
            workspace_root,
            top_gap,
            bottom_pad,
        };
        let Some(inner) = self.render_row_content(&row, ix, &frame, window, cx) else {
            return gpui::Empty.into_any_element();
        };
        let theme = &frame.theme;
        let identity = frame.identity;
        let top_gap = frame.top_gap;
        let bottom_pad = frame.bottom_pad;

        let is_first_entry_row = ix == 0
            || self
                .rows
                .get(ix - 1)
                .is_some_and(|previous| previous.entry_id != row.entry_id);
        let is_markdown = |candidate: &Row| {
            matches!(
                candidate.kind,
                RowKind::Markdown { .. } | RowKind::LiveMarkdown { .. }
            )
        };
        let adjacent =
            |candidate: &Row| is_markdown(candidate) && candidate.entry_id == row.entry_id;
        let continues = is_markdown(&row)
            && ix
                .checked_sub(1)
                .and_then(|i| self.rows.get(i))
                .is_some_and(adjacent);
        let continued_by_next = is_markdown(&row) && self.rows.get(ix + 1).is_some_and(adjacent);
        let inner = if matches!(
            row.kind,
            RowKind::Markdown { .. } | RowKind::LiveMarkdown { .. }
        ) {
            let model = self
                .state
                .read(cx)
                .selected_chat_row()
                .and_then(|chat| chat.config.as_ref())
                .and_then(|config| config.model.clone());
            let first_block = matches!(&row.kind, RowKind::Markdown { block_ix, .. } | RowKind::LiveMarkdown { block_ix, .. } if *block_ix == 0);
            crate::components::agent_message_bubble(
                &theme,
                identity,
                is_first_entry_row,
                first_block,
                continues,
                continued_by_next,
                top_gap,
                model,
                inner,
            )
        } else {
            inner
        };

        let strip = self.render_row_metadata(&row, theme, cx);
        let entry_id = row.entry_id.clone();
        let row_id = row.id.clone();
        let a11y_active = window.is_a11y_active();
        let row_kind = &row.kind;
        div()
            .id(row.id.clone())
            .map(|el| with_accessible_text(el, row_kind, a11y_active))
            .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                if *hovered {
                    let next = Some((row_id.clone(), entry_id.clone()));
                    if this.hovered_entry != next {
                        let entry_changed = this
                            .hovered_entry
                            .as_ref()
                            .is_none_or(|(_, entry)| entry != &entry_id);
                        this.hovered_entry = next;
                        if entry_changed {
                            cx.notify();
                        }
                    }
                } else if this
                    .hovered_entry
                    .as_ref()
                    .is_some_and(|(row, _)| row == &row_id)
                {
                    // Only the row that OWNS the current reveal may clear it —
                    // a stale leave from an earlier row must not blank the
                    // strip the newly entered row just lit.
                    this.hovered_entry = None;
                    cx.notify();
                }
            }))
            .w_full()
            .flex()
            .justify_center()
            .pt(px(crate::components::agent_message_row_gap(
                &theme, continues, top_gap,
            )))
            .pb(px(bottom_pad))
            // Keep side gutters as the configurable column shrinks to fit.
            .px(px(48.0))
            .child(
                crate::components::conversation_column(&theme, self.content_width)
                    .child(inner)
                    .children(strip)
                    .children(trailer),
            )
            .into_any_element()
    }

    fn render_row_content(
        &mut self,
        row: &Row,
        ix: usize,
        frame: &RowFrame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let theme = &frame.theme;
        let identity = frame.identity;
        let workspace_root = &frame.workspace_root;
        Some(match &row.kind {
            RowKind::ActivityLog {
                steps, overridden, ..
            } => {
                let open = self
                    .folds
                    .get(&row.id)
                    .and_then(|fold| fold.open)
                    .unwrap_or(false);
                let row_id = row.id.clone();
                let toggle =
                    crate::components::conversation_message_expander(theme, &row.id, open, 20.0)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.toggle_fold(row_id.clone(), 0.0, false);
                            this.last_source = None;
                            this.sync(cx);
                        }));
                let mut body = div()
                    .w_full()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(6.0))
                    .font_family(theme.font_sans.clone())
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(format!("Activity · {steps} steps"))
                            .child(toggle),
                    );
                if let Some(chat_id) = self.chat_id.clone() {
                    let reset_id = chat_id.clone();
                    body = body.child(
                        div()
                            .id(SharedString::from(format!("{}-show-all", row.id)))
                            .cursor_pointer()
                            .text_color(theme.accent)
                            .child("Show everything in this chat")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                crate::settings::update(
                                    crate::settings::SavePolicy::Debounced,
                                    cx,
                                    |settings| {
                                        settings
                                            .chat_activity_overrides
                                            .insert(chat_id.clone(), true);
                                    },
                                );
                                this.last_source = None;
                                this.sync(cx);
                            })),
                    );
                    if *overridden {
                        body = body.child(
                            div()
                                .id(SharedString::from(format!("{}-default", row.id)))
                                .cursor_pointer()
                                .text_color(theme.text_muted)
                                .child("Use default")
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    crate::settings::update(
                                        crate::settings::SavePolicy::Debounced,
                                        cx,
                                        |settings| {
                                            settings.chat_activity_overrides.remove(&reset_id);
                                        },
                                    );
                                    this.last_source = None;
                                    this.sync(cx);
                                })),
                        );
                    }
                }
                crate::components::conversation_tool_panel(theme, identity, body.into_any_element())
            }
            RowKind::ActivityPreference { overridden } => {
                let chat_id = self.chat_id.clone()?;
                let reset_id = chat_id.clone();
                let mut body = div().flex().items_center().gap(px(8.0)).child(
                    div()
                        .id("fold-activity")
                        .cursor_pointer()
                        .text_color(theme.accent)
                        .child("Fold activity in this chat")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            crate::settings::update(
                                crate::settings::SavePolicy::Debounced,
                                cx,
                                |settings| {
                                    settings
                                        .chat_activity_overrides
                                        .insert(chat_id.clone(), false);
                                },
                            );
                            this.last_source = None;
                            this.sync(cx);
                        })),
                );
                if *overridden {
                    body = body.child(
                        div()
                            .id("default-activity")
                            .cursor_pointer()
                            .text_color(theme.text_muted)
                            .child("Use default")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                crate::settings::update(
                                    crate::settings::SavePolicy::Debounced,
                                    cx,
                                    |settings| {
                                        settings.chat_activity_overrides.remove(&reset_id);
                                    },
                                );
                                this.last_source = None;
                                this.sync(cx);
                            })),
                    );
                }
                body.into_any_element()
            }
            RowKind::DisplayCard { card, tree, typed } => {
                let open = self
                    .folds
                    .get(&row.id)
                    .and_then(|fold| fold.open)
                    .unwrap_or(true);
                let row_id = row.id.clone();
                let label = card["state"].as_str().unwrap_or("status").to_owned();
                let state_line = card["stateLine"].as_str().unwrap_or("Status unavailable");
                let state_line = if label == "partial" {
                    state_line
                        .replace(" (partial)", "")
                        .replace("; partial)", ")")
                } else {
                    state_line.to_owned()
                };
                let toggle =
                    crate::components::conversation_message_expander(theme, &row.id, open, 20.0)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.toggle_fold(row_id.clone(), 0.0, true);
                            cx.notify();
                        }));
                let mut body = div()
                    .w_full()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(6.0))
                    .font_family(theme.font_sans.clone())
                    .whitespace_normal()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .min_w_0()
                                    .flex()
                                    .flex_wrap()
                                    .items_center()
                                    .gap(px(6.0))
                                    .when(label != "partial" && label != "agent-filled", |header| {
                                        header.child(crate::components::outline_metadata_chip(
                                            label.clone(),
                                            theme,
                                        ))
                                    })
                                    .child(state_line),
                            )
                            .child(toggle),
                    )
                    .when(card["local"].as_bool().unwrap_or(false), |body| {
                        body.child(crate::components::outline_muted_line(
                            "Local · not sent to the agent",
                            theme,
                        ))
                    });
                if open {
                    let options = RenderOptions {
                        tasks: None,
                        media: None,
                        row_key: row.id.clone(),
                        veil: None,
                        cache: (!render_cache_disabled()).then(|| self.render_cache.clone()),
                        now: Instant::now(),
                        copy: Some(self.copy_ui_for(&row.id, cx)),
                        link: self.link_ui(),
                        workspace_root: workspace_root.clone(),
                        code: None,
                        find: None,
                        question: None,
                    };
                    if let Some(typed) = typed {
                        let idle_key: SharedString = format!("{}-idle", row.id).into();
                        let idle_open = self
                            .folds
                            .get(&idle_key)
                            .and_then(|fold| fold.open)
                            .unwrap_or(false);
                        let mut idle_count = 0usize;
                        for (index, item) in typed.rows.iter().enumerate() {
                            if matches!(
                                item,
                                mast_proto::display_card::DisplayRow::Status {
                                    state: mast_proto::display_card::DisplayState::Idle,
                                    ..
                                }
                            ) {
                                idle_count += 1;
                                continue;
                            }
                            let item_key: SharedString = format!("{}-typed-{index}", row.id).into();
                            let expanded = self
                                .folds
                                .get(&item_key)
                                .and_then(|fold| fold.open)
                                .unwrap_or(false);
                            body = body.child(render_typed_display_row(
                                item,
                                item_key.clone(),
                                theme,
                                self.link_ui(),
                                expanded,
                            ));
                            if let mast_proto::display_card::DisplayRow::Checklist { items } = item
                            {
                                if items.len() > 5 || items.iter().any(|item| item.detail.is_some())
                                {
                                    let label = if expanded {
                                        "Show fewer".to_owned()
                                    } else if items.len() > 5 {
                                        format!("{} more ▸", items.len() - 5)
                                    } else {
                                        "Show details ▸".to_owned()
                                    };
                                    let toggle_key = item_key.clone();
                                    body = body.child(
                                        div()
                                            .id(item_key.clone())
                                            .debug_selector({
                                                let selector = item_key.to_string();
                                                move || selector.clone()
                                            })
                                            .cursor_pointer()
                                            .text_color(theme.accent)
                                            .child(label)
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.toggle_fold(toggle_key.clone(), 0.0, false);
                                                cx.notify();
                                            })),
                                    );
                                }
                            }
                            if let mast_proto::display_card::DisplayRow::Table { rows, .. } = item {
                                if rows.len() > 6 {
                                    let label = if expanded {
                                        "Show fewer".to_owned()
                                    } else {
                                        format!("{} more ▸", rows.len() - 6)
                                    };
                                    body = body.child(
                                        div()
                                            .id(item_key.clone())
                                            .debug_selector({
                                                let selector = item_key.to_string();
                                                move || selector.clone()
                                            })
                                            .cursor_pointer()
                                            .text_color(theme.accent)
                                            .child(label)
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.toggle_fold(item_key.clone(), 0.0, false);
                                                cx.notify();
                                            })),
                                    );
                                }
                            }
                        }
                        if idle_count > 0 {
                            let label = if idle_open {
                                format!("{idle_count} idle ▾")
                            } else {
                                format!("{idle_count} idle ▸")
                            };
                            body = body.child(
                                div()
                                    .id(idle_key.clone())
                                    .debug_selector({
                                        let selector = idle_key.to_string();
                                        move || selector.clone()
                                    })
                                    .cursor_pointer()
                                    .text_color(theme.text_muted)
                                    .child(label)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.toggle_fold(idle_key.clone(), 0.0, false);
                                        cx.notify();
                                    })),
                            );
                            if idle_open {
                                for (index, item) in typed.rows.iter().enumerate() {
                                    if matches!(
                                        item,
                                        mast_proto::display_card::DisplayRow::Status {
                                            state: mast_proto::display_card::DisplayState::Idle,
                                            ..
                                        }
                                    ) {
                                        body = body.child(render_typed_display_row(
                                            item,
                                            format!("{}-typed-{index}", row.id).into(),
                                            theme,
                                            self.link_ui(),
                                            true,
                                        ));
                                    }
                                }
                            }
                        }
                    } else {
                        for (index, block) in tree.blocks.iter().enumerate() {
                            body = body.child(render::render_block(
                                &block.block,
                                index,
                                index,
                                &options,
                                theme,
                                window,
                                None,
                            ));
                        }
                    }
                    if let Some(footnote) = typed
                        .as_ref()
                        .and_then(|card| display_agent_footnote(card, &label))
                    {
                        body = body.child(crate::components::outline_muted_line(footnote, theme));
                    }
                    if typed.is_some() {
                        if let Some(time) = card["asOf"].as_str().filter(|time| !time.is_empty()) {
                            body = body.child(crate::components::outline_muted_line(
                                time.to_owned(),
                                theme,
                            ));
                        }
                        if label == "partial" || card["unavailableCount"].as_u64().unwrap_or(0) > 0
                        {
                            body = body.child(crate::components::outline_muted_line(
                                "Some information is unavailable.",
                                theme,
                            ));
                        }
                    }
                    if let Some(captured) = card["capturedAtMillis"]
                        .as_i64()
                        .filter(|_| card["asOf"].as_str().is_none_or(str::is_empty))
                    {
                        body = body.child(crate::components::outline_muted_line(
                            display_snapshot_age(captured, chrono::Utc::now().timestamp_millis()),
                            theme,
                        ));
                    }
                }
                crate::components::section_card(theme)
                    .font_family(theme.font_sans.clone())
                    .p(px(12.0))
                    .child(body)
                    .into_any_element()
            }
            RowKind::User {
                source,
                text,
                mentions,
                attachments,
                badges,
                pending,
            } => {
                let attachments = attachments.clone();
                let badges = badges.clone();
                let text = text.clone();
                let mentions = mentions.clone();
                let pending = *pending;
                let compact = !matches!(source, crate::message_source::MessageSource::Human);
                // Attachment thumbnails ride ABOVE the bubble, right-aligned
                // (chat-view.tsx RowView: UserAttachmentStrip then the text
                // HStack); image-only sends show no bubble at all.
                let mut column = div().w_full().flex().flex_col();
                if !attachments.is_empty() {
                    column = column.child(self.render_user_attachments(
                        &row.id,
                        &attachments,
                        window,
                        cx,
                    ));
                }
                if !badges.is_empty() {
                    column = column.child(
                        div()
                            .w_full()
                            .flex()
                            .flex_row()
                            .flex_wrap()
                            .justify_end()
                            .items_center()
                            .gap(px(6.0))
                            .pb(px(6.0))
                            .children(badges.iter().enumerate().map(|(bix, badge)| {
                                crate::badges::render(
                                    SharedString::from(format!("{}#badge{bix}", row.id)),
                                    badge,
                                    &theme,
                                )
                            })),
                    );
                }
                if compact {
                    let (label, chat_id) = match source {
                        crate::message_source::MessageSource::OtherChat { chat_id, title } => {
                            (format!("From {title}"), Some(chat_id.clone()))
                        }
                        crate::message_source::MessageSource::Admin { chat_id, title } => {
                            (format!("Admin chat · {title}"), Some(chat_id.clone()))
                        }
                        crate::message_source::MessageSource::HandOff { chat_id } => {
                            let title = self
                                .state
                                .read(cx)
                                .chats
                                .iter()
                                .find(|chat| chat.id == *chat_id)
                                .and_then(|chat| chat.title.clone())
                                .unwrap_or_else(|| "new chat".into());
                            (format!("Handed off to {title}"), Some(chat_id.clone()))
                        }
                        crate::message_source::MessageSource::System { label } => {
                            (format!("{label} · Mast"), None)
                        }
                        crate::message_source::MessageSource::Human => unreachable!(),
                    };
                    let resolved = chat_id.and_then(|prefix| {
                        let matches: Vec<_> = self
                            .state
                            .read(cx)
                            .chats
                            .iter()
                            .filter(|chat| chat.id.starts_with(&prefix))
                            .map(|chat| chat.id.clone())
                            .collect();
                        (matches.len() == 1).then(|| matches[0].clone())
                    });
                    let label = if let Some(at) = row
                        .timestamp
                        .and_then(chrono::DateTime::from_timestamp_millis)
                    {
                        format!(
                            "{label} · {}",
                            crate::state::format_time_ago(at, chrono::Utc::now())
                        )
                    } else {
                        label
                    };
                    let mut header = div()
                        .id(SharedString::from(format!("{}-source", row.id)))
                        .debug_selector({
                            let selector = format!("{}-source", row.id);
                            move || selector.clone()
                        })
                        .flex()
                        .items_center()
                        .gap(px(5.0))
                        .text_size(crate::typography::ui_rems(12.0))
                        .text_color(theme.text_muted)
                        .child(crate::icons::icon(crate::icons::CHAT_ROUND_LINE).size(px(12.0)))
                        .child(SharedString::from(label));
                    if let Some(chat_id) = resolved {
                        header =
                            header
                                .cursor_pointer()
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    cx.emit(TranscriptEvent::OpenChat(chat_id.clone()))
                                }));
                    }
                    column = column.child(
                        div()
                            .w_full()
                            .border_l_1()
                            .border_color(theme.accent)
                            .pl(px(10.0))
                            .text_size(crate::typography::ui_rems(13.0))
                            .line_height(crate::typography::ui_rems(USER_LINE_HEIGHT))
                            .text_color(theme.text_muted)
                            .child(header)
                            .child(self.render_user_body(
                                &row.id, ix, text, mentions, true, &theme, window, cx,
                            )),
                    );
                } else if !text.is_empty() {
                    // `min_w_0` is load-bearing: gpui text answers min/max-content
                    // probes with its UNWRAPPED width, so without it the bubble's
                    // automatic min-size is the full single-line width — the flex
                    // item can't shrink, `justify_end` pushes the overflow off the
                    // left edge, and long prompts render as one clipped line
                    // instead of wrapping inside the 80% column cap.
                    let bubble_theme = crate::components::user_message_theme(&theme, identity);
                    let content = self.render_user_body(
                        &row.id,
                        ix,
                        text,
                        mentions,
                        false,
                        &bubble_theme,
                        window,
                        cx,
                    );
                    let bubble = crate::components::conversation_user_bubble(
                        &theme,
                        identity,
                        self.content_width,
                        USER_LINE_HEIGHT,
                        pending,
                        content,
                    );
                    column = column.child(div().w_full().flex().justify_end().child(bubble));
                }
                column.into_any_element()
            }
            RowKind::Markdown { tree, block_ix } => {
                let theme = crate::components::agent_message_theme(&theme, identity);
                let Some(top) = tree.blocks.get(*block_ix) else {
                    return None;
                };
                let code = self.code_uis_for(&row.id, &top.block, *block_ix, cx);
                let opts = RenderOptions {
                    tasks: None,
                    media: None,
                    row_key: row.id.clone(),
                    veil: None,
                    cache: (!render_cache_disabled()).then(|| self.render_cache.clone()),
                    now: Instant::now(),
                    copy: Some(self.copy_ui_for(&row.id, cx)),
                    link: self.link_ui(),
                    workspace_root: workspace_root.clone(),
                    code,
                    find: None,
                    question: None,
                };
                let highlight = self.code_highlight_for(&row.id, tree, Some(*block_ix), cx);

                render::render_block(
                    &top.block,
                    *block_ix,
                    *block_ix,
                    &opts,
                    &theme,
                    window,
                    highlight
                        .get(block_ix)
                        .and_then(|o| o.as_deref())
                        .map(|document| document.lines.as_slice()),
                )
            }
            RowKind::LiveMarkdown { tree, block_ix } => {
                let theme = crate::components::agent_message_theme(&theme, identity);
                let Some(top) = tree.blocks.get(*block_ix) else {
                    return None;
                };
                let code = self.code_uis_for(&row.id, &top.block, *block_ix, cx);
                // Per-appended-chunk fade veil (opacity only — layout commits
                // instantly). Reduced motion renders with no veil at all.
                // Baseline rows (text already streamed when the transcript
                // attached) start seeded: the existing reply must not fade in
                // on a session switch — only fresh appends animate.
                let seed_history = !self.veils.contains_key(&row.id)
                    && self.historical_markdown.contains_key(&row.id);
                let veil = (!motion::reduced_motion(cx)).then(|| {
                    self.veils
                        .entry(row.id.clone())
                        .or_insert_with(|| {
                            if seed_history || self.veil_baseline.contains(&row.id) {
                                Rc::new(RefCell::new(RowVeil::seeded()))
                            } else {
                                Rc::default()
                            }
                        })
                        .clone()
                });
                let opts = RenderOptions {
                    tasks: None,
                    media: None,
                    row_key: row.id.clone(),
                    veil: veil.clone(),
                    cache: (!render_cache_disabled()).then(|| self.render_cache.clone()),
                    now: Instant::now(),
                    copy: Some(self.copy_ui_for(&row.id, cx)),
                    link: self.link_ui(),
                    workspace_root: workspace_root.clone(),
                    code,
                    find: None,
                    question: None,
                };
                if seed_history && let Some(veil) = &veil {
                    let historical = &self.historical_markdown[&row.id];
                    if let RowKind::LiveMarkdown { tree, block_ix } = &historical.kind
                        && let Some(top) = tree.blocks.get(*block_ix)
                    {
                        // Use the renderer's own nested element keys and text
                        // flattening, but never cache/paint the historical tree.
                        let seed_opts = RenderOptions {
                            cache: None,
                            link: None,
                            ..opts.clone()
                        };
                        let _ = render::render_block(
                            &top.block, *block_ix, *block_ix, &seed_opts, &theme, window, None,
                        );
                        veil.borrow_mut().finish_seeding();
                    }
                }
                let highlight = self.code_highlight_for(&row.id, tree, Some(*block_ix), cx);
                let timer = frame_stats_enabled().then(Instant::now);
                let el = render::render_block(
                    &top.block,
                    *block_ix,
                    *block_ix,
                    &opts,
                    &theme,
                    window,
                    highlight
                        .get(block_ix)
                        .and_then(|o| o.as_deref())
                        .map(|document| document.lines.as_slice()),
                );
                if let Some(start) = timer {
                    record_live_frame_us(start.elapsed().as_micros() as u64);
                }
                // The attach pass for this row is done (every element rendered
                // above seeded its baseline synchronously): elements appearing
                // from the NEXT pass on are newly streamed and fade normally.
                if let Some(veil) = &veil {
                    veil.borrow_mut().finish_seeding();
                }
                // Share the loaders' bounded clock. A display-frame callback
                // here would pin the transcript to 60/120Hz for the whole
                // stream, bypassing the clock even with no loader mounted.
                if veil.is_some_and(|v| v.borrow().is_fading()) {
                    motion::pulse_lease(cx.entity_id(), cx);
                }
                el
            }
            RowKind::ToolGroup {
                tools,
                auto_open,
                summary,
            } => {
                let panel_theme = crate::components::conversation_tool_theme(&theme);
                let body =
                    self.render_tool_group(&row.id, tools, summary, *auto_open, &panel_theme, cx);
                crate::components::conversation_tool_panel(&panel_theme, identity, body)
            }
            RowKind::InputChip { header, resolved } => {
                crate::components::conversation_question_chip(header.clone(), *resolved, &theme)
            }
            RowKind::GeneratedImage {
                owner,
                path,
                name,
                mime_type,
            } => self.render_generated_image(&row.id, owner, path, name, mime_type, cx),
            RowKind::Visualization { artifact } => {
                // A visualization registered as an artifact opens as one.
                let registered = artifact.as_ref().and_then(|artifact| {
                    self.state
                        .read(cx)
                        .artifacts()
                        .artifact_by_path(&artifact.path, workspace_root.as_deref(), None)
                        .map(|registered| registered.id.clone())
                });
                visualization_card(
                    &row.id,
                    artifact.as_ref(),
                    workspace_root.as_deref(),
                    registered,
                    self.link_ui(),
                    &theme,
                )
            }
            RowKind::ArtifactCard { label, target } => {
                let card = crate::artifacts::cards::card_model(
                    label,
                    target,
                    self.state.read(cx).artifacts(),
                    workspace_root.as_deref(),
                );
                let thumbnail = card.preview.as_ref().and_then(|artifact| {
                    crate::artifacts::preview_thumb::thumbnail(
                        artifact,
                        self.state.clone(),
                        &theme,
                        window,
                        cx,
                    )
                });
                let footer = card.preview.as_ref().map(|_| {
                    crate::artifacts::preview_thumb::card_footer(
                        &row.id,
                        &theme,
                        crate::settings::current(cx).open_diagrams_automatically,
                        cx,
                    )
                });
                crate::artifacts::cards::artifact_card(
                    &row.id,
                    card,
                    self.link_ui(),
                    &theme,
                    thumbnail,
                    footer,
                )
            }
            RowKind::ErrorChip { message } => {
                let chat = self.chat_id.clone().filter(|_| self.doc_override.is_none());
                let action = chat.clone().filter(|chat_id| {
                    mast_harness::is_authentication_failure(message)
                        && self
                            .state
                            .read(cx)
                            .chats
                            .iter()
                            .find(|chat| chat.id == *chat_id)
                            .and_then(|chat| chat.config.as_ref())
                            .is_some_and(|config| {
                                crate::managed_accounts::supports_accounts(config.harness)
                            })
                });
                let retry = chat.filter(|chat_id| {
                    !mast_harness::is_authentication_failure(message)
                        && retryable_error_message(message)
                        && !self.rows[ix + 1..].iter().any(|row| {
                            matches!(row.kind, RowKind::User { .. } | RowKind::ErrorChip { .. })
                        })
                        && self.state.read(cx).sessions.iter().any(|session| {
                            session.chat_id == *chat_id
                                && session.status == mast_proto::SessionStatus::Errored
                        })
                });
                let error_entry_id = row.entry_id.to_string();
                div()
                    .child(crate::components::conversation_error_chip(
                        &theme,
                        message.clone(),
                    ))
                    .when_some(action, |el, chat_id| {
                        el.child(
                            div()
                                .id(SharedString::from(format!("{}-sign-in-again", row.id)))
                                .debug_selector({
                                    let selector = format!("{}-sign-in-again", row.id);
                                    move || selector.clone()
                                })
                                .cursor_pointer()
                                .text_color(theme.accent)
                                .child("Sign in again…")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    cx.emit(TranscriptEvent::SignInAgain(chat_id.clone()))
                                })),
                        )
                    })
                    .when_some(retry, |el, chat_id| {
                        el.child(
                            div()
                                .id(SharedString::from(format!("{}-retry", row.id)))
                                .debug_selector({
                                    let selector = format!("{}-retry", row.id);
                                    move || selector.clone()
                                })
                                .cursor_pointer()
                                .text_color(theme.accent)
                                .child("Retry")
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    cx.emit(TranscriptEvent::RetryErroredTurn {
                                        chat_id: chat_id.clone(),
                                        error_entry_id: error_entry_id.clone(),
                                    })
                                })),
                        )
                    })
                    .into_any_element()
            }
        })
    }

    fn render_row_metadata(
        &mut self,
        row: &Row,
        theme: &Theme,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        // Hover-revealed metadata strip: a RESERVED 32px lane under the
        // entry's last row. Timestamp, copy action, and copied feedback only
        // flip visibility/content, so none of them shifts the virtualizer.
        // User entries align end (under the bubble), assistant entries start.
        // Both read timestamp first, then the copy action.
        let is_user_row = matches!(row.kind, RowKind::User { .. });
        let hovered = self
            .hovered_entry
            .as_ref()
            .is_some_and(|(_, entry)| entry == &row.entry_id);
        let copied_message = self.copied_message.as_ref() == Some(&row.entry_id);
        let copy_text = row.copy_text.clone();
        let copy_entry_id = row.entry_id.clone();
        row.timestamp.map(|ms| {
            let timestamp = div()
                .text_size(crate::typography::ui_rems(12.0))
                .text_color(theme.text_muted.opacity(0.55))
                .child(SharedString::from(format_timestamp(ms, &chrono::Local)));
            let copy = copy_text.map(|text| {
                let entry_id = copy_entry_id.clone();
                crate::components::conversation_message_copy_button(
                    &theme,
                    &entry_id,
                    copied_message,
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.copy_message(entry_id.clone(), text.clone(), cx)
                }))
            });
            let metadata = div()
                .flex()
                .flex_row()
                .items_center()
                .gap(px(Theme::SPACE_SM));
            let metadata = metadata.child(timestamp).children(copy);
            div()
                .h(px(Theme::SPACE_SM + Theme::SPACE_MD * 2.0))
                .pt(px(Theme::SPACE_SM))
                .w_full()
                .flex()
                .items_center()
                // No horizontal inset: the original's `px-1` netted out flush
                // because its message text was inset by the same amount (group
                // padding 4 + inner VStack 4 = 8 = group 4 + px-1 4). Here the
                // markdown text / user bubble sit AT the content column edges,
                // so the label must too — assistant label's left edge on the
                // text's first-character x, user label's right edge on the
                // bubble's right edge (user-reported 4px drift).
                .when(is_user_row, |el| el.justify_end())
                .when(hovered, |el| {
                    el.child(motion::fade_quick(
                        SharedString::from(format!("meta-{}", row.id)),
                        metadata,
                    ))
                })
                .into_any_element()
        })
    }
}
