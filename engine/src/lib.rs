//! Oxid — minimal wasm-bindgen wrapper around Brave's `adblock` crate (adblock-rust).
//!
//! Exposes a single `Engine` class usable from a browser extension background
//! page: build from uBO/ABP filter text, check network requests, fetch cosmetic
//! resources, serialize/deserialize the compiled engine.

use adblock::Engine as EngineInternal;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use adblock::resources::Resource;
use std::collections::HashSet;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

/// Version of the underlying adblock-rust crate. Serialized engine bytes are
/// not guaranteed portable across adblock-rust minor versions (0.13.x dropped
/// cross-version format compatibility), so the extension includes this value
/// in the IndexedDB cache key and rebuilds on mismatch.
#[wasm_bindgen]
pub fn adblock_version() -> String {
    // Filled by engine/build.rs from Cargo.lock (bump the `adblock` dependency
    // in Cargo.toml and this value follows automatically).
    env!("ADBLOCK_VERSION").to_string()
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
pub struct Engine {
    inner: EngineInternal,
}

#[wasm_bindgen]
impl Engine {
    /// Build an engine from newline-separated ABP/uBO filter text.
    pub fn from_rules(rules: &str, debug: bool) -> Engine {
        let mut filter_set = FilterSet::new(debug);
        // Network rules are handled by DNR rulesets, so the wasm engine only
        // needs cosmetic rules (RuleTypes::CosmeticOnly drops network filters
        // at parse time: less memory, faster build on ~15 MB of list text).
        filter_set.add_filter_list(
            rules.to_string(),
            ParseOptions {
                rule_types: RuleTypes::CosmeticOnly,
                ..ParseOptions::default()
            },
        );
        Engine {
            inner: EngineInternal::new_with_filter_set(filter_set),
        }
    }

    /// true if the request should be blocked outright.
    pub fn check(&self, url: &str, source_url: &str, request_type: &str, method: &str) -> bool {
        match Request::new(url, source_url, request_type, method) {
            Ok(req) => self.inner.check_network_request(&req).should_block(),
            Err(_) => false,
        }
    }

    /// Detailed check: JSON { shouldBlock, filter, exception, important, redirect, rewritten_url }.
    pub fn check_json(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> String {
        match Request::new(url, source_url, request_type, method) {
            Ok(req) => {
                let result = self.inner.check_network_request(&req);
                let mut v = serde_json::to_value(&result).unwrap_or_default();
                if let Some(obj) = v.as_object_mut() {
                    obj.insert(
                        "shouldBlock".to_string(),
                        serde_json::Value::Bool(result.should_block()),
                    );
                }
                v.to_string()
            }
            Err(e) => {
                serde_json::json!({ "shouldBlock": false, "error": e.to_string() }).to_string()
            }
        }
    }

    /// Cosmetic resources for a document URL:
    /// JSON { hide_selectors, procedural_actions, exceptions, injected_script, generichide }.
    pub fn url_cosmetic_resources(&self, url: &str) -> String {
        serde_json::to_string(&self.inner.url_cosmetic_resources(url))
            .unwrap_or_else(|_| "{}".into())
    }

    /// Generic class/id selectors to hide, given class and id names present on the page.
    pub fn hidden_class_id_selectors(
        &self,
        classes_json: &str,
        ids_json: &str,
        exceptions_json: &str,
    ) -> String {
        let classes: Vec<String> = serde_json::from_str(classes_json).unwrap_or_default();
        let ids: Vec<String> = serde_json::from_str(ids_json).unwrap_or_default();
        let exceptions: HashSet<String> = serde_json::from_str(exceptions_json).unwrap_or_default();
        let selectors = self
            .inner
            .hidden_class_id_selectors(&classes, &ids, &exceptions);
        serde_json::to_string(&selectors).unwrap_or_else(|_| "[]".into())
    }

    /// Register redirect/scriptlet resources (uBO web_accessible_resources JSON).
    pub fn use_resources(&mut self, resources_json: &str) -> Result<(), JsValue> {
        let resources: Vec<Resource> =
            serde_json::from_str(resources_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner.use_resources(resources);
        Ok(())
    }

    /// Serialize the compiled engine (flatbuffers) for caching.
    pub fn serialize(&self) -> Vec<u8> {
        self.inner.serialize()
    }

    /// Restore an engine from bytes produced by `serialize`.
    pub fn deserialize(bytes: &[u8]) -> Result<Engine, JsValue> {
        let mut inner = EngineInternal::default();
        inner
            .deserialize(bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(Engine { inner })
    }
}
