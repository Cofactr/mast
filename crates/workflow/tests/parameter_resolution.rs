#[test]
fn preset_parameters_resolve_choices_and_defaults() {
    let definition =
        mast_workflow::parse_definition(include_str!("fixtures/cofactr-project.json")).unwrap();
    assert_eq!(
        mast_workflow::resolve_parameter(&definition, "${ticketHarness}", None).unwrap(),
        "codex"
    );
    assert_eq!(
        mast_workflow::resolve_parameter(&definition, "${ticketHarness}", Some("mock")).unwrap(),
        "mock"
    );
    assert_eq!(
        mast_workflow::resolve_parameter(&definition, "${ticketModel}", None).unwrap(),
        "terra"
    );
    assert!(mast_workflow::resolve_parameter(&definition, "${missing}", None).is_err());
}
