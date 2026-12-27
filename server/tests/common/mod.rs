//! A password for the tests: a random one per call, strong enough for the server's strength
//! check to take it.

/// Letters, digits and symbols that stand as themselves in the JSON bodies the tests build.
const ALPHABET: &[u8] =
    b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#%&*+-_=?.";

/// A password the strength check accepts: long enough, with a symbol among the characters, and
/// random enough that no two calls make the same one. A test that needs two different passwords
/// asks twice.
pub fn password() -> String {
    let mut bytes = [0u8; 24];
    rand::fill(&mut bytes);
    let mut out: String = bytes
        .iter()
        .map(|b| ALPHABET[usize::from(*b) % ALPHABET.len()] as char)
        .collect();
    // The strength check wants a symbol among the characters; one is put in rather than left to
    // chance, so no run can come back without one.
    if !out.chars().any(|c| !c.is_alphanumeric()) {
        out.replace_range(0..1, "!");
    }
    out
}
