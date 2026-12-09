use mast_next_core::Review;
use ts_rs::TS;
#[test]
#[ignore = "explicit TypeScript generation"]
fn export_review_post_types() {
    let path=std::path::PathBuf::from(std::env::var_os("MAST_NEXT_TYPES_OUT").unwrap());
    Review::export_all_to(path).unwrap();
}
