//! Mast Next's independent product records and store.
pub mod model;
pub mod ticket_proposal;
pub mod import;
pub use model::*;
pub mod store;
pub use store::{Change, Error, Result, RunChange, Store, data_dir};
pub mod workflows;
pub use workflows::{WorkflowInspection, inspect_workflow};
