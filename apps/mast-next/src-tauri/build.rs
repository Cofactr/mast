use std::{fs,path::{Path,PathBuf}};

fn revision(root:&Path)->Option<String> {
    let dot_git=root.join(".git");
    let git=if dot_git.is_dir() {dot_git} else {
        let text=fs::read_to_string(dot_git).ok()?;
        let path=PathBuf::from(text.trim().strip_prefix("gitdir: ")?);
        if path.is_absolute() {path} else {root.join(path)}
    };
    let head=git.join("HEAD");println!("cargo:rerun-if-changed={}",head.display());
    let text=fs::read_to_string(head).ok()?;
    let sha=if let Some(reference)=text.trim().strip_prefix("ref: ") {
        let common=fs::read_to_string(git.join("commondir")).ok().map(|value|git.join(value.trim())).unwrap_or(git);
        let path=common.join(reference);println!("cargo:rerun-if-changed={}",path.display());
        fs::read_to_string(&path).ok().or_else(|| {
            let packed=common.join("packed-refs");println!("cargo:rerun-if-changed={}",packed.display());
            fs::read_to_string(packed).ok()?.lines().find_map(|line|line.split_once(' ').filter(|(_,name)|*name==reference).map(|(id,_)|id.to_owned()))
        })?
    } else {text};
    let hash=sha.trim();
    (hash.len()>=7 && hash.bytes().all(|b|b.is_ascii_hexdigit())).then(||hash[..7].to_owned())
}
fn main() {
    let root=PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../../..");
    println!("cargo:rustc-env=MAST_NEXT_REVISION={}",revision(&root).unwrap_or_else(||"unknown".into()));
    tauri_build::build()
}
