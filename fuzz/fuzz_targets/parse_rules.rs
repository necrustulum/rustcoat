// Fuzz target for the untrusted-input surface: filter list parsing and
// cosmetic resource building in adblock-rust (the wasm engine parses lists
// fetched from the network at runtime).
// Run: cargo +nightly fuzz run parse_rules -- -max_total_time=60
#![no_main]

use adblock::lists::{FilterSet, ParseOptions};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let text = String::from_utf8_lossy(data).into_owned();
    let mut filter_set = FilterSet::new(false);
    filter_set.add_filter_list(text, ParseOptions::default());
    let engine = adblock::Engine::new_with_filter_set(filter_set);
    let _ = engine.url_cosmetic_resources("https://example.com/");
    let _ = engine.hidden_class_id_selectors(&["ad".to_string()], &[], &Default::default());
});
