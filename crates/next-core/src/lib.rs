//! Mast Next's independent product records and store.
pub mod model;
pub use model::*;
pub mod store;
pub use store::{Change, Error, Result, RunChange, Store, data_dir};
