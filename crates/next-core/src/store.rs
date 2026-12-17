use crate::model::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, Sender},
        Arc, Mutex, OnceLock, Weak,
    },
};

const SCHEMA_VERSION: i64 = 4;
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("data error: {0}")]
    Data(#[from] serde_json::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("database schema {found} is newer than supported schema {supported}")]
    NewerSchema { found: i64, supported: i64 },
    #[error("runner generation or ask conflict")]
    RunnerConflict,
    #[doc(hidden)]
    #[error("operation did not change state")]
    NoChange,
    #[error("{0}")]
    Invalid(String),
}
pub type Result<T> = std::result::Result<T, Error>;

// Store values indirectly so persistent tree nodes have a bounded stack size,
// independent of the size of each domain record.
#[derive(Clone, Serialize, Deserialize)]
#[serde(
    transparent,
    bound(
        serialize = "T: Serialize + Clone",
        deserialize = "T: Deserialize<'de> + Clone"
    )
)]
struct RecordMap<T: Clone>(im::OrdMap<String, Box<T>>);
impl<T: Clone> Default for RecordMap<T> {
    fn default() -> Self {
        Self(im::OrdMap::new())
    }
}
impl<T: Clone> RecordMap<T> {
    fn get<Q: ?Sized + Ord>(&self, key: &Q) -> Option<&T>
    where
        String: std::borrow::Borrow<Q>,
    {
        self.0.get(key).map(Box::as_ref)
    }
    fn get_mut<Q: ?Sized + Ord>(&mut self, key: &Q) -> Option<&mut T>
    where
        String: std::borrow::Borrow<Q>,
    {
        self.0.get_mut(key).map(Box::as_mut)
    }
    fn contains_key<Q: ?Sized + Ord>(&self, key: &Q) -> bool
    where
        String: std::borrow::Borrow<Q>,
    {
        self.0.contains_key(key)
    }
    fn insert(&mut self, key: String, value: T) -> Option<T> {
        self.0.insert(key, Box::new(value)).map(|v| *v)
    }
    fn remove<Q: ?Sized + Ord>(&mut self, key: &Q) -> Option<T>
    where
        String: std::borrow::Borrow<Q>,
    {
        self.0.remove(key).map(|v| *v)
    }
    fn keys(&self) -> impl Iterator<Item = &String> {
        self.0.keys()
    }
    fn values(&self) -> impl Iterator<Item = &T> {
        self.0.values().map(Box::as_ref)
    }
    fn iter(&self) -> impl Iterator<Item = (&String, &T)> {
        self.0.iter().map(|(k, v)| (k, v.as_ref()))
    }
    fn extend(&mut self, values: impl IntoIterator<Item = (String, T)>) {
        for (key, value) in values {
            self.insert(key, value);
        }
    }
    fn remove_where(&mut self, predicate: impl Fn(&T) -> bool) {
        let ids: Vec<_> = self.iter().filter(|(_, value)| predicate(value)).map(|(id, _)| id.clone()).collect();
        for id in ids { self.remove(&id); }
    }
}
impl<'a, T: Clone> IntoIterator for &'a RecordMap<T> {
    type Item = (&'a String, &'a T);
    type IntoIter = Box<dyn Iterator<Item = Self::Item> + 'a>;
    fn into_iter(self) -> Self::IntoIter {
        Box::new(self.iter())
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    revision: u64,
    projects: RecordMap<Project>,
    workflows: RecordMap<Workflow>,
    versions: RecordMap<WorkflowVersion>,
    #[serde(default)]
    active_versions: RecordMap<String>,
    tickets: RecordMap<Ticket>,
    dependencies: im::Vector<TicketDependency>,
    runs: RecordMap<Run>,
    executions: RecordMap<NodeExecution>,
    asks: RecordMap<Ask>,
    evidence: RecordMap<Evidence>,
    reviews: RecordMap<Review>,
    events: RecordMap<Event>,
    #[serde(default)]
    chats: RecordMap<Chat>,
    #[serde(default)]
    map_layout: MapLayout,
    #[serde(default)]
    spaces: RecordMap<Space>,
    #[serde(default)]
    imports: RecordMap<ImportReceipt>,
    #[serde(default)]
    plan_changes: RecordMap<PlanChange>,
    #[serde(default)]
    hold_notices: RecordMap<HoldNotice>,
    #[serde(default)]
    ticket_notices: RecordMap<TicketNotice>,
    #[serde(default)]
    chat_sessions: RecordMap<BTreeMap<String, ChatSession>>,
    #[serde(default)]
    workflow_selections: RecordMap<WorkflowSelection>,
    #[serde(default)]
    internal_versions: std::collections::BTreeSet<String>,
    #[serde(default)]
    unattached_projects: std::collections::BTreeSet<String>,
    #[serde(default)]
    import_placeholders: std::collections::BTreeSet<String>,
    #[serde(default)]
    deleted_projects: RecordMap<DeletedProject>,
    #[serde(default)]
    deleted_tickets: RecordMap<DeletedProject>,
    #[serde(default)]
    deleted_chats: RecordMap<DeletedProject>,
    #[serde(default)]
    suppressed_chats: std::collections::BTreeSet<String>,
    #[serde(default)]
    chat_names: RecordMap<String>,
    #[serde(default)]
    deleted_workflows: RecordMap<DeletedProject>,
    #[serde(default)]
    deleted_workflow_versions: RecordMap<DeletedProject>,
    #[serde(default)]
    archived_workflows: std::collections::BTreeSet<String>,
    #[serde(default)]
    archived_workflow_versions: std::collections::BTreeSet<String>,
    #[serde(default)]
    archived_tickets: std::collections::BTreeSet<String>,
    #[serde(default)]
    archived_projects: std::collections::BTreeSet<String>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct DeletedProject {
    name: String,
    deleted_at: String,
    removed: RemovedValues,
}

// A deletion only removes keys or array members. Keeping their paths and array
// indices preserves unrelated changes made after deletion.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
enum RemovedValues {
    Value(serde_json::Value),
    Object(BTreeMap<String, RemovedValues>),
    Array(Vec<(usize, serde_json::Value)>),
}
fn removed_values(before: &serde_json::Value, after: &serde_json::Value) -> Result<Option<RemovedValues>> {
    use serde_json::Value;
    match (before, after) {
        (Value::Object(before), Value::Object(after)) => {
            let mut removed = BTreeMap::new();
            for (key, value) in before {
                let change = match after.get(key) {
                    None => Some(RemovedValues::Value(value.clone())),
                    Some(current) => removed_values(value, current)?,
                };
                if let Some(change) = change { removed.insert(key.clone(), change); }
            }
            Ok((!removed.is_empty()).then_some(RemovedValues::Object(removed)))
        }
        (Value::Array(before), Value::Array(after)) => {
            let mut remaining = after.iter();
            let mut next = remaining.next();
            let mut removed = Vec::new();
            for (index, value) in before.iter().enumerate() {
                if next == Some(value) { next = remaining.next(); }
                else { removed.push((index, value.clone())); }
            }
            if next.is_some() { return Err(Error::Invalid("Deletion changed an existing array".into())); }
            Ok((!removed.is_empty()).then_some(RemovedValues::Array(removed)))
        }
        _ if before == after => Ok(None),
        _ => Err(Error::Invalid("Deletion changed an existing value".into())),
    }
}
fn restore_values(current: &mut serde_json::Value, removed: &RemovedValues) -> Result<()> {
    match removed {
        RemovedValues::Object(entries) => {
            let object = current.as_object_mut().ok_or_else(|| Error::Invalid("Restore conflicts with existing data".into()))?;
            for (key, removed) in entries {
                match removed {
                    RemovedValues::Value(value) => {
                        if object.contains_key(key) { return Err(Error::Invalid(format!("Restore conflicts with existing id: {key}"))); }
                        object.insert(key.clone(), value.clone());
                    }
                    _ => restore_values(object.get_mut(key).ok_or_else(|| Error::Invalid("Restore conflicts with existing data".into()))?, removed)?,
                }
            }
        }
        RemovedValues::Array(entries) => {
            let array = current.as_array_mut().ok_or_else(|| Error::Invalid("Restore conflicts with existing data".into()))?;
            for (index, value) in entries {
                if array.contains(value) { return Err(Error::Invalid("Restore conflicts with existing data".into())); }
                array.insert((*index).min(array.len()), value.clone());
            }
        }
        RemovedValues::Value(_) => return Err(Error::Invalid("Invalid restore snapshot".into())),
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
struct WorkflowSelection {
    version_id: String,
    overrides: Vec<mast_workflow::PatchOperation>,
    effective_version_id: String,
}
impl PartialEq for WorkflowSelection {
    fn eq(&self, other: &Self) -> bool {
        self.version_id == other.version_id
            && self.effective_version_id == other.effective_version_id
            && serde_json::to_value(&self.overrides).ok()
                == serde_json::to_value(&other.overrides).ok()
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct ImportSnapshot {
    project: Option<Project>,
    workflow: Option<Workflow>,
    version: Option<WorkflowVersion>,
    active_version: Option<String>,
    #[serde(default)]
    selection: Option<String>,
    #[serde(default)]
    unattached: bool,
    #[serde(default)]
    placeholder: bool,
    tickets: BTreeMap<String, Option<Ticket>>,
    dependencies: Vec<TicketDependency>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct ImportReceipt {
    workflow_id: String,
    version_id: String,
    before: ImportSnapshot,
    after: ImportSnapshot,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    Project(ProjectSnapshot),
    Global(GlobalSnapshot),
}
struct Subscriber {
    project: Option<String>,
    sender: Sender<Change>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunChange {
    pub run_ids: Vec<String>,
    pub resolved_ask_ids: Vec<String>,
}
struct Hub {
    state: State,
    subscribers: Vec<Subscriber>,
    run_subscribers: Vec<Sender<RunChange>>,
}
pub struct Store {
    directory: PathBuf,
    db: Connection,
    hub: Arc<Mutex<Hub>>,
}
type Hubs = Mutex<BTreeMap<PathBuf, Weak<Mutex<Hub>>>>;
static HUBS: OnceLock<Hubs> = OnceLock::new();

fn persist_map<T: Serialize + PartialEq + Clone>(
    db: &Connection,
    collection: &str,
    before: &RecordMap<T>,
    after: &RecordMap<T>,
) -> Result<()> {
    use im::ordmap::DiffItem;
    for change in before.0.diff(&after.0) {
        match change {
            DiffItem::Add(key, value)
            | DiffItem::Update {
                new: (key, value), ..
            } => {
                db.execute(
                    "INSERT INTO records(collection, id, json) VALUES(?1, ?2, ?3) ON CONFLICT(collection, id) DO UPDATE SET json=excluded.json",
                    params![collection, key, serde_json::to_string(value)?],
                )?;
            }
            DiffItem::Remove(key, _) => {
                db.execute(
                    "DELETE FROM records WHERE collection=?1 AND id=?2",
                    params![collection, key],
                )?;
            }
        }
    }
    Ok(())
}

fn persist_changes(db: &Connection, before: &State, after: &State) -> Result<()> {
    macro_rules! maps {
        ($($field:ident),* $(,)?) => { $(persist_map(db, stringify!($field), &before.$field, &after.$field)?;)* };
    }
    maps!(
        projects,
        workflows,
        versions,
        active_versions,
        tickets,
        runs,
        executions,
        asks,
        evidence,
        reviews,
        events,
        chats,
        spaces,
        imports,
        plan_changes,
        hold_notices,
        ticket_notices,
        chat_sessions,
        workflow_selections,
        deleted_projects,
        deleted_tickets,
        deleted_chats,
        chat_names,
        deleted_workflows,
        deleted_workflow_versions
    );
    macro_rules! values {
        ($($field:ident),* $(,)?) => { $(if before.$field != after.$field {
            db.execute("INSERT INTO records(collection, id, json) VALUES('state', ?1, ?2) ON CONFLICT(collection, id) DO UPDATE SET json=excluded.json", params![stringify!($field), serde_json::to_string(&after.$field)?])?;
        })* };
    }
    values!(
        revision,
        map_layout,
        internal_versions,
        unattached_projects,
        import_placeholders,
        archived_tickets,
        archived_projects,
        archived_workflows,
        archived_workflow_versions,
        suppressed_chats
    );
    if !before.dependencies.ptr_eq(&after.dependencies) {
        for index in 0..before.dependencies.len().max(after.dependencies.len()) {
            let old = before.dependencies.get(index);
            let new = after.dependencies.get(index);
            if old == new {
                continue;
            }
            let id = format!("{index:020}");
            if let Some(value) = new {
                db.execute("INSERT INTO records(collection, id, json) VALUES('dependencies', ?1, ?2) ON CONFLICT(collection, id) DO UPDATE SET json=excluded.json", params![id, serde_json::to_string(value)?])?;
            } else {
                db.execute(
                    "DELETE FROM records WHERE collection='dependencies' AND id=?1",
                    [id],
                )?;
            }
        }
    }
    Ok(())
}

fn load_records(db: &Connection) -> Result<State> {
    let mut value = serde_json::to_value(State::default())?;
    let object = value.as_object_mut().expect("state is an object");
    let mut statement =
        db.prepare("SELECT collection, id, json FROM records ORDER BY collection, id")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let collection: String = row.get(0)?;
        let id: String = row.get(1)?;
        let json: String = row.get(2)?;
        let record = serde_json::from_str(&json)?;
        if collection == "state" {
            object.insert(id, record);
        } else if collection == "dependencies" {
            object
                .get_mut("dependencies")
                .and_then(|value| value.as_array_mut())
                .expect("dependencies is an array")
                .push(record);
        } else if let Some(map) = object
            .get_mut(&collection)
            .and_then(|value| value.as_object_mut())
        {
            map.insert(id, record);
        } else {
            return Err(Error::Invalid(format!(
                "unknown record collection: {collection}"
            )));
        }
    }
    let state = serde_json::from_value(value)?;
    Ok(state)
}

fn migrate_records(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(collection, id));")?;
    let json: Option<String> = tx
        .query_row("SELECT json FROM state WHERE id=1", [], |row| row.get(0))
        .optional()?;
    if let Some(json) = json {
        let state: State = serde_json::from_str(&json)?;
        persist_changes(&tx, &State::default(), &state)?;
        tx.execute("DELETE FROM state WHERE id=1", [])?;
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    tx.commit()?;
    Ok(())
}

pub fn data_dir() -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("MAST_NEXT_DATA_DIR") {
        return Ok(dir.into());
    }
    std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join(".mast-next"))
        .ok_or_else(|| Error::Invalid("HOME is not set; set MAST_NEXT_DATA_DIR".into()))
}
fn validate_project_folder(path: &str, directory: &Path) -> Result<String> {
    let home = std::env::var_os("HOME").ok_or_else(|| Error::Invalid("HOME is not set.".into()))?;
    let requested = if path == "~" {
        PathBuf::from(&home)
    } else if let Some(rest) = path.strip_prefix("~/") {
        PathBuf::from(&home).join(rest)
    } else {
        PathBuf::from(path)
    };
    if !requested.is_absolute() {
        return Err(Error::Invalid(
            "Project folder must be an absolute path.".into(),
        ));
    }
    let canonical = std::fs::canonicalize(requested)
        .map_err(|_| Error::Invalid("Project folder must be an existing directory.".into()))?;
    if !canonical.is_dir() {
        return Err(Error::Invalid(
            "Project folder must be an existing directory.".into(),
        ));
    }
    let protected = [
        PathBuf::from(home).join(".zeron"),
        data_dir()?,
        directory.to_path_buf(),
    ];
    if protected
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| canonical.starts_with(root))
    {
        return Err(Error::Invalid(
            "Project folder cannot be inside Mast's data folders.".into(),
        ));
    }
    let canonical = canonical
        .to_str()
        .ok_or_else(|| Error::Invalid("Project folder path must be valid UTF-8.".into()))?;
    Ok(canonical.to_owned())
}
impl Store {
    pub fn open_default() -> Result<Self> {
        Self::open(data_dir()?)
    }
    pub fn open(dir: impl AsRef<Path>) -> Result<Self> {
        std::fs::create_dir_all(dir.as_ref())?;
        let db = Connection::open(dir.as_ref().join("mast-next.sqlite3"))?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        let found: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if found > SCHEMA_VERSION {
            return Err(Error::NewerSchema {
                found,
                supported: SCHEMA_VERSION,
            });
        }
        if found < 1 {
            db.execute_batch("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, command TEXT NOT NULL); PRAGMA user_version=1; COMMIT;")?;
        }
        if found < 2 {
            // New records are optional JSON fields; old state stays intact until the next write.
            db.execute_batch("BEGIN IMMEDIATE; PRAGMA user_version=2; COMMIT;")?;
        }
        if found < 3 {
            migrate_records(&db)?;
        }
        if found < 4 {
            db.execute_batch("BEGIN IMMEDIATE; PRAGMA user_version=4; COMMIT;")?;
        }
        let path = std::fs::canonicalize(dir.as_ref())?;
        let mut hubs = HUBS.get_or_init(Default::default).lock().unwrap();
        let hub = if let Some(hub) = hubs.get(&path).and_then(Weak::upgrade) {
            hub
        } else {
            let hub = Arc::new(Mutex::new(Hub {
                state: Self::load(&db)?,
                subscribers: Vec::new(),
                run_subscribers: Vec::new(),
            }));
            hubs.insert(path.clone(), Arc::downgrade(&hub));
            hub
        };
        Ok(Self {
            directory: path,
            db,
            hub,
        })
    }
    fn load(db: &Connection) -> Result<State> {
        load_records(db)
    }
    fn change<T: Serialize>(
        &mut self,
        op: &str,
        command: &T,
        f: impl FnOnce(&mut State) -> Result<String>,
    ) -> Result<()> {
        self.change_with_result(op, command, f)
            .and_then(|result| match result {
                TransitionResult::Applied | TransitionResult::Replayed => Ok(()),
                TransitionResult::Conflict => Err(Error::RunnerConflict),
            })
    }
    fn change_with_result<T: Serialize>(
        &mut self,
        op: &str,
        command: &T,
        f: impl FnOnce(&mut State) -> Result<String>,
    ) -> Result<TransitionResult> {
        if op.is_empty() {
            return Err(Error::Invalid("operation id must not be empty".into()));
        }
        let command = serde_json::to_string(command)?;
        let mut hub = self.hub.lock().unwrap();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let previous: Option<String> = tx
            .query_row("SELECT command FROM operations WHERE id=?1", [op], |r| {
                r.get(0)
            })
            .optional()?;
        if let Some(previous) = previous {
            return if previous == command {
                Ok(TransitionResult::Replayed)
            } else {
                Err(Error::Invalid(
                    "operation id reused for a different command".into(),
                ))
            };
        }
        let mut state = hub.state.clone();
        let project_id = match f(&mut state) {
            Ok(id) => id,
            Err(Error::RunnerConflict) => return Ok(TransitionResult::Conflict),
            Err(Error::NoChange) => {
                tx.execute(
                    "INSERT INTO operations(id,command) VALUES(?1,?2)",
                    params![op, command],
                )?;
                tx.commit()?;
                return Ok(TransitionResult::Applied);
            }
            Err(error) => return Err(error),
        };
        state.revision += 1;
        persist_changes(&tx, &hub.state, &state)?;
        tx.execute(
            "INSERT INTO operations(id,command) VALUES(?1,?2)",
            params![op, command],
        )?;
        tx.commit()?;
        let run_change = if hub.run_subscribers.is_empty() {
            None
        } else {
            let mut run_ids = std::collections::BTreeSet::new();
            for (id, run) in &state.runs {
                if hub.state.runs.get(id) != Some(run) {
                    run_ids.insert(id.clone());
                    if let Some(parent) = &run.parent_run_id {
                        run_ids.insert(parent.clone());
                    }
                }
            }
            let mut changed_run_ids = std::collections::BTreeSet::new();
            for (id, change) in &state.plan_changes {
                if hub.state.plan_changes.get(id) != Some(change) {
                    changed_run_ids.insert(change.run_id.clone());
                }
            }
            for (run_id, sessions) in &state.chat_sessions {
                if hub.state.chat_sessions.get(run_id) != Some(sessions) {
                    changed_run_ids.insert(run_id.clone());
                }
            }
            for (id, ticket) in &state.tickets {
                if hub.state.tickets.get(id).is_some_and(|previous| {
                    previous.hold != ticket.hold
                        || previous.flags != ticket.flags
                        || previous.chat_config != ticket.chat_config
                }) {
                    changed_run_ids.extend(
                        state
                            .runs
                            .values()
                            .filter(|run| run.ticket_id.as_deref() == Some(id.as_str()))
                            .map(|run| run.id.clone()),
                    );
                }
            }
            for id in changed_run_ids {
                if let Some(run) = state.runs.get(&id) {
                    run_ids.insert(id.clone());
                    if let Some(parent) = &run.parent_run_id {
                        run_ids.insert(parent.clone());
                    }
                }
            }
            let mut resolved_ask_ids = Vec::new();
            for (id, ask) in &state.asks {
                if ask.resolution.is_some()
                    && hub
                        .state
                        .asks
                        .get(id)
                        .is_none_or(|old| old.resolution.is_none())
                {
                    resolved_ask_ids.push(id.clone());
                    if let Some(run_id) = &ask.run_id {
                        run_ids.insert(run_id.clone());
                        if let Some(parent) = state
                            .runs
                            .get(run_id)
                            .and_then(|run| run.parent_run_id.as_ref())
                        {
                            run_ids.insert(parent.clone());
                        }
                    }
                }
            }
            Some(RunChange {
                run_ids: run_ids.into_iter().collect(),
                resolved_ask_ids,
            })
        };
        let global = hub
            .subscribers
            .iter()
            .any(|s| s.project.is_none())
            .then(|| {
                let mut snapshot = state.global();
                snapshot.changed_project_id = Some(project_id.clone());
                snapshot
            });
        let has_project_subscribers = hub
            .subscribers
            .iter()
            .any(|s| s.project.as_deref() == Some(project_id.as_str()));
        let project = if has_project_subscribers {
            state.project(&project_id).ok()
        } else {
            None
        };
        hub.state = state;
        hub.subscribers.retain(|subscriber| {
            if subscriber.project.as_deref() == Some(project_id.as_str()) && project.is_none() {
                return false;
            }
            let value = match &subscriber.project {
                None => global
                    .as_ref()
                    .map(|snapshot| Change::Global(snapshot.clone())),
                Some(id) if id == &project_id => project
                    .as_ref()
                    .map(|snapshot| Change::Project(snapshot.clone())),
                _ => None,
            };
            value.is_none_or(|change| subscriber.sender.send(change).is_ok())
        });
        if let Some(change) = run_change {
            if !change.run_ids.is_empty() || !change.resolved_ask_ids.is_empty() {
                hub.run_subscribers
                    .retain(|sender| sender.send(change.clone()).is_ok());
            }
        }
        Ok(TransitionResult::Applied)
    }
    pub fn put_space(&mut self, op: &str, space: Space) -> Result<()> {
        let payload = ("put_space", &space);
        self.change(op, &payload, |state| {
            if space.id.is_empty() {
                return Err(Error::Invalid("space id must not be empty".into()));
            }
            state.spaces.insert(space.id.clone(), space.clone());
            Ok(String::new())
        })
    }
    /// Insert or update a runtime chat without changing its project or ticket association.
    pub fn put_chat(&mut self, op: &str, chat: Chat) -> Result<()> {
        let payload = ("put_chat", &chat);
        self.change(op, &payload, |s| {
            if s.deleted_chats.contains_key(&chat.id) || s.suppressed_chats.contains(&chat.id) { return Err(Error::NoChange); }
            let ticket_project = match &chat.ticket_id {
                Some(id) => Some(
                    s.tickets
                        .get(id)
                        .ok_or_else(|| Error::Invalid("ticket not found".into()))?
                        .project_id
                        .clone(),
                ),
                None => None,
            };
            if chat.id.is_empty()
                || chat
                    .project_id
                    .as_ref()
                    .zip(ticket_project.as_ref())
                    .is_some_and(|(project, ticket_project)| project != ticket_project)
            {
                return Err(Error::Invalid("invalid chat association".into()));
            }
            let project_id = chat
                .project_id
                .clone()
                .or(ticket_project)
                .ok_or_else(|| Error::Invalid("chat requires a project or ticket".into()))?;
            if !s.projects.contains_key(&project_id)
                || s.chats.get(&chat.id).is_some_and(|previous| {
                    previous.project_id != chat.project_id
                        || previous.ticket_id != chat.ticket_id
                        || (previous.archived && !chat.archived)
                })
            {
                return Err(Error::Invalid(
                    "invalid chat project or changed association".into(),
                ));
            }
            let mut stored = chat.clone();
            if let Some(name) = s.chat_names.get(&chat.id) { stored.name = name.clone(); }
            s.chats.insert(chat.id.clone(), stored);
            Ok(project_id)
        })
    }
    pub fn archive_chat(&mut self, op: &str, chat_id: &str) -> Result<()> {
        let payload = ("archive_chat", chat_id);
        self.change(op, &payload, |state| {
            let chat = state
                .chats
                .get(chat_id)
                .ok_or_else(|| Error::Invalid("chat not found".into()))?;
            let project_id = chat
                .project_id
                .clone()
                .or_else(|| {
                    chat.ticket_id.as_ref().and_then(|id| {
                        state
                            .tickets
                            .get(id)
                            .map(|ticket| ticket.project_id.clone())
                    })
                })
                .ok_or_else(|| Error::Invalid("chat project not found".into()))?;
            state.chats.get_mut(chat_id).unwrap().archived = true;
            Ok(project_id)
        })
    }
    pub fn rename_chat(&mut self, op: &str, chat_id: &str, name: &str) -> Result<()> {
        self.change(op, &("rename_chat", chat_id, name), |state| {
            let name = name.trim();
            if name.is_empty() { return Err(Error::Invalid("Chat name must not be empty.".into())); }
            let chat = state.chats.get_mut(chat_id).ok_or_else(|| Error::Invalid("Chat not found.".into()))?;
            chat.name = name.into();
            let project_id = chat.project_id.clone().unwrap_or_default();
            state.chat_names.insert(chat_id.into(), name.into());
            Ok(project_id)
        })
    }
    pub fn restore_archived_chat(&mut self, op: &str, chat_id: &str) -> Result<()> {
        self.change(op, &("restore_archived_chat", chat_id), |state| {
            let chat = state.chats.get_mut(chat_id).ok_or_else(|| Error::Invalid("Chat not found.".into()))?;
            chat.archived = false;
            Ok(chat.project_id.clone().unwrap_or_default())
        })
    }
    pub fn delete_chat(&mut self, op: &str, chat_id: &str) -> Result<()> {
        self.change(op, &("delete_chat", chat_id), |state| {
            let chat = state.chats.get(chat_id).cloned().ok_or_else(|| Error::Invalid("Chat not found.".into()))?;
            if chat.state == ChatState::Working { return Err(Error::Invalid("Wait for the turn to finish first.".into())); }
            if state.deleted_chats.contains_key(chat_id) { return Err(Error::Invalid("A deleted chat with this id already exists.".into())); }
            let before = serde_json::to_value(&*state)?;
            state.chats.remove(chat_id);
            state.chat_names.remove(chat_id);
            let after = serde_json::to_value(&*state)?;
            let removed = removed_values(&before, &after)?.ok_or_else(|| Error::Invalid("Nothing was deleted".into()))?;
            state.deleted_chats.insert(chat_id.into(), DeletedProject { name: chat.name, deleted_at: chrono::Utc::now().to_rfc3339(), removed });
            Ok(chat.project_id.unwrap_or_default())
        })
    }
    pub fn restore_deleted_chat(&mut self, op: &str, chat_id: &str) -> Result<()> {
        self.change(op, &("restore_deleted_chat", chat_id), |state| {
            let deleted = state.deleted_chats.get(chat_id).cloned().ok_or_else(|| Error::Invalid("Deleted chat not found.".into()))?;
            let mut value = serde_json::to_value(&*state)?;
            restore_values(&mut value, &deleted.removed)?;
            let mut restored: State = serde_json::from_value(value)?;
            restored.deleted_chats.remove(chat_id);
            let chat = restored.chats.get(chat_id).ok_or_else(|| Error::Invalid("Chat not found.".into()))?;
            let project_id = chat.project_id.clone().or_else(|| chat.ticket_id.as_ref().and_then(|id| restored.tickets.get(id).map(|t| t.project_id.clone()))).ok_or_else(|| Error::Invalid("Chat project not found.".into()))?;
            if !restored.projects.contains_key(&project_id) { return Err(Error::Invalid("Restore the project first.".into())); }
            *state = restored;
            Ok(project_id)
        })
    }
    /// Replace the map's layout sidecar and notify global subscribers.
    pub fn put_map_layout(&mut self, op: &str, layout: MapLayout) -> Result<()> {
        let payload = ("put_map_layout", &layout);
        self.change(op, &payload, |s| {
            let mut ids = std::collections::HashSet::new();
            if layout.regions.iter().any(|r| {
                r.id.is_empty()
                    || !ids.insert(&r.id)
                    || !r.x.is_finite()
                    || !r.y.is_finite()
                    || !r.width.is_finite()
                    || !r.height.is_finite()
                    || r.width < 0.0
                    || r.height < 0.0
            }) || layout
                .project_positions
                .values()
                .chain(layout.workflow_positions.values())
                .any(|p| {
                    !p.x.is_finite()
                        || !p.y.is_finite()
                        || p.region_id.as_ref().is_some_and(|id| !ids.contains(id))
                })
            {
                return Err(Error::Invalid("invalid map layout".into()));
            }
            s.map_layout = layout.clone();
            Ok(String::new())
        })
    }
    /// Set the folder in which the runtime executes this project's work.
    pub fn set_project_execution_root(
        &mut self,
        project_id: &str,
        path: &str,
        operation_id: &str,
    ) -> Result<()> {
        let directory = self.directory.clone();
        let payload = ("set_project_execution_root", project_id, path);
        self.change(operation_id, &payload, |state| {
            let canonical = validate_project_folder(path, &directory)?;
            let project = state
                .projects
                .get_mut(project_id)
                .ok_or_else(|| Error::Invalid("project not found".into()))?;
            project.execution_root = Some(canonical);
            Ok(project_id.into())
        })
    }
    pub fn project_snapshot(&self, id: &str) -> Result<ProjectSnapshot> {
        self.hub.lock().unwrap().state.project(id)
    }
    pub fn global_snapshot(&self) -> Result<GlobalSnapshot> {
        Ok(self.hub.lock().unwrap().state.global())
    }
    pub fn recovery_snapshot(&self) -> Result<RecoverySnapshot> {
        Ok(self.hub.lock().unwrap().state.recovery())
    }
    pub fn subscribe_project(&mut self, id: &str) -> Result<Receiver<Change>> {
        let mut hub = self.hub.lock().unwrap();
        let snapshot = hub.state.project(id)?;
        let (tx, rx) = mpsc::channel();
        let _ = tx.send(Change::Project(snapshot));
        hub.subscribers.push(Subscriber {
            project: Some(id.into()),
            sender: tx,
        });
        Ok(rx)
    }
    pub fn subscribe_global(&mut self) -> Result<Receiver<Change>> {
        let mut hub = self.hub.lock().unwrap();
        let snapshot = hub.state.global();
        let (tx, rx) = mpsc::channel();
        let _ = tx.send(Change::Global(snapshot));
        hub.subscribers.push(Subscriber {
            project: None,
            sender: tx,
        });
        Ok(rx)
    }
    /// Subscribe before scanning resumable runs, then drain events after the scan.
    pub fn subscribe_runs(&mut self) -> Result<Receiver<RunChange>> {
        let mut hub = self.hub.lock().unwrap();
        let (tx, rx) = mpsc::channel();
        hub.run_subscribers.push(tx);
        Ok(rx)
    }
    /// Create a project atomically with its folder and optional shared workflow.
    pub fn create_project_record(
        &mut self,
        id: &str,
        name: &str,
        path: &str,
        version_id: Option<&str>,
        operation_id: &str,
    ) -> Result<()> {
        let directory = self.directory.clone();
        let payload = ("create_project_record", id, name, path, version_id);
        self.change(operation_id, &payload, |state| {
            if id.is_empty() || name.trim().is_empty() || state.projects.contains_key(id) {
                return Err(Error::Invalid(
                    "Project name and a unique id are required.".into(),
                ));
            }
            let root = validate_project_folder(path, &directory)?;
            let workflow_id = match version_id {
                Some(version_id) => {
                    let version = state
                        .versions
                        .get(version_id)
                        .filter(|v| {
                            !state.internal_versions.contains(&v.id)
                                && !state.import_placeholders.contains(&v.workflow_id)
                        })
                        .ok_or_else(|| Error::Invalid("Workflow version not found.".into()))?;
                    if !state.workflows.contains_key(&version.workflow_id) {
                        return Err(Error::Invalid("Workflow not found.".into()));
                    }
                    version.workflow_id.clone()
                }
                None => String::new(),
            };
            let project = Project {
                id: id.into(),
                name: name.trim().into(),
                workflow_id,
                execution_root: Some(root),
                preset: None,
                source_workflow: None,
                ticket_prefix: None,
                state: None,
                space_id: None,
                last_start_config: None,
            };
            state.projects.insert(id.into(), project);
            if let Some(version_id) = version_id {
                state.workflow_selections.insert(
                    id.into(),
                    WorkflowSelection {
                        version_id: version_id.into(),
                        overrides: vec![],
                        effective_version_id: version_id.into(),
                    },
                );
            } else {
                state.unattached_projects.insert(id.into());
            }
            Ok(id.into())
        })
    }
    pub fn create_project(
        &mut self,
        op: &str,
        project: Project,
        workflow: Workflow,
        version: WorkflowVersion,
    ) -> Result<()> {
        let payload = ("create_project", &project, &workflow, &version);
        self.change(op, &payload, |s| {
            if project.workflow_id != workflow.id
                || version.workflow_id != workflow.id
                || !mast_workflow::validate(&version.definition).is_empty()
                || s.projects.contains_key(&project.id)
                || s.workflows.contains_key(&workflow.id)
                || s.versions.contains_key(&version.id)
            {
                return Err(Error::Invalid(
                    "invalid or duplicate project workflow".into(),
                ));
            }
            let id = project.id.clone();
            s.projects.insert(id.clone(), project.clone());
            s.workflows.insert(workflow.id.clone(), workflow.clone());
            s.active_versions
                .insert(workflow.id.clone(), version.id.clone());
            s.versions.insert(version.id.clone(), version.clone());
            Ok(id)
        })
    }
    pub fn add_ticket(
        &mut self,
        op: &str,
        ticket: Ticket,
        dependencies: Vec<TicketDependency>,
    ) -> Result<()> {
        let payload = ("add_ticket", &ticket, &dependencies);
        self.change(op, &payload, |s| {
            if !s.projects.contains_key(&ticket.project_id) || s.tickets.contains_key(&ticket.id) || s.deleted_tickets.contains_key(&ticket.id) {
                return Err(Error::Invalid("missing project or duplicate ticket".into()));
            }
            if dependencies.iter().any(|d| {
                d.ticket_id != ticket.id
                    || d.depends_on_ticket_id == ticket.id
                    || s.tickets
                        .get(&d.depends_on_ticket_id)
                        .is_none_or(|t| t.project_id != ticket.project_id)
            }) {
                return Err(Error::Invalid("invalid ticket dependency".into()));
            }
            s.dependencies.extend(dependencies.clone());
            s.tickets.insert(ticket.id.clone(), ticket.clone());
            Ok(ticket.project_id.clone())
        })
    }
    pub fn apply_project_import(&mut self, plan: ImportPlan, operation_id: &str) -> Result<()> {
        let payload = ("apply_project_import", &plan);
        self.change(operation_id, &payload, |state| state.apply_import(&plan))
    }
    pub fn undo_project_import(&mut self, project_id: &str, operation_id: &str) -> Result<()> {
        let payload = ("undo_project_import", project_id);
        self.change(operation_id, &payload, |state| {
            state.undo_import(project_id)
        })
    }
    pub fn set_ticket_status(
        &mut self,
        op: &str,
        ticket_id: &str,
        status: TicketStatus,
    ) -> Result<()> {
        let payload = ("set_ticket_status", ticket_id, &status);
        self.change(op, &payload, |state| {
            let ticket = state
                .tickets
                .get(ticket_id)
                .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
            if ticket.status != status
                && state.runs.values().any(|run| {
                    run.ticket_id.as_deref() == Some(ticket_id)
                        && matches!(
                            run.state,
                            RunState::Queued | RunState::Running | RunState::Waiting
                        )
                })
            {
                return Err(Error::Invalid(
                    "Cannot change ticket status while its run is active.".into(),
                ));
            }
            let ticket = state.tickets.get_mut(ticket_id).unwrap();
            ticket.status = status.clone();
            ticket.updated_at = chrono::Utc::now().to_rfc3339();
            Ok(ticket.project_id.clone())
        })
    }
    pub fn set_last_start_config(&mut self, op: &str, project_id: &str, config: LastStartConfig) -> Result<()> {
        self.change(op, &("set_last_start_config", project_id, &config), |state| {
            if !matches!(config.worktree.as_str(), "new" | "shared") || config.harness.trim().is_empty() {
                return Err(Error::Invalid("Invalid start configuration".into()));
            }
            let project = state.projects.get_mut(project_id).ok_or_else(|| Error::Invalid("Project not found".into()))?;
            project.last_start_config = Some(config.clone());
            Ok(project_id.into())
        })
    }

    pub fn set_review_draft(&mut self, op: &str, review_id: &str, draft: ReviewDraft, delete: bool) -> Result<()> {
        self.change(op, &("set_review_draft", review_id, &draft, delete), |state| {
            let review = state.reviews.get_mut(review_id).ok_or_else(|| Error::Invalid("Review not found".into()))?;
            if !delete && (draft.id.is_empty() || draft.path.is_empty() || draft.line == 0 || draft.text.trim().is_empty()) {
                return Err(Error::Invalid("Invalid review draft".into()));
            }
            review.drafts.retain(|entry| entry.id != draft.id);
            if !delete { review.drafts.push(draft.clone()); }
            Ok(review.project_id.clone())
        })
    }

    pub fn rename_project(&mut self, op: &str, project_id: &str, name: &str) -> Result<()> {
        let payload = ("rename_project", project_id, name);
        self.change(op, &payload, |state| {
            let name = name.trim();
            if name.is_empty() { return Err(Error::Invalid("Project name must not be empty.".into())); }
            let project = state.projects.get_mut(project_id).ok_or_else(|| Error::Invalid("Project not found.".into()))?;
            project.name = name.to_owned();
            Ok(project_id.into())
        })
    }

    /// Copy project settings and workflow selection without copying tickets or runs.
    pub fn duplicate_project(&mut self, op: &str, project_id: &str, duplicate_id: &str) -> Result<()> {
        self.change(op, &("duplicate_project", project_id, duplicate_id), |state| {
            if duplicate_id.is_empty() || state.projects.contains_key(duplicate_id) || state.deleted_projects.contains_key(duplicate_id) {
                return Err(Error::Invalid("A unique project id is required.".into()));
            }
            let mut project = state.projects.get(project_id).cloned().ok_or_else(|| Error::Invalid("Project not found.".into()))?;
            project.id = duplicate_id.into();
            project.name = format!("Copy of {}", project.name);
            project.state = None;
            state.projects.insert(duplicate_id.into(), project);
            if let Some(selection) = state.workflow_selections.get(project_id).cloned() { state.workflow_selections.insert(duplicate_id.into(), selection); }
            if state.unattached_projects.contains(project_id) { state.unattached_projects.insert(duplicate_id.into()); }
            Ok(duplicate_id.into())
        })
    }

    pub fn set_project_archived(&mut self, op: &str, project_id: &str, archived: bool) -> Result<()> {
        self.change(op, &("set_project_archived", project_id, archived), |state| {
            if !state.projects.contains_key(project_id) { return Err(Error::Invalid("Project not found.".into())); }
            if archived && state.runs.values().any(|run| run.project_id == project_id && matches!(run.state, RunState::Queued | RunState::Running | RunState::Waiting)) {
                return Err(Error::Invalid("Stop the run first".into()));
            }
            if archived { state.archived_projects.insert(project_id.into()); }
            else { state.archived_projects.remove(project_id); }
            Ok(project_id.into())
        })
    }

    pub fn delete_project(&mut self, op: &str, project_id: &str) -> Result<()> {
        let payload = ("delete_project", project_id);
        // Effective versions from past project overrides are private to the
        // project, even after no run or selection refers to them.
        let mut history = std::collections::BTreeSet::new();
        {
            let mut query = self.db.prepare(r#"SELECT command FROM operations WHERE command LIKE '["set_project_workflow",%'"#)?;
            for command in query.query_map([], |row| row.get::<_, String>(0))? {
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&command?) else { continue };
                if value.get(1).and_then(|value| value.as_str()) == Some(project_id) {
                    if let Some(id) = value.get(5).and_then(|value| value.as_str()) { history.insert(id.to_owned()); }
                }
            }
        }
        self.change(op, &payload, |state| {
            let project = state.projects.get(project_id).cloned().ok_or_else(|| Error::Invalid("Project not found.".into()))?;
            if state.deleted_projects.contains_key(project_id) { return Err(Error::Invalid("A deleted project with this id already exists.".into())); }
            let before = serde_json::to_value(&*state)?;
            if state.runs.values().any(|run| run.project_id == project_id && matches!(run.state, RunState::Queued | RunState::Running | RunState::Waiting)) {
                return Err(Error::Invalid("Stop the run first".into()));
            }
            let tickets: std::collections::BTreeSet<_> = state.tickets.values().filter(|ticket| ticket.project_id == project_id).map(|ticket| ticket.id.clone()).collect();
            let runs: std::collections::BTreeSet<_> = state.runs.values().filter(|run| run.project_id == project_id).map(|run| run.id.clone()).collect();
            let mut private_versions = history;
            private_versions.extend(state.runs.values().filter(|run| runs.contains(&run.id)).map(|run| run.workflow_version_id.clone()));
            if let Some(selection) = state.workflow_selections.remove(project_id) { private_versions.insert(selection.effective_version_id); }
            state.projects.remove(project_id);
            state.archived_projects.remove(project_id);
            state.tickets.remove_where(|ticket| ticket.project_id == project_id);
            state.archived_tickets.retain(|id| !tickets.contains(id));
            state.dependencies.retain(|dependency| !tickets.contains(&dependency.ticket_id) && !tickets.contains(&dependency.depends_on_ticket_id));
            state.runs.remove_where(|run| run.project_id == project_id);
            state.executions.remove_where(|execution| runs.contains(&execution.run_id));
            for run_id in &runs { state.chat_sessions.remove(run_id); }
            let chat_ids: Vec<_> = state.chats.values().filter(|chat| chat.project_id.as_deref() == Some(project_id) || chat.ticket_id.as_ref().is_some_and(|id| tickets.contains(id))).map(|chat| chat.id.clone()).collect();
            state.chats.remove_where(|chat| chat.project_id.as_deref() == Some(project_id) || chat.ticket_id.as_ref().is_some_and(|id| tickets.contains(id)));
            for chat_id in chat_ids { state.chat_names.remove(&chat_id); }
            state.asks.remove_where(|ask| ask.project_id == project_id);
            state.evidence.remove_where(|item| item.project_id == project_id);
            state.reviews.remove_where(|item| item.project_id == project_id);
            state.events.remove_where(|event| event.project_id.as_deref() == Some(project_id));
            state.plan_changes.remove_where(|change| change.project_id == project_id);
            state.hold_notices.remove_where(|notice| tickets.contains(&notice.ticket_id));
            state.ticket_notices.remove_where(|notice| tickets.contains(&notice.ticket_id));
            state.imports.remove(project_id);
            state.unattached_projects.remove(project_id);
            state.map_layout.project_positions.remove(project_id);
            if state.import_placeholders.contains(&project.workflow_id) && !state.projects.values().any(|other| other.workflow_id == project.workflow_id) {
                state.import_placeholders.remove(&project.workflow_id);
                state.active_versions.remove(&project.workflow_id);
                state.workflows.remove(&project.workflow_id);
                state.versions.remove_where(|version| version.workflow_id == project.workflow_id);
                state.map_layout.workflow_positions.remove(&project.workflow_id);
            }
            for id in private_versions {
                if state.internal_versions.contains(&id) && !state.runs.values().any(|run| run.workflow_version_id == id) && !state.workflow_selections.values().any(|selection| selection.effective_version_id == id) {
                    state.internal_versions.remove(&id);
                    state.versions.remove(&id);
                }
            }
            let after = serde_json::to_value(&*state)?;
            let removed = removed_values(&before, &after)?.ok_or_else(|| Error::Invalid("Nothing was deleted".into()))?;
            state.deleted_projects.insert(project_id.into(), DeletedProject { name: project.name, deleted_at: chrono::Utc::now().to_rfc3339(), removed });
            Ok(project_id.into())
        })
    }

    pub fn restore_project(&mut self, op: &str, project_id: &str) -> Result<()> {
        self.change(op, &("restore_project", project_id), |state| {
            let deleted = state.deleted_projects.get(project_id).cloned().ok_or_else(|| Error::Invalid("Deleted project not found.".into()))?;
            let mut value = serde_json::to_value(&*state)?;
            restore_values(&mut value, &deleted.removed)?;
            let mut restored: State = serde_json::from_value(value)?;
            restored.deleted_projects.remove(project_id);
            *state = restored;
            Ok(project_id.into())
        })
    }

    pub fn set_ticket_archived(&mut self, op: &str, ticket_id: &str, archived: bool) -> Result<()> {
        self.change(op, &("set_ticket_archived", ticket_id, archived), |state| {
            let ticket = state.tickets.get(ticket_id).ok_or_else(|| Error::Invalid("Ticket not found.".into()))?;
            let project_id = ticket.project_id.clone();
            if archived { state.archived_tickets.insert(ticket_id.into()); }
            else { state.archived_tickets.remove(ticket_id); }
            Ok(project_id)
        })
    }

    pub fn delete_ticket(&mut self, op: &str, ticket_id: &str) -> Result<()> {
        self.change(op, &("delete_ticket", ticket_id), |state| {
            let ticket = state.tickets.get(ticket_id).cloned().ok_or_else(|| Error::Invalid("Ticket not found.".into()))?;
            if state.deleted_tickets.contains_key(ticket_id) { return Err(Error::Invalid("A deleted ticket with this id already exists.".into())); }
            if state.chats.values().any(|chat| chat.ticket_id.as_deref() == Some(ticket_id) && chat.state == ChatState::Working) {
                return Err(Error::Invalid("Wait for the ticket chat to finish first.".into()));
            }
            let before = serde_json::to_value(&*state)?;
            state.tickets.remove(ticket_id);
            state.archived_tickets.remove(ticket_id);
            state.dependencies.retain(|dependency| dependency.ticket_id != ticket_id && dependency.depends_on_ticket_id != ticket_id);
            let after = serde_json::to_value(&*state)?;
            let removed = removed_values(&before, &after)?.ok_or_else(|| Error::Invalid("Nothing was deleted".into()))?;
            state.deleted_tickets.insert(ticket_id.into(), DeletedProject { name: ticket.title, deleted_at: chrono::Utc::now().to_rfc3339(), removed });
            Ok(ticket.project_id)
        })
    }

    pub fn restore_ticket(&mut self, op: &str, ticket_id: &str) -> Result<()> {
        self.change(op, &("restore_ticket", ticket_id), |state| {
            let deleted = state.deleted_tickets.get(ticket_id).cloned().ok_or_else(|| Error::Invalid("Deleted ticket not found.".into()))?;
            let mut value = serde_json::to_value(&*state)?;
            restore_values(&mut value, &deleted.removed)?;
            let mut restored: State = serde_json::from_value(value)?;
            restored.deleted_tickets.remove(ticket_id);
            let project_id = restored.tickets.get(ticket_id).ok_or_else(|| Error::Invalid("Ticket not found.".into()))?.project_id.clone();
            if !restored.projects.contains_key(&project_id) { return Err(Error::Invalid("Restore the project first.".into())); }
            *state = restored;
            Ok(project_id)
        })
    }

    pub fn delete_project_snapshot(&mut self, op: &str, project_id: &str) -> Result<()> {
        self.change(op, &("delete_project_snapshot", project_id), |state| {
            state.deleted_projects.remove(project_id).ok_or_else(|| Error::Invalid("Deleted project not found.".into()))?;
            Ok(String::new())
        })
    }
    pub fn delete_snapshot(&mut self, op: &str, kind: &str, id: &str) -> Result<()> {
        self.change(op, &("delete_snapshot", kind, id), |state| {
            let removed = match kind {
                "ticket" => state.deleted_tickets.remove(id),
                "chat" => { let item = state.deleted_chats.remove(id); if item.is_some() { state.suppressed_chats.insert(id.into()); } item },
                "workflow" => state.deleted_workflows.remove(id),
                "workflowVersion" => state.deleted_workflow_versions.remove(id),
                _ => return Err(Error::Invalid("Unknown deleted record type.".into())),
            };
            removed.ok_or_else(|| Error::Invalid("Deleted record not found.".into()))?;
            Ok(String::new())
        })
    }
    pub fn empty_deleted_projects(&mut self, op: &str) -> Result<()> {
        self.change(op, &("empty_deleted_projects",), |state| {
            state.suppressed_chats.extend(state.deleted_chats.keys().cloned());
            state.deleted_projects = RecordMap::default();
            state.deleted_tickets = RecordMap::default();
            state.deleted_chats = RecordMap::default();
            state.deleted_workflows = RecordMap::default();
            state.deleted_workflow_versions = RecordMap::default();
            Ok(String::new())
        })
    }
    pub fn purge_deleted_projects_before(&mut self, cutoff: chrono::DateTime<chrono::Utc>) -> Result<()> {
        let expired = |deleted: &DeletedProject| chrono::DateTime::parse_from_rfc3339(&deleted.deleted_at).is_ok_and(|time| time < cutoff);
        {
            let hub = self.hub.lock().unwrap();
            let state = &hub.state;
            if !state.deleted_projects.values().chain(state.deleted_tickets.values()).chain(state.deleted_chats.values()).chain(state.deleted_workflows.values()).chain(state.deleted_workflow_versions.values()).any(expired) { return Ok(()); }
        }
        let op = format!("purge-deleted-{}", cutoff.timestamp_millis());
        self.change(&op, &("purge_deleted_projects", cutoff.to_rfc3339()), |state| {
            state.suppressed_chats.extend(state.deleted_chats.iter().filter(|(_, item)| expired(item)).map(|(id, _)| id.clone()));
            state.deleted_projects.remove_where(expired);
            state.deleted_tickets.remove_where(expired);
            state.deleted_chats.remove_where(expired);
            state.deleted_workflows.remove_where(expired);
            state.deleted_workflow_versions.remove_where(expired);
            Ok(String::new())
        })
    }

    pub fn rename_ticket(&mut self, op: &str, ticket_id: &str, title: &str) -> Result<()> {
        let payload = ("rename_ticket", ticket_id, title);
        self.change(op, &payload, |state| {
            let title = title.trim();
            if title.is_empty() {
                return Err(Error::Invalid("ticket title must not be empty".into()));
            }
            let ticket = state
                .tickets
                .get_mut(ticket_id)
                .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
            ticket.title = title.into();
            ticket.updated_at = chrono::Utc::now().to_rfc3339();
            Ok(ticket.project_id.clone())
        })
    }
    /// Apply a planner record change and its idempotency receipt in one transaction.
    pub fn apply_planner_command(&mut self, command: PlannerCommand) -> Result<()> {
        let operation_id = match &command {
            PlannerCommand::Hold { operation_id, .. }
            | PlannerCommand::Resume { operation_id, .. }
            | PlannerCommand::FilePlanChange { operation_id, .. }
            | PlannerCommand::RoutePlanChange { operation_id, .. }
            | PlannerCommand::ResolvePlanChange { operation_id, .. }
            | PlannerCommand::PutChatSession { operation_id, .. } => operation_id.clone(),
        };
        self.change(&operation_id, &command, |state| match &command {
            PlannerCommand::Hold {
                ticket_id, reason, ..
            } => {
                if reason.trim().is_empty() {
                    return Err(Error::Invalid("A hold needs a reason.".into()));
                }
                let ticket = state
                    .tickets
                    .get_mut(ticket_id)
                    .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
                let hold = TicketHold {
                    reason: reason.clone(),
                };
                if ticket.hold.as_ref() == Some(&hold) {
                    return Err(Error::NoChange);
                }
                ticket.hold = Some(hold);
                state.hold_notices.insert(
                    ticket_id.clone(),
                    HoldNotice {
                        ticket_id: ticket_id.clone(),
                        reason: reason.clone(),
                        held_at: Some(chrono::Utc::now().to_rfc3339()),
                        resumed_at: None,
                        notice_delivered: false,
                        delivered_command_id: None,
                    },
                );
                Ok(ticket.project_id.clone())
            }
            PlannerCommand::Resume { ticket_id, .. } => {
                let ticket = state
                    .tickets
                    .get_mut(ticket_id)
                    .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
                let Some(hold) = ticket.hold.take() else {
                    return Err(Error::NoChange);
                };
                let now = chrono::Utc::now().to_rfc3339();
                if let Some(notice) = state.hold_notices.get_mut(ticket_id) {
                    notice.resumed_at = Some(now);
                } else {
                    state.hold_notices.insert(
                        ticket_id.clone(),
                        HoldNotice {
                            ticket_id: ticket_id.clone(),
                            reason: hold.reason,
                            held_at: None,
                            resumed_at: Some(now),
                            notice_delivered: false,
                            delivered_command_id: None,
                        },
                    );
                }
                Ok(ticket.project_id.clone())
            }
            PlannerCommand::FilePlanChange { change, .. } => {
                let ticket = state
                    .tickets
                    .get(&change.ticket_id)
                    .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
                let run = state
                    .runs
                    .get(&change.run_id)
                    .ok_or_else(|| Error::Invalid("run not found".into()))?;
                if change.id.is_empty()
                    || change.summary.trim().is_empty()
                    || change.project_id != ticket.project_id
                    || run.project_id != change.project_id
                    || run.ticket_id.as_deref() != Some(change.ticket_id.as_str())
                    || change.state != PlanChangeState::Filed
                    || change.planner_response.is_some()
                {
                    return Err(Error::Invalid("invalid plan change".into()));
                }
                if let Some(existing) = state.plan_changes.get(&change.id) {
                    if existing == change {
                        return Err(Error::NoChange);
                    }
                    return Err(Error::Invalid("plan change id already exists".into()));
                }
                state.plan_changes.insert(change.id.clone(), change.clone());
                Ok(change.project_id.clone())
            }
            PlannerCommand::RoutePlanChange { change_id, .. } => {
                let change = state
                    .plan_changes
                    .get_mut(change_id)
                    .ok_or_else(|| Error::Invalid("plan change not found".into()))?;
                match change.state {
                    PlanChangeState::Filed => change.state = PlanChangeState::Routed,
                    PlanChangeState::Routed => return Err(Error::NoChange),
                    PlanChangeState::Resolved => {
                        return Err(Error::Invalid("plan change is already resolved".into()))
                    }
                }
                Ok(change.project_id.clone())
            }
            PlannerCommand::ResolvePlanChange {
                change_id,
                planner_response,
                ..
            } => {
                let change = state
                    .plan_changes
                    .get_mut(change_id)
                    .ok_or_else(|| Error::Invalid("plan change not found".into()))?;
                if change.state == PlanChangeState::Resolved {
                    return Err(Error::NoChange);
                }
                change.state = PlanChangeState::Resolved;
                change.planner_response = Some(planner_response.clone());
                Ok(change.project_id.clone())
            }
            PlannerCommand::PutChatSession { session, .. } => {
                let run = state
                    .runs
                    .get(&session.run_id)
                    .ok_or_else(|| Error::Invalid("run not found".into()))?;
                let chat = state
                    .chats
                    .get(&session.chat_id)
                    .ok_or_else(|| Error::Invalid("chat not found".into()))?;
                let ticket_matches = chat
                    .ticket_id
                    .as_ref()
                    .is_some_and(|id| run.ticket_id.as_ref() == Some(id));
                if session.chat_key.trim().is_empty()
                    || (chat.project_id.as_deref() != Some(run.project_id.as_str())
                        && !ticket_matches)
                    || (chat.ticket_id.is_some() && !ticket_matches)
                {
                    return Err(Error::Invalid("invalid chat session".into()));
                }
                if !state.chat_sessions.contains_key(&session.run_id) {
                    state
                        .chat_sessions
                        .insert(session.run_id.clone(), BTreeMap::new());
                }
                let sessions = state.chat_sessions.get_mut(&session.run_id).unwrap();
                if sessions.get(&session.chat_key) == Some(session) {
                    return Err(Error::NoChange);
                }
                if session.ended
                    || sessions
                        .get(&session.chat_key)
                        .is_some_and(|previous| previous.ended)
                {
                    return Err(Error::Invalid(
                        "ended chat sessions cannot be replaced".into(),
                    ));
                }
                sessions.insert(session.chat_key.clone(), session.clone());
                Ok(run.project_id.clone())
            }
        })
    }
    pub fn hold_ticket(&mut self, operation_id: &str, ticket_id: &str, reason: &str) -> Result<()> {
        self.apply_planner_command(PlannerCommand::Hold {
            ticket_id: ticket_id.into(),
            reason: reason.into(),
            operation_id: operation_id.into(),
        })
    }
    pub fn set_ticket_chat_config(
        &mut self,
        operation_id: &str,
        ticket_id: &str,
        config: Option<ChatConfig>,
    ) -> Result<()> {
        let command =
            serde_json::json!({"type":"setTicketChatConfig","ticketId":ticket_id,"config":config});
        self.change(operation_id, &command, |state| {
            let ticket = state
                .tickets
                .get_mut(ticket_id)
                .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
            if ticket.chat_config == config {
                return Err(Error::NoChange);
            }
            ticket.chat_config = config.clone();
            Ok(ticket.project_id.clone())
        })
    }
    pub fn resume_ticket(&mut self, operation_id: &str, ticket_id: &str) -> Result<()> {
        self.apply_planner_command(PlannerCommand::Resume {
            ticket_id: ticket_id.into(),
            operation_id: operation_id.into(),
        })
    }
    pub fn hold_notice(&self, ticket_id: &str) -> Option<HoldNotice> {
        self.hub
            .lock()
            .unwrap()
            .state
            .hold_notices
            .get(ticket_id)
            .cloned()
    }

    pub fn flag_ticket(
        &mut self,
        operation_id: &str,
        ticket_id: &str,
        flag: &str,
        text: &str,
    ) -> Result<()> {
        self.change(
            operation_id,
            &serde_json::json!({"type":"flagTicket","ticketId":ticket_id,"flag":flag,"text":text}),
            |state| {
                if flag.trim().is_empty() {
                    return Err(Error::Invalid("flag must not be empty".into()));
                }
                let ticket = state
                    .tickets
                    .get_mut(ticket_id)
                    .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
                if !ticket.flags.iter().any(|current| current == flag) {
                    ticket.flags.push(flag.to_owned());
                }
                state.ticket_notices.insert(
                    operation_id.to_owned(),
                    TicketNotice {
                        id: operation_id.to_owned(),
                        ticket_id: ticket_id.to_owned(),
                        text: text.to_owned(),
                        command_id: None,
                        delivered: false,
                    },
                );
                Ok(ticket.project_id.clone())
            },
        )
    }

    pub fn ticket_notices(&self, ticket_id: &str) -> Vec<TicketNotice> {
        self.hub
            .lock()
            .unwrap()
            .state
            .ticket_notices
            .values()
            .filter(|notice| notice.ticket_id == ticket_id)
            .cloned()
            .collect()
    }

    pub fn claim_ticket_notices(
        &mut self,
        operation_id: &str,
        ticket_id: &str,
        command_id: &str,
    ) -> Result<()> {
        self.change(operation_id, &serde_json::json!({"type":"claimTicketNotices","ticketId":ticket_id,"commandId":command_id}), |state| {
            let project = state.tickets.get(ticket_id).ok_or_else(|| Error::Invalid("ticket not found".into()))?.project_id.clone();
            if let Some(notice) = state.hold_notices.get_mut(ticket_id) {
                if notice.resumed_at.is_some() && !notice.notice_delivered && notice.delivered_command_id.is_none() { notice.delivered_command_id = Some(command_id.to_owned()); }
            }
            let ids: Vec<_> = state.ticket_notices.values().filter(|notice| notice.ticket_id == ticket_id && !notice.delivered && notice.command_id.is_none()).map(|notice| notice.id.clone()).collect();
            for id in ids { state.ticket_notices.get_mut(&id).unwrap().command_id = Some(command_id.to_owned()); }
            Ok(project)
        })
    }

    pub fn mark_ticket_notice_delivered(
        &mut self,
        operation_id: &str,
        notice_id: &str,
        command_id: &str,
    ) -> Result<()> {
        self.change(operation_id, &serde_json::json!({"type":"markTicketNoticeDelivered","noticeId":notice_id,"commandId":command_id}), |state| {
            let notice = state.ticket_notices.get_mut(notice_id).ok_or_else(|| Error::Invalid("ticket notice not found".into()))?;
            if notice.command_id.as_deref() != Some(command_id) { return Err(Error::RunnerConflict); }
            if notice.delivered { return Err(Error::NoChange); }
            notice.delivered = true;
            state.tickets.get(&notice.ticket_id).map(|ticket| ticket.project_id.clone()).ok_or_else(|| Error::Invalid("ticket not found".into()))
        })
    }

    pub fn reassign_ticket_notices(
        &mut self,
        operation_id: &str,
        ticket_id: &str,
        previous: &str,
        next: &str,
    ) -> Result<()> {
        self.change(operation_id, &serde_json::json!({"type":"reassignTicketNotices","ticketId":ticket_id,"previous":previous,"next":next}), |state| {
            let project = state.tickets.get(ticket_id).ok_or_else(|| Error::Invalid("ticket not found".into()))?.project_id.clone();
            if let Some(notice) = state.hold_notices.get_mut(ticket_id) {
                if !notice.notice_delivered && notice.delivered_command_id.as_deref() == Some(previous) { notice.delivered_command_id = Some(next.to_owned()); }
            }
            let ids: Vec<_> = state.ticket_notices.values().filter(|notice| notice.ticket_id == ticket_id && !notice.delivered && notice.command_id.as_deref() == Some(previous)).map(|notice| notice.id.clone()).collect();
            for id in ids { state.ticket_notices.get_mut(&id).unwrap().command_id = Some(next.to_owned()); }
            Ok(project)
        })
    }

    pub fn mark_hold_notice_delivered(
        &mut self,
        operation_id: &str,
        ticket_id: &str,
        resumed_at: &str,
        command_id: &str,
    ) -> Result<()> {
        self.change(operation_id, &serde_json::json!({"type":"markHoldNoticeDelivered","ticketId":ticket_id,"resumedAt":resumed_at,"commandId":command_id}), |state| {
            let notice = state.hold_notices.get_mut(ticket_id).ok_or_else(|| Error::Invalid("hold notice not found".into()))?;
            if notice.resumed_at.as_deref() != Some(resumed_at) { return Err(Error::RunnerConflict); }
            if notice.delivered_command_id.as_deref() != Some(command_id) { return Err(Error::RunnerConflict); }
            if notice.notice_delivered { return Err(Error::NoChange); }
            notice.notice_delivered = true;
            notice.delivered_command_id = Some(command_id.to_owned());
            state.tickets.get(ticket_id).map(|ticket| ticket.project_id.clone()).ok_or_else(|| Error::Invalid("ticket not found".into()))
        })
    }
    pub fn file_plan_change(&mut self, operation_id: &str, change: PlanChange) -> Result<()> {
        self.apply_planner_command(PlannerCommand::FilePlanChange {
            change,
            operation_id: operation_id.into(),
        })
    }
    pub fn route_plan_change(&mut self, operation_id: &str, change_id: &str) -> Result<()> {
        self.apply_planner_command(PlannerCommand::RoutePlanChange {
            change_id: change_id.into(),
            operation_id: operation_id.into(),
        })
    }
    pub fn resolve_plan_change(
        &mut self,
        operation_id: &str,
        change_id: &str,
        planner_response: &str,
    ) -> Result<()> {
        self.apply_planner_command(PlannerCommand::ResolvePlanChange {
            change_id: change_id.into(),
            planner_response: planner_response.into(),
            operation_id: operation_id.into(),
        })
    }
    pub fn put_chat_session(&mut self, operation_id: &str, session: ChatSession) -> Result<()> {
        self.apply_planner_command(PlannerCommand::PutChatSession {
            session,
            operation_id: operation_id.into(),
        })
    }
    pub fn update_ticket(&mut self, op: &str, ticket: Ticket) -> Result<()> {
        let payload = ("update_ticket", &ticket);
        self.change(op, &payload, |s| {
            let previous = s
                .tickets
                .get(&ticket.id)
                .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
            if previous.status != ticket.status
                && s.runs.values().any(|run| {
                    run.ticket_id.as_deref() == Some(&ticket.id)
                        && matches!(
                            run.state,
                            RunState::Queued | RunState::Running | RunState::Waiting
                        )
                })
            {
                return Err(Error::Invalid(
                    "Cannot change ticket status while its run is active.".into(),
                ));
            }
            if previous.project_id != ticket.project_id || previous.created_at != ticket.created_at
            {
                return Err(Error::Invalid(
                    "ticket project and creation time cannot change".into(),
                ));
            }
            let mut updated = ticket.clone();
            updated.hold = previous.hold.clone();
            updated.chat_config = previous.chat_config.clone();
            s.tickets.insert(ticket.id.clone(), updated);
            Ok(ticket.project_id.clone())
        })
    }
    pub fn start_run(&mut self, op: &str, run: Run) -> Result<()> {
        let payload = ("start_run", &run);
        self.change(op, &payload, |s| {
            let p = s
                .projects
                .get(&run.project_id)
                .ok_or_else(|| Error::Invalid("project not found".into()))?;
            if run.parent_run_id.is_none() && s.selected_version_id(p).is_none() {
                return Err(Error::Invalid(
                    "Attach a workflow to this project before starting a run.".into(),
                ));
            }
            if run.id.is_empty()
                || run.checkout.is_some()
                || run.generation != 0
                || s.runs.contains_key(&run.id)
                || s.versions.get(&run.workflow_version_id).is_none()
                || run.parent_run_id.as_ref().map_or_else(
                    || s.selected_version_id(p) != Some(run.workflow_version_id.as_str()),
                    |parent_id| {
                        s.runs.get(parent_id).is_none_or(|parent| {
                            parent.project_id != run.project_id
                                || parent.workflow_version_id != run.workflow_version_id
                        })
                    },
                )
                || run
                    .ticket_id
                    .as_ref()
                    .is_some_and(|id| s.tickets.get(id).is_none_or(|t| t.project_id != p.id))
            {
                return Err(Error::Invalid("invalid run".into()));
            }
            let mut stored_run = run.clone();
            if let Some(parent_id) = &run.parent_run_id {
                let parent = s
                    .runs
                    .get(parent_id)
                    .ok_or_else(|| Error::Invalid("parent run not found".into()))?;
                if parent.project_id != run.project_id
                    || parent.workflow_version_id != run.workflow_version_id
                    || run
                        .default_chat_config
                        .as_ref()
                        .is_some_and(|config| Some(config) != parent.default_chat_config.as_ref())
                {
                    return Err(Error::Invalid(
                        "invalid parent run or chat configuration".into(),
                    ));
                }
                stored_run.default_chat_config = parent.default_chat_config.clone();
            }
            s.runs.insert(run.id.clone(), stored_run);
            Ok(run.project_id.clone())
        })
    }
    pub fn runner_snapshot(&self, run_id: &str) -> Result<RunnerSnapshot> {
        let hub = self.hub.lock().unwrap();
        let state = &hub.state;
        let run = state
            .runs
            .get(run_id)
            .ok_or_else(|| Error::Invalid("run not found".into()))?
            .clone();
        let definition = state
            .versions
            .get(&run.workflow_version_id)
            .ok_or_else(|| Error::Invalid("run workflow version not found".into()))?
            .clone();
        let tickets: Vec<_> = state
            .tickets
            .values()
            .filter(|ticket| ticket.project_id == run.project_id)
            .cloned()
            .collect();
        let ticket_ids: std::collections::HashSet<_> =
            tickets.iter().map(|ticket| ticket.id.as_str()).collect();
        let dependencies = state
            .dependencies
            .iter()
            .filter(|dependency| ticket_ids.contains(dependency.ticket_id.as_str()))
            .cloned()
            .collect();
        Ok(RunnerSnapshot {
            chats: state
                .chats
                .values()
                .filter(|chat| {
                    chat.project_id.as_deref() == Some(run.project_id.as_str())
                        && (chat.ticket_id == run.ticket_id)
                })
                .cloned()
                .collect(),
            chat_sessions: state
                .chat_sessions
                .get(run_id)
                .map(|sessions| sessions.values().cloned().collect())
                .unwrap_or_default(),
            plan_changes: state
                .plan_changes
                .values()
                .filter(|change| {
                    change.run_id == run_id
                        || state
                            .runs
                            .get(&change.run_id)
                            .is_some_and(|child| child.parent_run_id.as_deref() == Some(run_id))
                })
                .cloned()
                .collect(),
            executions: state
                .executions
                .values()
                .filter(|execution| execution.run_id == run_id)
                .cloned()
                .collect(),
            asks: state
                .asks
                .values()
                .filter(|ask| ask.run_id.as_deref() == Some(run_id))
                .cloned()
                .collect(),
            tickets,
            dependencies,
            child_runs: state
                .runs
                .values()
                .filter(|child| child.parent_run_id.as_deref() == Some(run_id))
                .cloned()
                .collect(),
            run,
            definition,
        })
    }
    pub fn resumable_runs(&self) -> Result<Vec<Run>> {
        Ok(self
            .hub
            .lock()
            .unwrap()
            .state
            .runs
            .values()
            .cloned()
            .filter(|run| {
                matches!(
                    run.state,
                    RunState::Queued | RunState::Running | RunState::Waiting
                )
            })
            .collect())
    }
    pub fn apply_runner_transition(
        &mut self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult> {
        let payload = ("apply_runner_transition", expected_generation, &transition);
        self.change_with_result(operation_id, &payload, |state| {
            state.apply_runner_transition(expected_generation, &transition, None)
        })
    }
    /// Finish a run and end its stay-open chat sessions in the same transaction.
    pub fn end_sessions_and_transition(
        &mut self,
        operation_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
        chat_keys: Vec<String>,
    ) -> Result<TransitionResult> {
        let payload = (
            "end_sessions_and_transition",
            expected_generation,
            &transition,
            &chat_keys,
        );
        self.change_with_result(operation_id, &payload, |state| {
            if state
                .runs
                .get(&transition.run.id)
                .is_none_or(|run| run.generation != expected_generation)
            {
                return Err(Error::RunnerConflict);
            }
            if !matches!(
                transition.run.state,
                RunState::Done | RunState::Completed | RunState::Failed | RunState::Stopped
            ) {
                return Err(Error::Invalid(
                    "ending chat sessions requires a terminal run".into(),
                ));
            }
            let mut unique = std::collections::HashSet::new();
            for key in &chat_keys {
                if !unique.insert(key)
                    || state
                        .chat_sessions
                        .get(&transition.run.id)
                        .and_then(|sessions| sessions.get(key))
                        .is_none_or(|session| session.ended)
                {
                    return Err(Error::Invalid("invalid chat session to end".into()));
                }
            }
            let project = state.apply_runner_transition(expected_generation, &transition, None)?;
            let mut sessions = state.chat_sessions.get_mut(&transition.run.id);
            for key in &chat_keys {
                sessions
                    .as_deref_mut()
                    .and_then(|sessions| sessions.get_mut(key))
                    .expect("session validated")
                    .ended = true;
            }
            Ok(project)
        })
    }
    pub fn expire_ask_and_transition(
        &mut self,
        operation_id: &str,
        ask_id: &str,
        expected_generation: u64,
        transition: RunnerTransition,
    ) -> Result<TransitionResult> {
        let payload = (
            "expire_ask_and_transition",
            ask_id,
            expected_generation,
            &transition,
        );
        self.change_with_result(operation_id, &payload, |state| {
            state.apply_runner_transition(expected_generation, &transition, Some(ask_id))
        })
    }
    pub fn advance_node(&mut self, op: &str, execution: NodeExecution) -> Result<()> {
        let payload = ("advance_node", &execution);
        self.change(op, &payload, |s| {
            let run = s
                .runs
                .get_mut(&execution.run_id)
                .ok_or_else(|| Error::Invalid("run not found".into()))?;
            if s.executions
                .get(&execution.id)
                .is_some_and(|e| e.run_id != execution.run_id || e.node_id != execution.node_id)
            {
                return Err(Error::Invalid("execution identity changed".into()));
            }
            if s.executions
                .get(&execution.id)
                .and_then(|old| old.checkout_base.as_ref())
                .is_some_and(|base| execution.checkout_base.as_ref() != Some(base))
            {
                return Err(Error::RunnerConflict);
            }
            run.current_node = Some(execution.node_id.clone());
            run.generation = run
                .generation
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            let id = run.project_id.clone();
            s.executions.insert(execution.id.clone(), execution.clone());
            Ok(id)
        })
    }
    pub fn raise_ask(&mut self, op: &str, ask: Ask) -> Result<()> {
        let payload = ("raise_ask", &ask);
        self.change(op, &payload, |s| {
            if !s.projects.contains_key(&ask.project_id)
                || s.asks.contains_key(&ask.id)
                || ask.resolution.is_some()
            {
                return Err(Error::Invalid("invalid or duplicate ask".into()));
            }
            s.asks.insert(ask.id.clone(), ask.clone());
            Ok(ask.project_id.clone())
        })
    }
    pub fn resolve_ask(&mut self, op: &str, id: &str, resolution: AskResolution) -> Result<()> {
        let payload = ("resolve_ask", id, &resolution);
        self.change(op, &payload, |s| {
            let ask = s
                .asks
                .get_mut(id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.resolution.is_some() {
                return Err(Error::Invalid("ask already resolved".into()));
            }
            if ask.proposed_tickets.is_some() && resolution.key == "approved" {
                return Err(Error::Invalid(
                    "Plan approval must create its tickets.".into(),
                ));
            }
            if !ask
                .options
                .iter()
                .any(|o| o.key == resolution.key && o.label == resolution.label)
            {
                return Err(Error::Invalid("resolution is not an ask option".into()));
            }
            if ask.category.as_deref() == Some("existingTickets")
                && resolution.key == "approved"
                && !s.tickets.values().any(|ticket| {
                    ticket.project_id == ask.project_id && ticket.status != TicketStatus::Done
                })
            {
                ask.proposed_tickets = Some(vec![]);
                ask.proposal_error = Some(
                    "The planner proposed no tickets, and the project has no open tickets.".into(),
                );
                if let Some(run_id) = &ask.run_id {
                    let run = s
                        .runs
                        .get_mut(run_id)
                        .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
                    run.generation = run
                        .generation
                        .checked_add(1)
                        .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
                }
                return Ok(ask.project_id.clone());
            }
            ask.resolution = Some(resolution.clone());
            if let Some(run_id) = &ask.run_id {
                let run = s
                    .runs
                    .get_mut(run_id)
                    .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
                run.generation = run
                    .generation
                    .checked_add(1)
                    .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            }
            Ok(ask.project_id.clone())
        })
    }
    /// Approve the currently displayed proposal and create its tickets in one operation.
    pub fn approve_plan_tickets(
        &mut self,
        op: &str,
        id: &str,
        expected: Vec<crate::ticket_proposal::ProposedTicket>,
        expected_turn: Option<String>,
        proposed: Vec<crate::ticket_proposal::ProposedTicket>,
        resolution: AskResolution,
    ) -> Result<()> {
        let payload = (
            "approve_plan_tickets",
            id,
            &expected,
            &expected_turn,
            &proposed,
            &resolution,
        );
        self.change(op, &payload, |state| {
            crate::ticket_proposal::validate_ticket_proposal(&proposed).map_err(Error::Invalid)?;
            let ask = state
                .asks
                .get(id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.resolution.is_some()
                || ask.plan_feedback.is_some()
                || ask.proposal_error.is_some()
                || ask.proposed_tickets.as_ref() != Some(&expected)
                || ask.proposal_turn_id != expected_turn
                || resolution.key != "approved"
                || !ask
                    .options
                    .iter()
                    .any(|option| option.key == resolution.key && option.label == resolution.label)
            {
                return Err(Error::RunnerConflict);
            }
            let run_id = ask
                .run_id
                .as_ref()
                .ok_or_else(|| Error::Invalid("plan ask has no run".into()))?
                .clone();
            let project_id = ask.project_id.clone();
            let run = state
                .runs
                .get(&run_id)
                .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
            if run.project_id != project_id
                || run.state != RunState::Waiting
                || run.ticket_id.is_some()
            {
                return Err(Error::RunnerConflict);
            }
            let mut ids = BTreeMap::new();
            for ticket in &proposed {
                let ticket_id = crate::ticket_proposal::plan_ticket_id(id, &ticket.key);
                if state.tickets.contains_key(&ticket_id)
                    || state.deleted_tickets.contains_key(&ticket_id)
                {
                    return Err(Error::Invalid("duplicate plan ticket".into()));
                }
                ids.insert(ticket.key.as_str(), ticket_id);
            }
            let now = chrono::Utc::now().to_rfc3339();
            for proposed_ticket in &proposed {
                let ticket_id = ids[proposed_ticket.key.as_str()].clone();
                let ticket = Ticket {
                    id: ticket_id.clone(),
                    project_id: project_id.clone(),
                    title: proposed_ticket.title.clone(),
                    description: Some(proposed_ticket.description.clone()),
                    node_id: None,
                    group: "Queued".into(),
                    status: TicketStatus::Queued,
                    skip_reason: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                    chat_config: None,
                    hold: None,
                    flags: vec![],
                    pull_request: None,
                    side_gate: None,
                    source: None,
                    linear: None,
                };
                state.tickets.insert(ticket_id.clone(), ticket);
                for dependency in &proposed_ticket.depends_on {
                    state.dependencies.push_back(TicketDependency {
                        ticket_id: ticket_id.clone(),
                        depends_on_ticket_id: ids[dependency.as_str()].clone(),
                    });
                }
            }
            let ask = state.asks.get_mut(id).expect("ask validated");
            ask.proposed_tickets = Some(proposed.clone());
            ask.resolution = Some(resolution.clone());
            let run = state.runs.get_mut(&run_id).expect("run validated");
            run.generation = run
                .generation
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            Ok(project_id)
        })
    }
    pub fn request_plan_revision(
        &mut self,
        op: &str,
        id: &str,
        expected: Vec<crate::ticket_proposal::ProposedTicket>,
        expected_turn: Option<String>,
        action: &str,
        note: &str,
    ) -> Result<()> {
        let payload = ("request_plan_revision", id, &expected, &expected_turn, action, note);
        self.change(op, &payload, |state| {
            if !matches!(action, "reject" | "changes") || note.trim().is_empty() {
                return Err(Error::Invalid(
                    "Choose an action and provide a note.".into(),
                ));
            }
            let ask = state
                .asks
                .get_mut(id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.resolution.is_some()
                || ask.plan_feedback.is_some()
                || ask.proposed_tickets.as_ref() != Some(&expected)
                || ask.proposal_turn_id != expected_turn
            {
                return Err(Error::RunnerConflict);
            }
            let project_id = ask.project_id.clone();
            let run_id = ask
                .run_id
                .clone()
                .ok_or_else(|| Error::Invalid("plan ask has no run".into()))?;
            ask.plan_feedback = Some(PlanFeedback {
                id: op.into(),
                action: action.into(),
                note: note.into(),
            });
            let run = state
                .runs
                .get_mut(&run_id)
                .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
            if run.state != RunState::Waiting || run.project_id != project_id || run.ticket_id.is_some() {
                return Err(Error::RunnerConflict);
            }
            run.generation = run
                .generation
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            Ok(project_id)
        })
    }
    pub fn use_existing_plan_tickets(
        &mut self,
        op: &str,
        id: &str,
        expected_generation: u64,
    ) -> Result<()> {
        let payload = ("use_existing_plan_tickets", id, expected_generation);
        self.change(op, &payload, |state| {
            let ask = state
                .asks
                .get_mut(id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.resolution.is_some()
                || ask.plan_feedback.is_some()
                || !ask.proposed_tickets.as_ref().is_some_and(Vec::is_empty)
                || !ask
                    .proposal_error
                    .as_deref()
                    .is_some_and(crate::ticket_proposal::is_missing_proposal)
                || !state.tickets.values().any(|ticket| {
                    ticket.project_id == ask.project_id && ticket.status != TicketStatus::Done
                })
            {
                return Err(Error::RunnerConflict);
            }
            let run_id = ask
                .run_id
                .clone()
                .ok_or_else(|| Error::Invalid("plan ask has no run".into()))?;
            let run = state
                .runs
                .get_mut(&run_id)
                .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
            if run.generation != expected_generation
                || run.state != RunState::Waiting
                || run.project_id != ask.project_id
                || run.ticket_id.is_some()
            {
                return Err(Error::RunnerConflict);
            }
            ask.proposed_tickets = None;
            ask.proposal_error = None;
            ask.category = Some("existingTickets".into());
            run.generation = run
                .generation
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            Ok(ask.project_id.clone())
        })
    }
    pub fn revise_plan_proposal(
        &mut self,
        op: &str,
        id: &str,
        expected_generation: u64,
        expected_turn: Option<String>,
        expected_feedback: Option<String>,
        turn: String,
        tickets: Option<Vec<crate::ticket_proposal::ProposedTicket>>,
        error: Option<String>,
    ) -> Result<()> {
        let payload = (
            "revise_plan_proposal",
            id,
            expected_generation,
            &expected_turn,
            &expected_feedback,
            &turn,
            &tickets,
            &error,
        );
        self.change(op, &payload, |state| {
            if turn.is_empty() || tickets.is_some() == error.is_some() {
                return Err(Error::Invalid("invalid proposal revision".into()));
            }
            if let Some(tickets) = &tickets {
                crate::ticket_proposal::validate_ticket_proposal(tickets)
                    .map_err(Error::Invalid)?;
            }
            let ask = state
                .asks
                .get_mut(id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.resolution.is_some()
                || (ask.proposed_tickets.is_none() && ask.category.as_deref() != Some("existingTickets"))
                || ask.proposal_turn_id != expected_turn
                || ask
                    .plan_feedback
                    .as_ref()
                    .map(|feedback| feedback.id.clone())
                    != expected_feedback
            {
                return Err(Error::RunnerConflict);
            }
            let run_id = ask
                .run_id
                .clone()
                .ok_or_else(|| Error::Invalid("plan ask has no run".into()))?;
            let project_id = ask.project_id.clone();
            let run = state
                .runs
                .get_mut(&run_id)
                .ok_or_else(|| Error::Invalid("ask run not found".into()))?;
            if run.generation != expected_generation || run.state != RunState::Waiting || run.project_id != project_id || run.ticket_id.is_some() {
                return Err(Error::RunnerConflict);
            }
            if let Some(tickets) = &tickets {
                ask.proposed_tickets = Some(tickets.clone());
            } else if ask.proposed_tickets.is_none() {
                ask.proposed_tickets = Some(vec![]);
            }
            ask.category = None;
            ask.proposal_turn_id = Some(turn.clone());
            ask.proposal_error = error.clone();
            ask.plan_feedback = None;
            run.generation = run
                .generation
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?;
            Ok(project_id)
        })
    }
    pub fn append_event(&mut self, op: &str, event: Event) -> Result<()> {
        let payload = ("append_event", &event);
        self.change(op, &payload, |s| {
            if event
                .project_id
                .as_ref()
                .is_some_and(|id| !s.projects.contains_key(id))
                || s.events.contains_key(&event.id)
            {
                return Err(Error::Invalid("invalid or duplicate event".into()));
            }
            s.events.insert(event.id.clone(), event.clone());
            Ok(event.project_id.clone().unwrap_or_default())
        })
    }
    pub fn add_dependency(&mut self, op: &str, dependency: TicketDependency) -> Result<()> {
        let payload = ("add_dependency", &dependency);
        self.change(op, &payload, |s| {
            let ticket = s
                .tickets
                .get(&dependency.ticket_id)
                .ok_or_else(|| Error::Invalid("ticket not found".into()))?;
            if dependency.ticket_id == dependency.depends_on_ticket_id
                || s.tickets
                    .get(&dependency.depends_on_ticket_id)
                    .is_none_or(|t| t.project_id != ticket.project_id)
                || s.dependencies.contains(&dependency)
            {
                return Err(Error::Invalid("invalid or duplicate dependency".into()));
            }
            let id = ticket.project_id.clone();
            s.dependencies.push_back(dependency.clone());
            Ok(id)
        })
    }
    pub fn put_evidence(&mut self, op: &str, evidence: Evidence) -> Result<()> {
        let payload = ("put_evidence", &evidence);
        self.change(op, &payload, |s| {
            if !s.projects.contains_key(&evidence.project_id)
                || s.evidence
                    .get(&evidence.id)
                    .is_some_and(|e| e.project_id != evidence.project_id)
            {
                return Err(Error::Invalid("invalid evidence project".into()));
            }
            s.evidence.insert(evidence.id.clone(), evidence.clone());
            Ok(evidence.project_id.clone())
        })
    }
    pub fn add_workflow_version(
        &mut self,
        op: &str,
        project_id: &str,
        version: WorkflowVersion,
    ) -> Result<()> {
        let payload = ("add_workflow_version", project_id, &version);
        self.change(op, &payload, |s| {
            let project = s
                .projects
                .get(project_id)
                .ok_or_else(|| Error::Invalid("project not found".into()))?;
            if version.workflow_id != project.workflow_id
                || s.versions.contains_key(&version.id)
                || !mast_workflow::validate(&version.definition).is_empty()
            {
                return Err(Error::Invalid(
                    "invalid or duplicate workflow version".into(),
                ));
            }
            s.workflow_selections.insert(
                project_id.into(),
                WorkflowSelection {
                    version_id: version.id.clone(),
                    overrides: Vec::new(),
                    effective_version_id: version.id.clone(),
                },
            );
            s.versions.insert(version.id.clone(), version.clone());
            Ok(project_id.into())
        })
    }
    pub fn set_workflow_archived(&mut self, op: &str, id: &str, archived: bool, version: bool) -> Result<()> {
        self.change(op, &("set_workflow_archived", id, archived, version), |state| {
            if if version { !state.versions.contains_key(id) } else { !state.workflows.contains_key(id) } {
                return Err(Error::Invalid("Workflow or version not found.".into()));
            }
            let set = if version { &mut state.archived_workflow_versions } else { &mut state.archived_workflows };
            if archived { set.insert(id.into()); } else { set.remove(id); }
            Ok(String::new())
        })
    }
    pub fn delete_workflow(&mut self, op: &str, id: &str, version: bool) -> Result<()> {
        self.change(op, &("delete_workflow", id, version), |state| {
            let (workflow_id, name) = if version {
                let item = state.versions.get(id).ok_or_else(|| Error::Invalid("Workflow version not found.".into()))?;
                (item.workflow_id.clone(), format!("{} ({})", state.workflows.get(&item.workflow_id).map(|w| w.name.as_str()).unwrap_or("Workflow"), id))
            } else {
                let item = state.workflows.get(id).ok_or_else(|| Error::Invalid("Workflow not found.".into()))?;
                (id.to_owned(), item.name.clone())
            };
            let deleted = if version { &state.deleted_workflow_versions } else { &state.deleted_workflows };
            if deleted.contains_key(id) { return Err(Error::Invalid("A deleted record with this id already exists.".into())); }
            for project in state.projects.values() {
                if project.workflow_id != workflow_id || state.unattached_projects.contains(&project.id) { continue; }
                let selection = state.workflow_selections.get(&project.id);
                if !version || selection.is_some_and(|s| s.version_id == id || s.effective_version_id == id)
                    || (selection.is_none() && state.active_versions.get(&workflow_id).is_some_and(|v| v == id)) {
                    return Err(Error::Invalid(format!("Used by project: {}", project.name)));
                }
            }
            for run in state.runs.values() {
                if (version && run.workflow_version_id == id) || (!version && state.versions.get(&run.workflow_version_id).is_some_and(|v| v.workflow_id == workflow_id)) {
                    return Err(Error::Invalid(format!("Used by run: {}", run.title)));
                }
            }
            let before = serde_json::to_value(&*state)?;
            if version {
                state.versions.remove(id);
                state.archived_workflow_versions.remove(id);
                if state.active_versions.get(&workflow_id).is_some_and(|v| v == id) { state.active_versions.remove(&workflow_id); }
            } else {
                let ids: std::collections::BTreeSet<_> = state.versions.values().filter(|v| v.workflow_id == id).map(|v| v.id.clone()).collect();
                state.workflows.remove(id);
                state.versions.remove_where(|v| v.workflow_id == id);
                state.active_versions.remove(id);
                state.archived_workflows.remove(id);
                state.archived_workflow_versions.retain(|v| !ids.contains(v));
            }
            let after = serde_json::to_value(&*state)?;
            let removed = removed_values(&before, &after)?.ok_or_else(|| Error::Invalid("Nothing was deleted".into()))?;
            let deleted = DeletedProject { name, deleted_at: chrono::Utc::now().to_rfc3339(), removed };
            if version { state.deleted_workflow_versions.insert(id.into(), deleted); } else { state.deleted_workflows.insert(id.into(), deleted); }
            Ok(String::new())
        })
    }
    pub fn restore_workflow(&mut self, op: &str, id: &str, version: bool) -> Result<()> {
        self.change(op, &("restore_workflow", id, version), |state| {
            let deleted = if version { state.deleted_workflow_versions.get(id) } else { state.deleted_workflows.get(id) }
                .cloned().ok_or_else(|| Error::Invalid("Deleted workflow not found.".into()))?;
            let mut value = serde_json::to_value(&*state)?;
            restore_values(&mut value, &deleted.removed)?;
            let mut restored: State = serde_json::from_value(value)?;
            if version {
                restored.deleted_workflow_versions.remove(id);
                let workflow_id = &restored.versions.get(id).ok_or_else(|| Error::Invalid("Version not found.".into()))?.workflow_id;
                if !restored.workflows.contains_key(workflow_id) { return Err(Error::Invalid("Restore the workflow first.".into())); }
            } else { restored.deleted_workflows.remove(id); }
            *state = restored;
            Ok(String::new())
        })
    }
    pub fn workflow_library(&self) -> Result<WorkflowLibrary> {
        let hub = self.hub.lock().unwrap();
        // Version IDs may be random UUIDs. Operation receipts preserve the
        // creation order even for stores written before version ordering existed.
        let mut order = std::collections::HashMap::<String, usize>::new();
        let mut query = self.db.prepare(r#"SELECT command FROM operations WHERE command LIKE '["save_workflow_version",%' OR command LIKE '["create_workflow",%' OR command LIKE '["seed_workflow_if_empty",%' OR command LIKE '["create_project",%' OR command LIKE '["apply_project_import",%' ORDER BY rowid"#)?;
        let commands = query.query_map([], |row| row.get::<_, String>(0))?;
        for command in commands {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&command?) else { continue };
            let Some(parts) = value.as_array() else { continue };
            let version = match parts.first().and_then(|v| v.as_str()) {
                Some("save_workflow_version") => parts.get(1),
                Some("create_workflow" | "seed_workflow_if_empty") => parts.get(2),
                Some("create_project") => parts.get(3),
                Some("apply_project_import") => parts.get(1).and_then(|v| v.get("version")),
                _ => None,
            };
            if let Some(id) = version.and_then(|v| v.get("id")).and_then(|v| v.as_str()) {
                let next = order.len();
                order.entry(id.to_owned()).or_insert(next);
            }
        }
        let mut versions: Vec<_> = hub.state.versions.values()
            .filter(|version| !hub.state.internal_versions.contains(&version.id)
                && !hub.state.import_placeholders.contains(&version.workflow_id))
            .cloned().collect();
        versions.sort_by_key(|version| order.get(&version.id).map_or((0, 0), |position| (1, *position)));
        Ok(WorkflowLibrary {
            archived_workflows: hub.state.archived_workflows.iter().cloned().collect(),
            archived_versions: hub.state.archived_workflow_versions.iter().cloned().collect(),
            workflows: hub
                .state
                .workflows
                .values()
                .filter(|workflow| !hub.state.import_placeholders.contains(&workflow.id))
                .cloned()
                .collect(),
            versions,
        })
    }
    pub fn project_workflow(&self, project_id: &str) -> Result<Option<ProjectWorkflow>> {
        self.hub.lock().unwrap().state.project_workflow(project_id)
    }
    pub fn create_workflow(
        &mut self,
        operation_id: &str,
        workflow: Workflow,
        version: WorkflowVersion,
    ) -> Result<()> {
        let payload = ("create_workflow", &workflow, &version);
        self.change(operation_id, &payload, |state| {
            if workflow.id.is_empty()
                || version.id.is_empty()
                || version.workflow_id != workflow.id
                || state.workflows.contains_key(&workflow.id)
                || state.versions.contains_key(&version.id)
            {
                return Err(Error::Invalid("invalid or duplicate workflow".into()));
            }
            State::validate_definition(&version.definition)?;
            state
                .workflows
                .insert(workflow.id.clone(), workflow.clone());
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    /// Seed a preset only if no workflow exists, in the same transaction.
    pub fn seed_workflow_if_empty(
        &mut self,
        operation_id: &str,
        workflow: Workflow,
        version: WorkflowVersion,
    ) -> Result<()> {
        let payload = ("seed_workflow_if_empty", &workflow, &version);
        self.change(operation_id, &payload, |state| {
            if state
                .workflows
                .keys()
                .any(|id| !state.import_placeholders.contains(id))
            {
                return Err(Error::NoChange);
            }
            if workflow.id.is_empty()
                || version.id.is_empty()
                || version.workflow_id != workflow.id
                || state.versions.contains_key(&version.id)
                || state.workflows.contains_key(&workflow.id)
            {
                return Err(Error::Invalid("invalid or duplicate workflow".into()));
            }
            State::validate_definition(&version.definition)?;
            state
                .workflows
                .insert(workflow.id.clone(), workflow.clone());
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    pub fn save_workflow_version(
        &mut self,
        operation_id: &str,
        version: WorkflowVersion,
    ) -> Result<()> {
        let payload = ("save_workflow_version", &version);
        self.change(operation_id, &payload, |state| {
            if version.id.is_empty()
                || !state.workflows.contains_key(&version.workflow_id)
                || state.import_placeholders.contains(&version.workflow_id)
                || state.versions.contains_key(&version.id)
            {
                return Err(Error::Invalid(
                    "invalid or duplicate workflow version".into(),
                ));
            }
            State::validate_definition(&version.definition)?;
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    /// Upgrade only the untouched, originally seeded Cofactr preset.
    pub fn upgrade_seeded_cofactr(&mut self) -> Result<()> {
        self.upgrade_seeded_cofactr_v2()?;
        self.upgrade_seeded_cofactr_v3()?;
        self.upgrade_seeded_cofactr_v4()
    }
    fn upgrade_seeded_cofactr_v2(&mut self) -> Result<()> {
        const WORKFLOW_ID: &str = "cofactr-project";
        const INITIAL_ID: &str = "cofactr-project-initial";
        const OPERATION_ID: &str = "upgrade-seeded-cofactr-v2";
        let done: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM operations WHERE id=?1)",
            [OPERATION_ID],
            |row| row.get(0),
        )?;
        if done {
            return Ok(());
        }
        let seed: Option<String> = self
            .db
            .query_row(
                "SELECT command FROM operations WHERE id=?1",
                ["seed-cofactr-workflow"],
                |row| row.get(0),
            )
            .optional()?;
        let Some(seed) = seed else {
            return Ok(());
        };
        let legacy =
            mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v1.json"))
                .map_err(|problem| Error::Invalid(problem.message))?;
        let expected_workflow = Workflow {
            id: WORKFLOW_ID.into(),
            name: "Cofactr project".into(),
        };
        let expected_initial = WorkflowVersion {
            id: INITIAL_ID.into(),
            workflow_id: WORKFLOW_ID.into(),
            definition: legacy,
            layout: None,
        };
        let seeded: Result<(String, Workflow, WorkflowVersion)> =
            serde_json::from_str(&seed).map_err(Into::into);
        let Ok((command, workflow, initial)) = seeded else {
            return Ok(());
        };
        if command != "seed_workflow_if_empty"
            || workflow != expected_workflow
            || initial != expected_initial
        {
            return Ok(());
        }
        let definition =
            mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v2.json"))
                .map_err(|problem| Error::Invalid(problem.message))?;
        let version = WorkflowVersion {
            id: "cofactr-project-v2".into(),
            workflow_id: WORKFLOW_ID.into(),
            definition,
            layout: None,
        };
        let payload = ("save_workflow_version", &version);
        self.change(OPERATION_ID, &payload, |state| {
            if state.workflows.get(WORKFLOW_ID) != Some(&expected_workflow)
                || state.versions.get(INITIAL_ID) != Some(&expected_initial)
                || state
                    .versions
                    .values()
                    .filter(|v| v.workflow_id == WORKFLOW_ID)
                    .count()
                    != 1
                || state.versions.contains_key(&version.id)
            {
                return Err(Error::NoChange);
            }
            State::validate_definition(&version.definition)?;
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    fn upgrade_seeded_cofactr_v3(&mut self) -> Result<()> {
        let old =
            mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v2.json"))
                .map_err(|problem| Error::Invalid(problem.message))?;
        let definition = mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v3.json"))
            .map_err(|problem| Error::Invalid(problem.message))?;
        let version = WorkflowVersion {
            id: "cofactr-project-v3".into(),
            workflow_id: "cofactr-project".into(),
            definition,
            layout: None,
        };
        let payload = ("save_workflow_version", &version);
        self.change("upgrade-seeded-cofactr-v3", &payload, |state| {
            let untouched = state
                .versions
                .get("cofactr-project-v2")
                .is_some_and(|old_version| {
                    old_version.workflow_id == "cofactr-project"
                        && old_version.definition == old
                        && old_version.layout.is_none()
                });
            if !untouched
                || state
                    .versions
                    .values()
                    .filter(|entry| entry.workflow_id == "cofactr-project")
                    .count()
                    != 2
                || state.versions.contains_key(&version.id)
            {
                return Err(Error::NoChange);
            }
            State::validate_definition(&version.definition)?;
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    fn upgrade_seeded_cofactr_v4(&mut self) -> Result<()> {
        let previous =
            mast_workflow::parse_definition(include_str!("../fixtures/cofactr-project-v3.json"))
                .map_err(|problem| Error::Invalid(problem.message))?;
        let definition = mast_workflow::parse_definition(crate::workflows::storage::COFACTR_PRESET)
            .map_err(|problem| Error::Invalid(problem.message))?;
        let version = WorkflowVersion {
            id: "cofactr-project-v4".into(),
            workflow_id: "cofactr-project".into(),
            definition,
            layout: None,
        };
        let payload = ("save_workflow_version", &version);
        self.change("upgrade-seeded-cofactr-v4", &payload, |state| {
            let untouched = state.versions.get("cofactr-project-v3").is_some_and(|old| {
                old.workflow_id == "cofactr-project"
                    && old.definition == previous
                    && old.layout.is_none()
            });
            if !untouched
                || state
                    .versions
                    .values()
                    .filter(|entry| entry.workflow_id == "cofactr-project")
                    .count()
                    != 3
                || state.versions.contains_key(&version.id)
            {
                return Err(Error::NoChange);
            }
            State::validate_definition(&version.definition)?;
            state.versions.insert(version.id.clone(), version.clone());
            Ok(String::new())
        })
    }
    pub fn preview_project_workflow(
        &self,
        project_id: &str,
        version_id: &str,
        overrides: Vec<mast_workflow::PatchOperation>,
    ) -> Result<WorkflowUpgradePreview> {
        self.hub
            .lock()
            .unwrap()
            .state
            .preview_workflow(project_id, version_id, &overrides)
    }
    pub fn set_project_workflow(
        &mut self,
        operation_id: &str,
        project_id: &str,
        expected_effective_version_id: Option<&str>,
        version_id: &str,
        overrides: Vec<mast_workflow::PatchOperation>,
        effective_version_id: &str,
    ) -> Result<()> {
        let payload = (
            "set_project_workflow",
            project_id,
            expected_effective_version_id,
            version_id,
            &overrides,
            effective_version_id,
        );
        self.change(operation_id, &payload, |state| {
            let preview = state.preview_workflow(project_id, version_id, &overrides)?;
            if preview
                .current
                .as_ref()
                .map(|current| current.effective_version_id.as_str())
                != expected_effective_version_id
            {
                return Err(Error::Invalid(
                    "workflow selection changed; preview again".into(),
                ));
            }
            if overrides.is_empty() {
                if effective_version_id != version_id {
                    return Err(Error::Invalid(
                        "empty overrides must select the shared version".into(),
                    ));
                }
            } else {
                if effective_version_id.is_empty()
                    || state.versions.contains_key(effective_version_id)
                {
                    return Err(Error::Invalid(
                        "effective workflow version id is empty or already used".into(),
                    ));
                }
                state.versions.insert(
                    effective_version_id.into(),
                    WorkflowVersion {
                        id: effective_version_id.into(),
                        workflow_id: preview.proposed.workflow_id.clone(),
                        definition: preview.proposed.effective_definition.clone(),
                        layout: preview.proposed.layout.clone(),
                    },
                );
                state.internal_versions.insert(effective_version_id.into());
            }
            state.projects.get_mut(project_id).unwrap().workflow_id = preview.proposed.workflow_id;
            state.unattached_projects.remove(project_id);
            state.workflow_selections.insert(
                project_id.into(),
                WorkflowSelection {
                    version_id: version_id.into(),
                    overrides: overrides.clone(),
                    effective_version_id: effective_version_id.into(),
                },
            );
            Ok(project_id.into())
        })
    }
    pub fn record_review_post(&mut self, op: &str, review_id: &str, post: ReviewPost, sent_drafts: &[String]) -> Result<()> {
        self.change(op, &("record_review_post", review_id, &post, sent_drafts), |state| {
            let review = state.reviews.get_mut(review_id).ok_or_else(|| Error::Invalid("Review not found".into()))?;
            review.post = Some(post.clone());
            review.drafts.retain(|draft| !sent_drafts.contains(&draft.id));
            Ok(review.project_id.clone())
        })
    }
    pub fn put_review(&mut self, op: &str, review: Review) -> Result<()> {
        let payload = ("put_review", &review);
        self.change(op, &payload, |s| {
            if !s.projects.contains_key(&review.project_id)
                || s.reviews
                    .get(&review.id)
                    .is_some_and(|r| r.project_id != review.project_id)
            {
                return Err(Error::Invalid("invalid review project".into()));
            }
            s.reviews.insert(review.id.clone(), review.clone());
            Ok(review.project_id.clone())
        })
    }
}
impl State {
    fn validate_definition(definition: &mast_workflow::Definition) -> Result<()> {
        let problems = mast_workflow::validate(definition);
        if problems.is_empty() {
            Ok(())
        } else {
            Err(Error::Invalid(format!("invalid workflow: {problems:?}")))
        }
    }
    fn selected_version_id<'a>(&'a self, project: &'a Project) -> Option<&'a str> {
        if self.unattached_projects.contains(&project.id) {
            return None;
        }
        self.workflow_selections
            .get(&project.id)
            .map(|selection| selection.effective_version_id.as_str())
            .or_else(|| {
                self.active_versions
                    .get(&project.workflow_id)
                    .map(String::as_str)
            })
    }
    fn project_workflow(&self, project_id: &str) -> Result<Option<ProjectWorkflow>> {
        let project = self
            .projects
            .get(project_id)
            .ok_or_else(|| Error::Invalid("project not found".into()))?;
        let selection = self.workflow_selections.get(project_id);
        let Some(effective_id) = self.selected_version_id(project) else {
            return Ok(None);
        };
        let effective = self
            .versions
            .get(effective_id)
            .ok_or_else(|| Error::Invalid("selected workflow version not found".into()))?;
        let version_id = selection.map_or(effective_id, |selection| selection.version_id.as_str());
        Ok(Some(ProjectWorkflow {
            project_id: project_id.into(),
            workflow_id: effective.workflow_id.clone(),
            version_id: version_id.into(),
            overrides: selection.map_or_else(Vec::new, |selection| selection.overrides.clone()),
            effective_version_id: effective_id.into(),
            effective_definition: effective.definition.clone(),
            layout: effective.layout.clone(),
        }))
    }
    fn preview_workflow(
        &self,
        project_id: &str,
        version_id: &str,
        overrides: &[mast_workflow::PatchOperation],
    ) -> Result<WorkflowUpgradePreview> {
        use sha2::{Digest, Sha256};
        let current = self.project_workflow(project_id)?;
        let version = self
            .versions
            .get(version_id)
            .filter(|version| {
                !self.internal_versions.contains(&version.id)
                    && !self.import_placeholders.contains(&version.workflow_id)
            })
            .ok_or_else(|| Error::Invalid("shared workflow version not found".into()))?;
        if !self.workflows.contains_key(&version.workflow_id) {
            return Err(Error::Invalid("workflow not found".into()));
        }
        let definition = if overrides.is_empty() {
            version.definition.clone()
        } else {
            mast_workflow::apply_patch(&version.definition, overrides).map_err(
                |error| match error {
                    mast_workflow::PatchError::Validation(problems) => {
                        Error::Invalid(format!("invalid workflow overrides: {problems:?}"))
                    }
                    other => Error::Invalid(format!("invalid workflow overrides: {other}")),
                },
            )?
        };
        Self::validate_definition(&definition)?;
        let effective_version_id = if overrides.is_empty() {
            version_id.to_owned()
        } else {
            let hash = Sha256::digest(serde_json::to_vec(&(project_id, version_id, overrides))?);
            format!("effective-{:x}", hash)[..42].to_owned()
        };
        let pinned_runs: Vec<_> = self
            .runs
            .values()
            .filter(|run| {
                run.project_id == project_id
                    && matches!(
                        run.state,
                        RunState::Queued | RunState::Running | RunState::Waiting
                    )
            })
            .map(|run| WorkflowPinnedRun {
                run_id: run.id.clone(),
                ticket_id: run.ticket_id.clone(),
                workflow_version_id: run.workflow_version_id.clone(),
                state: run.state,
            })
            .collect();
        let pinned_tickets: std::collections::HashSet<_> = pinned_runs
            .iter()
            .filter_map(|run| run.ticket_id.as_deref())
            .collect();
        let affected_tickets = self
            .tickets
            .values()
            .filter(|ticket| {
                ticket.project_id == project_id && !pinned_tickets.contains(ticket.id.as_str())
            })
            .cloned()
            .collect();
        let proposed = ProjectWorkflow {
            project_id: project_id.into(),
            workflow_id: version.workflow_id.clone(),
            version_id: version.id.clone(),
            overrides: overrides.to_vec(),
            effective_version_id,
            effective_definition: definition,
            layout: version.layout.clone(),
        };
        Ok(WorkflowUpgradePreview {
            project_id: project_id.into(),
            current,
            proposed,
            pinned_runs,
            affected_tickets,
        })
    }
    fn import_snapshot(
        &self,
        project_id: &str,
        workflow_id: &str,
        version_id: &str,
        ticket_ids: &std::collections::BTreeSet<String>,
    ) -> ImportSnapshot {
        ImportSnapshot {
            project: self.projects.get(project_id).cloned(),
            workflow: self.workflows.get(workflow_id).cloned(),
            version: self.versions.get(version_id).cloned(),
            active_version: self.active_versions.get(workflow_id).cloned(),
            selection: self.workflow_selections.get(project_id).map(|selection| {
                serde_json::to_string(selection).expect("workflow selection is serializable")
            }),
            unattached: self.unattached_projects.contains(project_id),
            placeholder: self.import_placeholders.contains(workflow_id),
            tickets: ticket_ids
                .iter()
                .map(|id| (id.clone(), self.tickets.get(id).cloned()))
                .collect(),
            dependencies: self
                .dependencies
                .iter()
                .filter(|dependency| ticket_ids.contains(&dependency.ticket_id))
                .cloned()
                .collect(),
        }
    }
    fn apply_import(&mut self, plan: &ImportPlan) -> Result<String> {
        use std::collections::{BTreeMap, BTreeSet};
        let project_id = &plan.project.id;
        let workflow_id = &plan.workflow.id;
        let version_id = &plan.version.id;
        if project_id.is_empty()
            || workflow_id.is_empty()
            || version_id.is_empty()
            || plan.project.workflow_id != *workflow_id
            || plan.version.workflow_id != *workflow_id
            || self
                .workflow_selections
                .get(project_id)
                .is_some_and(|selection| selection.effective_version_id != *version_id)
            || !mast_workflow::validate(&plan.version.definition).is_empty()
            || self
                .projects
                .get(project_id)
                .is_some_and(|project| project.workflow_id != *workflow_id)
            || self
                .workflows
                .get(workflow_id)
                .is_some_and(|workflow| workflow != &plan.workflow)
            || self
                .versions
                .get(version_id)
                .is_some_and(|version| version != &plan.version)
            || self
                .projects
                .values()
                .any(|project| project.id != *project_id && project.workflow_id == *workflow_id)
        {
            return Err(Error::Invalid(
                "invalid or conflicting import project workflow".into(),
            ));
        }
        let mut sources = BTreeSet::new();
        let mut ids = BTreeSet::new();
        let mut mapping = BTreeMap::new();
        for ticket in &plan.tickets {
            let source = ticket
                .source
                .as_ref()
                .ok_or_else(|| Error::Invalid("imported ticket requires a source".into()))?;
            if source.id.is_empty()
                || ticket.id.is_empty()
                || ticket.project_id != *project_id
                || !sources.insert(source.id.clone())
                || !ids.insert(ticket.id.clone())
            {
                return Err(Error::Invalid(
                    "invalid or duplicate imported ticket".into(),
                ));
            }
            let matches: Vec<_> = self
                .tickets
                .values()
                .filter(|existing| {
                    existing.project_id == *project_id && existing.source.as_ref() == Some(source)
                })
                .collect();
            if matches.len() > 1 {
                return Err(Error::Invalid("duplicate stored ticket source".into()));
            }
            let local_id = matches
                .first()
                .map_or_else(|| ticket.id.clone(), |existing| existing.id.clone());
            if self
                .tickets
                .get(&ticket.id)
                .is_some_and(|existing| existing.id != local_id)
            {
                return Err(Error::Invalid(
                    "import ticket id already belongs to another record".into(),
                ));
            }
            mapping.insert(ticket.id.clone(), local_id);
        }
        let affected: BTreeSet<_> = mapping.values().cloned().collect();
        if affected.len() != mapping.len() {
            return Err(Error::Invalid("duplicate import destination".into()));
        }
        let before = self.import_snapshot(project_id, workflow_id, version_id, &affected);
        let mut imported = BTreeMap::new();
        for ticket in &plan.tickets {
            let mut ticket = ticket.clone();
            ticket.id = mapping[&ticket.id].clone();
            if let Some(previous) = self.tickets.get(&ticket.id) {
                ticket.hold = previous.hold.clone();
                ticket.chat_config = previous.chat_config.clone();
            }
            imported.insert(ticket.id.clone(), ticket);
        }
        let mut dependencies = Vec::new();
        for dependency in &plan.dependencies {
            let from = mapping
                .get(&dependency.ticket_id)
                .ok_or_else(|| {
                    Error::Invalid("dependency must belong to an imported ticket".into())
                })?
                .clone();
            let to = mapping
                .get(&dependency.depends_on_ticket_id)
                .cloned()
                .unwrap_or_else(|| dependency.depends_on_ticket_id.clone());
            if from == to
                || (!imported.contains_key(&to)
                    && self
                        .tickets
                        .get(&to)
                        .is_none_or(|ticket| ticket.project_id != *project_id))
            {
                return Err(Error::Invalid("invalid import dependency".into()));
            }
            let dependency = TicketDependency {
                ticket_id: from,
                depends_on_ticket_id: to,
            };
            if dependencies.contains(&dependency) {
                return Err(Error::Invalid("duplicate import dependency".into()));
            }
            dependencies.push(dependency);
        }
        let mut current_dependencies = before.dependencies.clone();
        let mut proposed_dependencies = dependencies.clone();
        current_dependencies.sort_by(|a, b| {
            (&a.ticket_id, &a.depends_on_ticket_id).cmp(&(&b.ticket_id, &b.depends_on_ticket_id))
        });
        proposed_dependencies.sort_by(|a, b| {
            (&a.ticket_id, &a.depends_on_ticket_id).cmp(&(&b.ticket_id, &b.depends_on_ticket_id))
        });
        if self.imports.contains_key(project_id)
            && before.project.as_ref() == Some(&plan.project)
            && before.workflow.as_ref() == Some(&plan.workflow)
            && before.version.as_ref() == Some(&plan.version)
            && before.active_version.as_ref() == Some(version_id)
            && imported
                .iter()
                .all(|(id, ticket)| before.tickets.get(id) == Some(&Some(ticket.clone())))
            && current_dependencies == proposed_dependencies
        {
            return Err(Error::NoChange);
        }
        if before.project.is_none() {
            self.unattached_projects.insert(project_id.clone());
            self.import_placeholders.insert(workflow_id.clone());
        }
        self.projects
            .insert(project_id.clone(), plan.project.clone());
        self.workflows
            .insert(workflow_id.clone(), plan.workflow.clone());
        self.versions
            .insert(version_id.clone(), plan.version.clone());
        self.active_versions
            .insert(workflow_id.clone(), version_id.clone());
        self.tickets.extend(imported);
        self.dependencies
            .retain(|dependency| !affected.contains(&dependency.ticket_id));
        self.dependencies.extend(dependencies);
        let after = self.import_snapshot(project_id, workflow_id, version_id, &affected);
        self.imports.insert(
            project_id.clone(),
            ImportReceipt {
                workflow_id: workflow_id.clone(),
                version_id: version_id.clone(),
                before,
                after,
            },
        );
        Ok(project_id.clone())
    }
    fn undo_import(&mut self, project_id: &str) -> Result<String> {
        use std::collections::BTreeSet;
        let receipt = self
            .imports
            .get(project_id)
            .cloned()
            .ok_or_else(|| Error::Invalid("project has no import to undo".into()))?;
        let affected: BTreeSet<_> = receipt.after.tickets.keys().cloned().collect();
        if self.import_snapshot(
            project_id,
            &receipt.workflow_id,
            &receipt.version_id,
            &affected,
        ) != receipt.after
        {
            return Err(Error::Invalid(
                "imported records changed since import; undo refused".into(),
            ));
        }
        if self.runs.values().any(|run| {
            run.ticket_id
                .as_ref()
                .is_some_and(|id| affected.contains(id))
        }) || self.chats.values().any(|chat| {
            chat.ticket_id
                .as_ref()
                .is_some_and(|id| affected.contains(id))
        }) || self.asks.values().any(|ask| {
            ask.ticket_id
                .as_ref()
                .is_some_and(|id| affected.contains(id))
        }) {
            return Err(Error::Invalid(
                "imported tickets have runs, chats or asks; undo refused".into(),
            ));
        }
        if receipt.before.project.is_none()
            && (self
                .tickets
                .values()
                .any(|ticket| ticket.project_id == project_id && !affected.contains(&ticket.id))
                || self.runs.values().any(|run| run.project_id == project_id)
                || self
                    .chats
                    .values()
                    .any(|chat| chat.project_id.as_deref() == Some(project_id))
                || self.asks.values().any(|ask| ask.project_id == project_id)
                || self
                    .evidence
                    .values()
                    .any(|item| item.project_id == project_id)
                || self
                    .reviews
                    .values()
                    .any(|item| item.project_id == project_id)
                || self
                    .events
                    .values()
                    .any(|item| item.project_id.as_deref() == Some(project_id)))
        {
            return Err(Error::Invalid(
                "project contains other records; undo refused".into(),
            ));
        }
        if receipt.before.workflow.is_none()
            && self.versions.values().any(|version| {
                version.workflow_id == receipt.workflow_id && version.id != receipt.version_id
            })
        {
            return Err(Error::Invalid(
                "workflow has other versions; undo refused".into(),
            ));
        }
        if self.dependencies.iter().any(|dependency| {
            !affected.contains(&dependency.ticket_id)
                && affected.contains(&dependency.depends_on_ticket_id)
                && receipt
                    .before
                    .tickets
                    .get(&dependency.depends_on_ticket_id)
                    .is_some_and(Option::is_none)
        }) {
            return Err(Error::Invalid(
                "other tickets depend on imported tickets; undo refused".into(),
            ));
        }
        match receipt.before.project {
            Some(project) => {
                self.projects.insert(project_id.into(), project);
            }
            None => {
                self.projects.remove(project_id);
            }
        }
        match receipt.before.workflow {
            Some(workflow) => {
                self.workflows.insert(receipt.workflow_id.clone(), workflow);
            }
            None => {
                self.workflows.remove(&receipt.workflow_id);
            }
        }
        match receipt.before.version {
            Some(version) => {
                self.versions.insert(receipt.version_id.clone(), version);
            }
            None => {
                self.versions.remove(&receipt.version_id);
            }
        }
        match receipt.before.active_version {
            Some(id) => {
                self.active_versions.insert(receipt.workflow_id.clone(), id);
            }
            None => {
                self.active_versions.remove(&receipt.workflow_id);
            }
        }
        if receipt.before.unattached {
            self.unattached_projects.insert(project_id.into());
        } else {
            self.unattached_projects.remove(project_id);
        }
        if receipt.before.placeholder {
            self.import_placeholders.insert(receipt.workflow_id.clone());
        } else {
            self.import_placeholders.remove(&receipt.workflow_id);
        }
        match receipt.before.selection {
            Some(selection) => {
                self.workflow_selections
                    .insert(project_id.into(), serde_json::from_str(&selection)?);
            }
            None => {
                self.workflow_selections.remove(project_id);
            }
        }
        for (id, ticket) in receipt.before.tickets {
            match ticket {
                Some(ticket) => {
                    self.tickets.insert(id, ticket);
                }
                None => {
                    self.tickets.remove(&id);
                }
            }
        }
        self.dependencies
            .retain(|dependency| !affected.contains(&dependency.ticket_id));
        self.dependencies.extend(receipt.before.dependencies);
        self.imports.remove(project_id);
        Ok(project_id.into())
    }
    fn apply_runner_transition(
        &mut self,
        expected: u64,
        transition: &RunnerTransition,
        expire_ask: Option<&str>,
    ) -> Result<String> {
        let updated = &transition.run;
        let previous = self
            .runs
            .get(&updated.id)
            .ok_or_else(|| Error::Invalid("run not found".into()))?;
        if previous.generation != expected
            || previous.default_chat_config != updated.default_chat_config
            || previous
                .checkout
                .as_ref()
                .is_some_and(|checkout| updated.checkout.as_ref() != Some(checkout))
        {
            return Err(Error::RunnerConflict);
        }
        if updated.generation
            != expected
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("generation overflow".into()))?
            || updated.project_id != previous.project_id
            || updated.ticket_id != previous.ticket_id
            || updated.workflow_version_id != previous.workflow_version_id
            || updated.parent_run_id != previous.parent_run_id
            || updated.parent_execution_id != previous.parent_execution_id
            || updated.cwd != previous.cwd
            || matches!(
                previous.state,
                RunState::Done | RunState::Completed | RunState::Failed | RunState::Stopped
            )
        {
            return Err(Error::Invalid("invalid runner transition".into()));
        }
        let project_id = previous.project_id.clone();
        let mut execution_ids = std::collections::HashSet::new();
        for execution in &transition.executions {
            if self
                .executions
                .get(&execution.id)
                .and_then(|old| old.checkout_base.as_ref())
                .is_some_and(|base| execution.checkout_base.as_ref() != Some(base))
            {
                return Err(Error::RunnerConflict);
            }
            if execution.run_id != updated.id
                || execution.id.is_empty()
                || !execution_ids.insert(&execution.id)
                || self.executions.get(&execution.id).is_some_and(|old| {
                    old.run_id != execution.run_id
                        || old.node_id != execution.node_id
                        || old.visit != execution.visit
                })
            {
                return Err(Error::Invalid("invalid execution transition".into()));
            }
        }
        let mut ask_ids = std::collections::HashSet::new();
        for ask in &transition.asks {
            if ask.id.is_empty()
                || !ask_ids.insert(&ask.id)
                || ask.project_id != project_id
                || ask.run_id.as_deref() != Some(&updated.id)
                || ask.resolution.is_some()
                || self.asks.get(&ask.id).is_some_and(|old| {
                    old.project_id != ask.project_id
                        || old.run_id != ask.run_id
                        || old.ticket_id != ask.ticket_id
                        || old.node_id != ask.node_id
                })
            {
                return Err(Error::Invalid("invalid or duplicate runner ask".into()));
            }
        }
        let mut child_ids = std::collections::HashSet::new();
        for child in &transition.child_runs {
            if child.id.is_empty()
                || !child_ids.insert(&child.id)
                || self.runs.get(&child.id).is_some_and(|old| {
                    old.project_id != child.project_id
                        || old.ticket_id != child.ticket_id
                        || old.workflow_version_id != child.workflow_version_id
                        || old.parent_run_id != child.parent_run_id
                        || old.parent_execution_id != child.parent_execution_id
                        || old.default_chat_config != updated.default_chat_config
                })
                || child.parent_run_id.as_deref() != Some(&updated.id)
                || child.project_id != project_id
                || child.workflow_version_id != updated.workflow_version_id
                || child.generation != 0
                || child.checkout.is_some()
                || child
                    .default_chat_config
                    .as_ref()
                    .is_some_and(|config| Some(config) != updated.default_chat_config.as_ref())
                || child.ticket_id.as_ref().is_some_and(|id| {
                    self.tickets
                        .get(id)
                        .is_none_or(|ticket| ticket.project_id != project_id)
                })
            {
                return Err(Error::Invalid("invalid or duplicate child run".into()));
            }
        }
        let mut chat_ids = std::collections::HashSet::new();
        for chat in &transition.chats {
            let ticket_project = chat.ticket_id.as_ref().map(|id| {
                self.tickets
                    .get(id)
                    .map(|ticket| ticket.project_id.as_str())
            });
            if chat.id.is_empty()
                || !chat_ids.insert(&chat.id)
                || chat
                    .project_id
                    .as_deref()
                    .is_some_and(|id| id != project_id)
                || ticket_project.is_some_and(|project| project != Some(project_id.as_str()))
                || (chat.project_id.is_none() && chat.ticket_id.is_none())
                || self.chats.get(&chat.id).is_some_and(|old| {
                    old.project_id != chat.project_id
                        || old.ticket_id != chat.ticket_id
                        || (old.archived && !chat.archived)
                })
            {
                return Err(Error::Invalid("invalid or duplicate runner chat".into()));
            }
        }
        let mut ticket_ids = std::collections::HashSet::new();
        for ticket in &transition.tickets {
            let old = self
                .tickets
                .get(&ticket.id)
                .ok_or_else(|| Error::Invalid("transition ticket not found".into()))?;
            if !ticket_ids.insert(&ticket.id)
                || (updated.ticket_id.as_deref() != Some(&ticket.id)
                    && !(ticket.status == TicketStatus::Skipped
                        && ticket.skip_reason.is_some()
                        && transition.child_runs.iter().any(|child| child.ticket_id.as_deref() == Some(&ticket.id)
                            && child.parent_run_id.as_deref() == Some(&updated.id)
                            && child.state == RunState::Stopped)))
                || ticket.project_id != project_id
                || ticket.project_id != old.project_id
                || ticket.created_at != old.created_at
            {
                return Err(Error::Invalid("invalid transition ticket".into()));
            }
        }
        let mut review_ids = std::collections::HashSet::new();
        for review in &transition.reviews {
            if review.id.is_empty()
                || !review_ids.insert(&review.id)
                || review.project_id != project_id
                || review.ticket_id.as_ref().is_some_and(|id| {
                    self.tickets
                        .get(id)
                        .is_none_or(|ticket| ticket.project_id != project_id)
                })
                || self.reviews.get(&review.id).is_some_and(|old| {
                    old.project_id != review.project_id || old.ticket_id != review.ticket_id
                })
            {
                return Err(Error::Invalid("invalid or duplicate runner review".into()));
            }
        }
        let mut evidence_ids = std::collections::HashSet::new();
        for evidence in &transition.evidence {
            if evidence.id.is_empty()
                || !evidence_ids.insert(&evidence.id)
                || evidence.project_id != project_id
                || evidence.ticket_id.as_ref().is_some_and(|id| {
                    self.tickets
                        .get(id)
                        .is_none_or(|ticket| ticket.project_id != project_id)
                })
                || self.evidence.get(&evidence.id).is_some_and(|old| {
                    old.project_id != evidence.project_id || old.ticket_id != evidence.ticket_id
                })
            {
                return Err(Error::Invalid(
                    "invalid or duplicate runner evidence".into(),
                ));
            }
        }
        if let Some(ask_id) = expire_ask {
            let ask = self
                .asks
                .get_mut(ask_id)
                .ok_or_else(|| Error::Invalid("ask not found".into()))?;
            if ask.run_id.as_deref() != Some(&updated.id) || ask.resolution.is_some() {
                return Err(Error::RunnerConflict);
            }
            let outcome = ask
                .node_id
                .as_ref()
                .and_then(|node| {
                    self.versions
                        .get(&updated.workflow_version_id)?
                        .definition
                        .nodes
                        .get(node)?
                        .timeout
                        .as_ref()
                        .map(|timeout| timeout.outcome.clone())
                })
                .unwrap_or_else(|| "timeout".into());
            ask.resolution = Some(AskResolution {
                key: outcome,
                label: "Timed out".into(),
                by: "system".into(),
            });
        }
        self.runs.insert(updated.id.clone(), updated.clone());
        for execution in &transition.executions {
            self.executions
                .insert(execution.id.clone(), execution.clone());
        }
        for ask in &transition.asks {
            if !self.asks.contains_key(&ask.id) {
                self.asks.insert(ask.id.clone(), ask.clone());
            }
        }
        for child in &transition.child_runs {
            if !self.runs.contains_key(&child.id) {
                let mut stored_child = child.clone();
                stored_child.default_chat_config = updated.default_chat_config.clone();
                self.runs.insert(child.id.clone(), stored_child);
            }
        }
        for ticket in &transition.tickets {
            let mut updated = ticket.clone();
            updated.hold = self
                .tickets
                .get(&ticket.id)
                .and_then(|existing| existing.hold.clone());
            updated.chat_config = self
                .tickets
                .get(&ticket.id)
                .and_then(|existing| existing.chat_config.clone());
            self.tickets.insert(ticket.id.clone(), updated);
        }
        for chat in &transition.chats {
            if self.deleted_chats.contains_key(&chat.id) || self.suppressed_chats.contains(&chat.id) { continue; }
            let mut stored = chat.clone();
            if let Some(name) = self.chat_names.get(&chat.id) { stored.name = name.clone(); }
            self.chats.insert(chat.id.clone(), stored);
        }
        for review in &transition.reviews {
            let mut updated = review.clone();
            if let Some(old) = self.reviews.get(&review.id) {
                updated.drafts = old.drafts.clone();
                if let Some(post) = old.post.clone() { updated.post = Some(post); }
            }
            self.reviews.insert(review.id.clone(), updated);
        }
        for evidence in &transition.evidence {
            self.evidence.insert(evidence.id.clone(), evidence.clone());
        }
        Ok(project_id)
    }
    fn project(&self, id: &str) -> Result<ProjectSnapshot> {
        let project = self
            .projects
            .get(id)
            .ok_or_else(|| Error::Invalid("project not found".into()))?
            .clone();
        let selected_version = self.selected_version_id(&project);
        let workflows: Vec<_> = self
            .workflows
            .values()
            .filter(|w| selected_version.is_some() && w.id == project.workflow_id)
            .cloned()
            .collect();
        let pinned_versions: std::collections::HashSet<_> = self
            .runs
            .values()
            .filter(|run| run.project_id == id)
            .map(|run| run.workflow_version_id.as_str())
            .collect();
        let mut versions: Vec<_> = self
            .versions
            .values()
            .filter(|version| {
                (selected_version.is_some()
                    && version.workflow_id == project.workflow_id
                    && (!self.internal_versions.contains(&version.id)
                        || Some(version.id.as_str()) == selected_version))
                    || pinned_versions.contains(version.id.as_str())
            })
            .cloned()
            .collect();
        versions.sort_by_key(|version| Some(version.id.as_str()) != selected_version);
        let tickets: Vec<_> = self
            .tickets
            .values()
            .filter(|t| t.project_id == id)
            .cloned()
            .collect();
        let dependencies = self
            .dependencies
            .iter()
            .filter(|d| tickets.iter().any(|t| t.id == d.ticket_id))
            .cloned()
            .collect();
        let runs: Vec<_> = self
            .runs
            .values()
            .filter(|r| r.project_id == id)
            .cloned()
            .collect();
        let node_executions = self
            .executions
            .values()
            .filter(|e| runs.iter().any(|r| r.id == e.run_id))
            .cloned()
            .collect();
        let asks = self
            .asks
            .values()
            .filter(|a| a.project_id == id)
            .cloned()
            .collect();
        let evidence = self
            .evidence
            .values()
            .filter(|e| e.project_id == id)
            .cloned()
            .collect();
        let reviews = self
            .reviews
            .values()
            .filter(|r| r.project_id == id)
            .cloned()
            .collect();
        let events = self
            .events
            .values()
            .filter(|e| e.project_id.as_deref() == Some(id))
            .cloned()
            .collect();
        let mut columns: Vec<BoardColumn> = Vec::new();
        if let Some(version) = selected_version.and_then(|id| self.versions.get(id)) {
            for (id, node) in &version.definition.nodes {
                if node.body.is_some() {
                    for label in mast_workflow::board_columns(&version.definition, id) {
                        if !columns.iter().any(|c| c.label == label) {
                            columns.push(BoardColumn {
                                label,
                                node_id: None,
                                folded: false,
                                open_ask_count: 0,
                                tickets: Vec::new(),
                            });
                        }
                    }
                }
            }
            for (id, node) in &version.definition.nodes {
                if let Some(board) = &node.board {
                    if !columns.iter().any(|c| c.label == board.col) {
                        columns.push(BoardColumn {
                            label: board.col.clone(),
                            node_id: None,
                            folded: false,
                            open_ask_count: 0,
                            tickets: Vec::new(),
                        });
                    }
                    let column = columns.iter_mut().find(|c| c.label == board.col).unwrap();
                    if column.node_id.is_none() {
                        column.node_id = Some(id.clone());
                    }
                    column.tickets.extend(
                        tickets
                            .iter()
                            .filter(|t| t.node_id.as_deref() == Some(id))
                            .cloned(),
                    );
                }
            }
        }
        let mut other = Vec::new();
        let mut done = Vec::new();
        for ticket in &tickets {
            if ticket.status == TicketStatus::Done {
                for column in &mut columns {
                    column.tickets.retain(|t| t.id != ticket.id);
                }
                done.push(ticket.clone());
            } else if !columns
                .iter()
                .any(|column| column.tickets.iter().any(|t| t.id == ticket.id))
            {
                other.push(ticket.clone());
            }
        }
        columns.push(BoardColumn {
            label: "Other".into(),
            node_id: None,
            folded: false,
            open_ask_count: 0,
            tickets: other,
        });
        columns.push(BoardColumn {
            label: "Done".into(),
            node_id: None,
            folded: true,
            open_ask_count: 0,
            tickets: done,
        });
        for column in &mut columns {
            column.open_ask_count = self
                .asks
                .values()
                .filter(|ask| {
                    ask.project_id == id
                        && ask.resolution.is_none()
                        && ask.ticket_id.as_ref().is_some_and(|ticket_id| {
                            column.tickets.iter().any(|ticket| &ticket.id == ticket_id)
                        })
                })
                .count();
        }
        let chats = self
            .chats
            .values()
            .filter(|chat| {
                !chat.archived
                    && (chat.project_id.as_deref() == Some(id)
                        || chat.ticket_id.as_ref().is_some_and(|ticket_id| {
                            tickets.iter().any(|ticket| &ticket.id == ticket_id)
                        }))
            })
            .cloned()
            .collect();
        let plan_changes: Vec<_> = self
            .plan_changes
            .values()
            .filter(|change| change.project_id == id)
            .cloned()
            .collect();
        let open_changes: Vec<_> = plan_changes
            .iter()
            .filter(|change| change.state != PlanChangeState::Resolved)
            .collect();
        let mut plan_change_counts = BTreeMap::new();
        for change in &open_changes {
            *plan_change_counts
                .entry(change.ticket_id.clone())
                .or_insert(0) += 1;
        }
        let chat_sessions = runs
            .iter()
            .flat_map(|run| {
                self.chat_sessions
                    .get(&run.id)
                    .into_iter()
                    .flat_map(|sessions| sessions.values().cloned())
            })
            .collect();
        let open_plan_change_count = open_changes.len();
        Ok(ProjectSnapshot {
            archived_tickets: self.archived_tickets.iter().filter(|ticket_id| self.tickets.get(*ticket_id).is_some_and(|ticket| ticket.project_id == id)).cloned().collect(),
            plan_changes,
            chat_sessions,
            revision: self.revision,
            project,
            project_workflow: self
                .project_workflow(id)?
                .map(|selection| ProjectWorkflowSummary {
                    workflow_id: selection.workflow_id,
                    effective_version_id: selection.effective_version_id,
                    shared_version_id: selection.version_id,
                    has_overrides: !selection.overrides.is_empty(),
                }),
            workflows,
            workflow_versions: versions,
            tickets,
            dependencies,
            runs,
            node_executions,
            chats,
            asks,
            evidence,
            reviews,
            events,
            board: BoardView {
                open_plan_change_count,
                plan_change_counts,
                project_id: id.into(),
                columns,
            },
        })
    }
    fn recovery(&self) -> RecoverySnapshot {
        let chat_with_project = |chat: &Chat| {
            let mut chat = chat.clone();
            if chat.project_id.is_none() {
                chat.project_id = chat.ticket_id.as_ref().and_then(|id| self.tickets.get(id).map(|ticket| ticket.project_id.clone()));
            }
            chat
        };
        RecoverySnapshot {
            archived_projects: self.projects.values().filter(|project| self.archived_projects.contains(&project.id)).cloned().collect(),
            deleted_workflows: self.deleted_workflows.iter().map(|(id, deleted)| DeletedProjectSummary { id: id.clone(), name: deleted.name.clone(), deleted_at: deleted.deleted_at.clone() }).collect(),
            deleted_workflow_versions: self.deleted_workflow_versions.iter().map(|(id, deleted)| DeletedProjectSummary { id: id.clone(), name: deleted.name.clone(), deleted_at: deleted.deleted_at.clone() }).collect(),
            archived_chats: self.chats.values().filter(|chat| chat.archived).map(&chat_with_project).collect(),
            deleted_chats: self.deleted_chats.iter().map(|(id, deleted)| DeletedProjectSummary { id: id.clone(), name: deleted.name.clone(), deleted_at: deleted.deleted_at.clone() }).collect(),
            deleted_tickets: self.deleted_tickets.iter().map(|(id, deleted)| DeletedProjectSummary { id: id.clone(), name: deleted.name.clone(), deleted_at: deleted.deleted_at.clone() }).collect(),
            deleted_projects: self.deleted_projects.iter().map(|(id, deleted)| DeletedProjectSummary { id: id.clone(), name: deleted.name.clone(), deleted_at: deleted.deleted_at.clone() }).collect(),
        }
    }
    fn global(&self) -> GlobalSnapshot {
        let mut groups = Vec::new();
        let mut projects = Vec::new();
        for project in self.projects.values().filter(|project| !self.archived_projects.contains(&project.id)) {
            let asks: Vec<_> = self
                .asks
                .values()
                .filter(|a| a.project_id == project.id && a.resolution.is_none())
                .cloned()
                .collect();
            let plan_changes: Vec<_> = self
                .plan_changes
                .values()
                .filter(|change| {
                    change.project_id == project.id && change.state != PlanChangeState::Resolved
                })
                .cloned()
                .collect();
            let held_tickets: Vec<_> = self
                .tickets
                .values()
                .filter(|ticket| ticket.project_id == project.id && ticket.hold.is_some())
                .cloned()
                .collect();
            let mut plan_change_counts = BTreeMap::new();
            for change in &plan_changes {
                *plan_change_counts
                    .entry(change.ticket_id.clone())
                    .or_insert(0) += 1;
            }
            let open_plan_change_count = plan_changes.len();
            projects.push(MapProject {
                open_plan_change_count,
                project: project.clone(),
                ticket_count: self
                    .tickets
                    .values()
                    .filter(|t| t.project_id == project.id)
                    .count(),
                open_ask_count: asks.len(),
                running_count: self
                    .runs
                    .values()
                    .filter(|r| r.project_id == project.id && r.state == RunState::Running)
                    .count(),
            });
            if !asks.is_empty() || !plan_changes.is_empty() || !held_tickets.is_empty() {
                groups.push(InboxGroup {
                    plan_changes,
                    held_tickets,
                    open_plan_change_count,
                    plan_change_counts,
                    project_id: project.id.clone(),
                    asks,
                });
            }
        }
        let chat_with_project = |chat: &Chat| {
            let mut chat = chat.clone();
            if chat.project_id.is_none() {
                chat.project_id = chat.ticket_id.as_ref().and_then(|id| self.tickets.get(id).map(|ticket| ticket.project_id.clone()));
            }
            chat
        };
        GlobalSnapshot {
            revision: self.revision,
            changed_project_id: None,
            spaces: self.spaces.values().cloned().collect(),
            events: self.events.values().cloned().collect(),
            map: MapView {
                projects,
                layout: self.map_layout.clone(),
            },
            chats: self
                .chats
                .values()
                .filter(|chat| !chat.archived)
                .map(chat_with_project)
                .collect(),
            inbox: InboxView { groups },
        }
    }
}
