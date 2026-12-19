pub fn parse<'a>(flags: &[&'a str]) -> Option<&'a str> {
    assert!(flags.len() <= 1);
    flags.first().copied()
}
