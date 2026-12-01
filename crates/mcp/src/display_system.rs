//! Bounded, read-only filesystem measurements for the system card.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(crate) struct PathSize {
    pub path: PathBuf,
    pub bytes: u64,
    pub incomplete: bool,
    pub unavailable: bool,
}

pub(crate) struct SizeCache {
    pub paths: Vec<PathBuf>,
    pub measured_at: chrono::DateTime<chrono::Utc>,
    pub completed_at: Instant,
    pub sizes: Vec<PathSize>,
}

impl SizeCache {
    pub fn is_fresh(&self, paths: &[PathBuf], now: Instant) -> bool {
        self.paths == paths && now.saturating_duration_since(self.completed_at) < Duration::from_secs(30)
    }
}

/// Count apparent file sizes without following symlinks or crossing the
/// shared time and entry budget. Unreadable subtrees are explicitly partial.
pub(crate) fn path_sizes(paths: &[PathBuf], budget: Duration, entry_limit: usize) -> Vec<PathSize> {
    let per_path_budget = budget / paths.len().max(1) as u32;
    let per_path_limit = entry_limit / paths.len().max(1);
    paths
        .iter()
        .map(|path| {
            let deadline = Instant::now() + per_path_budget;
            let mut remaining = per_path_limit;
            let mut result = PathSize {
                path: path.clone(),
                bytes: 0,
                incomplete: false,
                unavailable: false,
            };
            let mut pending = vec![path.clone()];
            while let Some(next) = pending.pop() {
                if remaining == 0 || Instant::now() >= deadline {
                    result.incomplete = true;
                    break;
                }
                remaining -= 1;
                let metadata = match std::fs::symlink_metadata(&next) {
                    Ok(metadata) => metadata,
                    Err(_) => {
                        if next == *path {
                            result.unavailable = true;
                        } else {
                            result.incomplete = true;
                        }
                        continue;
                    }
                };
                if metadata.file_type().is_symlink() {
                    continue;
                }
                if metadata.is_file() {
                    result.bytes = result.bytes.saturating_add(metadata.len());
                } else if metadata.is_dir() {
                    match std::fs::read_dir(&next) {
                        Ok(entries) => {
                            for entry in entries {
                                if pending.len() >= remaining || Instant::now() >= deadline {
                                    result.incomplete = true;
                                    break;
                                }
                                match entry {
                                    Ok(entry) => pending.push(entry.path()),
                                    Err(_) => result.incomplete = true,
                                }
                            }
                        }
                        Err(_) => result.incomplete = true,
                    }
                }
            }
            result
        })
        .collect()
}

#[cfg(unix)]
pub(crate) fn free_bytes(path: &Path) -> std::io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "path contains NUL"))?;
    let mut result = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // statvfs writes the structure on success; the C string lives through the call.
    if unsafe { libc::statvfs(path.as_ptr(), result.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let result = unsafe { result.assume_init() };
    Ok((result.f_bavail as u64).saturating_mul(result.f_frsize as u64))
}

#[cfg(not(unix))]
pub(crate) fn free_bytes(_path: &Path) -> std::io::Result<u64> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "disk space unavailable",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_fixture_files_and_reports_missing_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("one"), b"1234").unwrap();
        std::fs::create_dir(dir.path().join("nested")).unwrap();
        std::fs::write(dir.path().join("nested/two"), b"123456").unwrap();
        let results = path_sizes(
            &[dir.path().to_owned(), dir.path().join("missing")],
            Duration::from_secs(1),
            100,
        );
        assert_eq!(results[0].bytes, 10);
        assert!(!results[0].incomplete);
        assert!(results[1].unavailable);
        assert!(free_bytes(dir.path()).unwrap() > 0);
    }

    #[test]
    fn exhausted_budget_is_not_an_exact_size() {
        let dir = tempfile::tempdir().unwrap();
        let results = path_sizes(&[dir.path().to_owned()], Duration::from_secs(1), 0);
        assert!(results[0].incomplete);
    }

    #[test]
    fn one_large_path_does_not_exhaust_the_next_paths_budget() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        std::fs::create_dir(&first).unwrap();
        std::fs::write(first.join("file"), b"first").unwrap();
        std::fs::write(&second, b"second").unwrap();
        let sizes = path_sizes(&[first, second], Duration::from_secs(1), 2);
        assert!(sizes[0].incomplete);
        assert_eq!(sizes[1].bytes, 6);
        assert!(!sizes[1].incomplete);
    }

    #[test]
    fn cached_measurements_expire_and_do_not_cross_paths() {
        let now = Instant::now();
        let cache = SizeCache { paths: vec!["first".into()], measured_at: chrono::Utc::now(), completed_at: now, sizes: vec![] };
        assert!(cache.is_fresh(&["first".into()], now + Duration::from_secs(29)));
        assert!(!cache.is_fresh(&["first".into()], now + Duration::from_secs(30)));
        assert!(!cache.is_fresh(&["second".into()], now));
    }
}
