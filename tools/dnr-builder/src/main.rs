//! Convert ABP/uBO filter lists into Chrome Manifest V3 `declarativeNetRequest`
//! static rulesets.
//!
//! This is the network-blocking half of the MV3 architecture: Chromium no
//! longer allows blocking webRequest in MV3, so network filters are converted
//! once at build time into declarative rules and shipped in the extension.
//!
//! Usage:
//!   dnr-builder --out extension/rules --max-per-file 25000 \
//!       --list https://easylist.to/easylist/easylist.txt --list ./local.txt ...
//!
//! Supported syntax: plain patterns (`||host^`, `|prefix`, `suffix|`, `*`,
//! `^`), `@@` exceptions, `$third-party` / `$~third-party` / `$first-party`,
//! `$domain=` / `$from=`, resource type options (`$script`, `$image`,
//! `$~stylesheet`, ...), `$important`, `$match-case`, hosts-format lines,
//! `/regex/` filters (RE2-safe subset, capped at the DNR regex budget),
//! `$redirect=noop*` (local noop resources), `$document` block rules
//! (redirected to the extension blocking page), `$csp=` (DNR modifyHeaders
//! responseHeaders append Content-Security-Policy on document requests), and a
//! conservative safe-rule filter that drops over-broad generic patterns. Rules
//! with options that DNR cannot express are skipped and counted.

use serde::Serialize;
use std::collections::HashSet;
use std::error::Error;
use std::fs;
use std::path::Path;

/// ABP type token -> DNR resourceType.
const TYPES: &[(&str, &str)] = &[
    ("document", "main_frame"),
    ("doc", "main_frame"),
    ("subdocument", "sub_frame"),
    ("script", "script"),
    ("image", "image"),
    ("stylesheet", "stylesheet"),
    ("object", "object"),
    ("xmlhttprequest", "xmlhttprequest"),
    ("xhr", "xmlhttprequest"),
    ("media", "media"),
    ("font", "font"),
    ("websocket", "websocket"),
    ("ping", "ping"),
    ("csp_report", "csp_report"),
    ("other", "other"),
];

/// Options that are understood but not expressible in DNR — rules using them
/// are skipped rather than mis-converted.
const UNSUPPORTED: &[&str] = &[
    "badfilter",
    "popup",
    "csp",
    "redirect-rule",
    "removeparam",
    "genericblock",
    "generichide",
    "elemhide",
    "specifichide",
    "header",
    "method",
    "to",
    "denyallow",
    "sitekey",
    "webrtc",
    "replace",
    "urltransform",
    "empty",
    "mp4",
    "inline-script",
    "inline-font",
    "cname",
    "keepalive",
    "network",
];

/// `$redirect=<name>` -> local noop resource under `extension/redirect/`.
const REDIRECT_RESOURCES: &[(&str, &str)] = &[
    ("noopjs", "noop.js"),
    ("noop.js", "noop.js"),
    ("nooptext", "noop.txt"),
    ("noop.txt", "noop.txt"),
    ("noopjson", "noop.json"),
    ("noophtml", "noop.html"),
    ("noop.html", "noop.html"),
    ("noopframe", "noop.html"),
    ("noopgif", "1x1.gif"),
    ("noopcss", "noop.css"),
];

/// `$document` block rules are redirected here instead of blocking the page.
const BLOCKED_PAGE: &str = "/blocked.html";
/// DNR limit: at most 1000 regex rules per extension across its rulesets.
const MAX_REGEX_RULES: usize = 1000;

#[derive(Debug, Serialize, Clone, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
struct Condition {
    #[serde(skip_serializing_if = "Option::is_none")]
    url_filter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    regex_filter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_url_filter_case_sensitive: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    domain_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource_types: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    excluded_resource_types: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    initiator_domains: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    excluded_initiator_domains: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
struct Redirect {
    extension_path: String,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
struct HeaderOp {
    header: String,
    operation: String,
    value: String,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq, Hash)]
struct Action {
    #[serde(rename = "type")]
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect: Option<Redirect>,
    #[serde(rename = "responseHeaders", skip_serializing_if = "Option::is_none")]
    response_headers: Option<Vec<HeaderOp>>,
}
#[derive(Debug, Serialize, Clone)]
struct Rule {
    id: u32,
    priority: u32,
    action: Action,
    condition: Condition,
}

impl PartialEq for Rule {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority
            && self.action == other.action
            && self.condition == other.condition
    }
}
impl Eq for Rule {}
impl std::hash::Hash for Rule {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.priority.hash(state);
        self.action.hash(state);
        self.condition.hash(state);
    }
}

#[derive(Debug, Default)]
struct SkipCounts {
    cosmetic: u64,
    comment: u64,
    unsupported: u64,
    invalid: u64,
    unsafe_generic: u64,
    regex_capped: u64,
    duplicate: u64,
}

#[derive(Debug, Default)]
struct ListStats {
    lines: u64,
    emitted: u64,
    skip: SkipCounts,
}

fn is_valid_domain(d: &str) -> bool {
    !d.is_empty()
        && d.len() <= 253
        && d.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !d.contains("..")
        && !d.starts_with('-')
        && !d.starts_with('.')
        && !d.ends_with('-')
        && !d.ends_with('.')
}

/// DNR `urlFilter` only allows `|` as a leading anchor (`|`/`||`) and a
/// trailing anchor. Anything else makes the whole ruleset fail validation.
fn pattern_anchors_ok(pattern: &str) -> bool {
    let mut body = pattern;
    if let Some(rest) = body.strip_prefix("||") {
        body = rest;
    } else if let Some(rest) = body.strip_prefix('|') {
        body = rest;
    }
    if let Some(rest) = body.strip_suffix('|') {
        body = rest;
    }
    !body.contains('|') && !body.is_empty()
}

fn allowed_pattern_char(b: u8) -> bool {
    b.is_ascii_alphanumeric()
        || matches!(
            b,
            b'-' | b'.'
                | b'_'
                | b'~'
                | b'%'
                | b'+'
                | b'='
                | b'&'
                | b':'
                | b';'
                | b'/'
                | b','
                | b'@'
                | b'!'
                | b'*'
                | b'^'
                | b'|'
                | b'?'
        )
}

/// Conservative "safe rule" gate: a pattern with no domain anchor, no path
/// and no wildcard that is very short would block unrelated requests.
fn is_safe_generic(pattern: &str) -> bool {
    let anchored = pattern.starts_with("||") || pattern.starts_with('|');
    let has_path_or_wildcard = pattern.contains('/') || pattern.contains('*');
    anchored || has_path_or_wildcard || pattern.len() >= 8
}

/// Conservative estimate of compiled RE2 program size in bytes.
/// Chrome skips a DNR rule when its regex exceeds the 2KB compiled memory
/// limit ("each rule must be less than 2KB once compiled", Chrome docs);
/// warnings in practice start around ~750 bytes by this estimate, so that is
/// the cap used when deciding whether a `$regex` filter is emitted.
const REGEX_MEMORY_BUDGET: usize = 750;

fn regex_compiled_bytes(pattern: &str) -> usize {
    fn parse_alt(b: &[u8], i: &mut usize) -> usize {
        let mut total = parse_concat(b, i);
        let mut branches = 1usize;
        while *i < b.len() && b[*i] == b'|' {
            *i += 1;
            total += parse_concat(b, i);
            branches += 1;
        }
        total + 10 * (branches - 1)
    }
    fn parse_concat(b: &[u8], i: &mut usize) -> usize {
        let mut total = 0usize;
        while *i < b.len() && b[*i] != b'|' && b[*i] != b')' {
            let atom = parse_atom(b, i);
            total = total.saturating_add(parse_quant(b, i, atom));
        }
        total
    }
    fn parse_quant(b: &[u8], i: &mut usize, atom: usize) -> usize {
        if *i >= b.len() {
            return atom;
        }
        match b[*i] {
            b'*' | b'+' | b'?' => {
                *i += 1;
                atom.saturating_add(10)
            }
            b'{' => {
                let mut j = *i + 1;
                let mut n1 = 0usize;
                let mut digits = false;
                while j < b.len() && b[j].is_ascii_digit() {
                    n1 = n1.saturating_mul(10).saturating_add((b[j] - b'0') as usize);
                    digits = true;
                    j += 1;
                }
                if !digits {
                    return atom;
                }
                let mut k = n1;
                if j < b.len() && b[j] == b',' {
                    j += 1;
                    if j < b.len() && b[j].is_ascii_digit() {
                        let mut n2 = 0usize;
                        while j < b.len() && b[j].is_ascii_digit() {
                            n2 = n2.saturating_mul(10).saturating_add((b[j] - b'0') as usize);
                            j += 1;
                        }
                        k = n2;
                    } else {
                        k = n1 + 1;
                    }
                }
                if j < b.len() && b[j] == b'}' {
                    *i = j + 1;
                    let k = k.min(10_000);
                    atom.saturating_mul(k).saturating_add(10)
                } else {
                    atom
                }
            }
            _ => atom,
        }
    }
    fn parse_atom(b: &[u8], i: &mut usize) -> usize {
        let c = b[*i];
        if c == b'\\' {
            *i = (*i + 2).min(b.len());
            return 10;
        }
        if c == b'[' {
            *i += 1;
            if *i < b.len() && b[*i] == b'^' {
                *i += 1;
            }
            if *i < b.len() && b[*i] == b']' {
                *i += 1;
            }
            while *i < b.len() && b[*i] != b']' {
                if b[*i] == b'\\' {
                    *i += 2;
                } else {
                    *i += 1;
                }
            }
            if *i < b.len() {
                *i += 1;
            }
            return 40;
        }
        if c == b'(' {
            *i += 1;
            if *i + 1 < b.len() && b[*i] == b'?' {
                while *i < b.len() && b[*i] != b':' && b[*i] != b')' {
                    *i += 1;
                }
                if *i < b.len() && b[*i] == b':' {
                    *i += 1;
                }
            }
            let inner = parse_alt(b, i);
            if *i < b.len() && b[*i] == b')' {
                *i += 1;
            }
            return inner.saturating_add(10);
        }
        *i += 1;
        10
    }
    let mut i = 0usize;
    parse_alt(pattern.as_bytes(), &mut i)
}

/// RE2-compatible regex subset check (DNR rejects lookarounds/backrefs and
/// non-ASCII, and skips rules whose compiled regex exceeds 2KB memory; we keep
/// a safety margin via `REGEX_MEMORY_BUDGET`).
fn regex_is_supported(inner: &str) -> bool {
    if inner.is_empty()
        || inner.len() > 1800
        || !inner.bytes().all(|b| b.is_ascii())
        || regex_compiled_bytes(inner) > REGEX_MEMORY_BUDGET
    {
        return false;
    }
    if inner.contains("(?") {
        return false;
    }
    let bytes = inner.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'\\' {
            if bytes[i + 1].is_ascii_digit() {
                return false;
            }
            i += 2;
            continue;
        }
        i += 1;
    }
    true
}

/// Split a rule into (exception, pattern, options). Returns None when the
/// `$` cannot be an option separator (then the whole thing is a raw pattern).
fn split_rule(rest: &str) -> Option<(bool, &str, Vec<&str>)> {
    let (exception, body) = match rest.strip_prefix("@@") {
        Some(b) => (true, b),
        None => (false, rest),
    };
    // Try candidate option splits from the right; the first candidate whose
    // tokens are all recognizable wins.
    let mut idx = body.len();
    while let Some(pos) = body[..idx].rfind('$') {
        let after = &body[pos + 1..];
        if !after.is_empty() && after.bytes().all(|b| b != b' ' && b != b'/' && b != b'\t') {
            let tokens: Vec<&str> = after.split(',').collect();
            if tokens.iter().all(|t| !t.is_empty() && recognizes_option(t)) {
                return Some((exception, &body[..pos], tokens));
            }
        }
        idx = pos;
    }
    if body.is_empty() {
        return None;
    }
    Some((exception, body, Vec::new()))
}

fn recognizes_option(token: &str) -> bool {
    let name = token.strip_prefix('~').unwrap_or(token);
    let name = name.split('=').next().unwrap_or(name);
    let lname = name.to_ascii_lowercase();
    if lname.is_empty() {
        return false;
    }
    lname == "third-party"
        || lname == "3p"
        || lname == "first-party"
        || lname == "1p"
        || lname == "important"
        || lname == "match-case"
        || lname == "domain"
        || lname == "from"
        || lname == "all"
        || lname == "redirect"
        || TYPES.iter().any(|(t, _)| *t == lname)
        || UNSUPPORTED.contains(&lname.as_str())
}

#[derive(Debug)]
struct ParsedOptions {
    exception: bool,
    url_filter: Option<String>,
    regex_filter: Option<String>,
    domain_type: Option<String>,
    important: bool,
    match_case: bool,
    resource_types: Option<Vec<String>>,
    excluded_resource_types: Option<Vec<String>>,
    initiator_domains: Option<Vec<String>>,
    excluded_initiator_domains: Option<Vec<String>>,
    redirect: Option<Redirect>,
    redirect_unknown: bool,
    csp: Option<String>,
}

enum ParseOutcome {
    Rule(Box<ParsedOptions>),
    Skip(SkipKind),
}

enum SkipKind {
    Comment,
    Cosmetic,
    Unsupported,
    Invalid,
    UnsafeGeneric,
}

/// `$csp=` rules: the value may contain spaces, which the regular
/// comma-separated option parser rejects, so split the CSP value out first and
/// parse the remaining pattern + trailing options through the normal path.
fn parse_csp_line(line: &str) -> ParseOutcome {
    if line.starts_with("@@") {
        // CSP exception rules require whole-filter-set reasoning (see
        // AdGuard's convertCspRules); they are skipped.
        return ParseOutcome::Skip(SkipKind::Unsupported);
    }
    let Some(pos) = line.find("$csp=") else {
        return ParseOutcome::Skip(SkipKind::Invalid);
    };
    let pattern = &line[..pos];
    if pattern.is_empty() {
        return ParseOutcome::Skip(SkipKind::Invalid);
    }
    let rest = &line[pos + 5..];
    let mut split_at = rest.len();
    for (i, _) in rest.match_indices(',') {
        let tail = &rest[i + 1..];
        let first = tail.split(',').next().unwrap_or("");
        if !first.is_empty() && recognizes_option(first) {
            split_at = i;
            break;
        }
    }
    let value = rest[..split_at].trim();
    if value.is_empty() || !value.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        return ParseOutcome::Skip(SkipKind::Unsupported);
    }
    let trailing = &rest[split_at..];
    let synthetic = if trailing.is_empty() {
        pattern.to_string()
    } else {
        format!("{pattern}${}", &trailing[1..])
    };
    match parse_line(&synthetic) {
        ParseOutcome::Rule(mut p) => {
            p.csp = Some(value.to_string());
            if p.resource_types.is_none() {
                p.resource_types = Some(vec!["main_frame".to_string(), "sub_frame".to_string()]);
            }
            ParseOutcome::Rule(p)
        }
        other => other,
    }
}

fn parse_line(line: &str) -> ParseOutcome {
    let line = line.trim();
    if line.is_empty() || line.starts_with('!') || line.starts_with('[') {
        return ParseOutcome::Skip(SkipKind::Comment);
    }
    // Cosmetic rules are handled by the engine, not DNR.
    if line.contains("##")
        || line.contains("#@#")
        || line.contains("#?#")
        || line.contains("#$#")
        || line.contains("#%#")
    {
        return ParseOutcome::Skip(SkipKind::Cosmetic);
    }
    // `$csp=` values may contain spaces, so they are split out before the
    // regular comma-separated option parser runs.
    if line.contains("$csp=") {
        return parse_csp_line(line);
    }
    // Hosts-style: "0.0.0.0 domain" or a bare domain.
    let hosts_candidate = {
        let mut parts = line.split_whitespace();
        let first = parts.next().unwrap_or("");
        let second = parts.next();
        match second {
            Some(dom) if first == "0.0.0.0" || first == "127.0.0.1" || first == "::" => {
                Some(dom.to_string())
            }
            None if is_valid_domain(first) && first.contains('.') => Some(first.to_string()),
            _ => None,
        }
    };
    if let Some(dom) = hosts_candidate {
        if !is_valid_domain(&dom) {
            return ParseOutcome::Skip(SkipKind::Invalid);
        }
        return ParseOutcome::Rule(Box::new(ParsedOptions {
            exception: false,
            url_filter: Some(format!("||{dom}^")),
            regex_filter: None,
            domain_type: None,
            important: false,
            match_case: false,
            resource_types: None,
            excluded_resource_types: None,
            initiator_domains: None,
            excluded_initiator_domains: None,
            redirect: None,
            redirect_unknown: false,
            csp: None,
        }));
    }

    let Some((exception, pattern, tokens)) = split_rule(line) else {
        return ParseOutcome::Skip(SkipKind::Invalid);
    };
    if pattern.is_empty() || pattern == "*" {
        return ParseOutcome::Skip(SkipKind::Invalid);
    }

    let is_regex_candidate =
        pattern.len() > 2 && pattern.starts_with('/') && pattern.ends_with('/');
    if !is_regex_candidate {
        if pattern.len() > 2000 {
            return ParseOutcome::Skip(SkipKind::Invalid);
        }
        if !pattern.bytes().all(allowed_pattern_char) {
            return ParseOutcome::Skip(SkipKind::Unsupported);
        }
        if !pattern_anchors_ok(pattern) {
            return ParseOutcome::Skip(SkipKind::Unsupported);
        }
        if !is_safe_generic(pattern) {
            return ParseOutcome::Skip(SkipKind::UnsafeGeneric);
        }
    }

    let mut parsed = ParsedOptions {
        exception,
        url_filter: if is_regex_candidate {
            None
        } else {
            Some(pattern.to_string())
        },
        regex_filter: None,
        domain_type: None,
        important: false,
        match_case: false,
        resource_types: None,
        excluded_resource_types: None,
        initiator_domains: None,
        excluded_initiator_domains: None,
        redirect: None,
        redirect_unknown: false,
        csp: None,
    };
    if is_regex_candidate {
        let inner = &pattern[1..pattern.len() - 1];
        if !regex_is_supported(inner) {
            return ParseOutcome::Skip(SkipKind::Unsupported);
        }
        parsed.regex_filter = Some(inner.to_string());
    }

    let mut positive_types: Vec<String> = Vec::new();
    let mut negative_types: Vec<String> = Vec::new();
    let mut initiators: Vec<String> = Vec::new();
    let mut excluded_initiators: Vec<String> = Vec::new();

    for token in tokens {
        let negated = token.starts_with('~');
        let token_body = token.strip_prefix('~').unwrap_or(token);
        let (name_raw, value) = match token_body.split_once('=') {
            Some((n, v)) => (n, Some(v)),
            None => (token_body, None),
        };
        let name = name_raw.to_ascii_lowercase();
        if name == "domain" || name == "from" {
            let Some(v) = value else {
                return ParseOutcome::Skip(SkipKind::Invalid);
            };
            for d in v.split('|') {
                if d.is_empty() {
                    continue;
                }
                let (is_neg, host) = match d.strip_prefix('~') {
                    Some(h) => (true, h),
                    None => (false, d),
                };
                let host = host.trim_start_matches('.');
                if !is_valid_domain(host) {
                    return ParseOutcome::Skip(SkipKind::Unsupported);
                }
                if is_neg {
                    excluded_initiators.push(host.to_string());
                } else {
                    initiators.push(host.to_string());
                }
            }
            continue;
        }
        if name == "redirect" {
            let Some(v) = value else {
                return ParseOutcome::Skip(SkipKind::Invalid);
            };
            let resource = v.split(':').next().unwrap_or(v).to_ascii_lowercase();
            match REDIRECT_RESOURCES.iter().find(|(n, _)| *n == resource) {
                Some((_, file)) => {
                    parsed.redirect = Some(Redirect {
                        extension_path: format!("/redirect/{file}"),
                    })
                }
                None => parsed.redirect_unknown = true,
            }
            continue;
        }
        if let Some((_, dnr_type)) = TYPES.iter().find(|(t, _)| *t == name) {
            if negated {
                negative_types.push((*dnr_type).to_string());
            } else {
                positive_types.push((*dnr_type).to_string());
            }
            continue;
        }
        match name.as_str() {
            "third-party" | "3p" => {
                parsed.domain_type = Some(if negated { "firstParty" } else { "thirdParty" }.into());
            }
            "first-party" | "1p" => {
                parsed.domain_type = Some(if negated { "thirdParty" } else { "firstParty" }.into());
            }
            "important" if !negated => parsed.important = true,
            "match-case" if !negated => parsed.match_case = true,
            "all" if !negated => {
                // `$all` explicitly targets every request type, including the
                // main document (otherwise the default main_frame exclusion
                // below would not apply anyway because resource_types is set).
                for (t, dnr) in TYPES {
                    let _ = t;
                    if !positive_types.iter().any(|x| x == *dnr) {
                        positive_types.push((*dnr).to_string());
                    }
                }
            }
            other if UNSUPPORTED.contains(&other) => {
                return ParseOutcome::Skip(SkipKind::Unsupported);
            }
            _ => return ParseOutcome::Skip(SkipKind::Unsupported),
        }
    }

    if parsed.redirect_unknown {
        return ParseOutcome::Skip(SkipKind::Unsupported);
    }

    positive_types.sort();
    positive_types.dedup();
    negative_types.sort();
    negative_types.dedup();
    if positive_types.is_empty() {
        if !negative_types.is_empty() {
            parsed.excluded_resource_types = Some(negative_types);
        }
    } else {
        parsed.resource_types = Some(positive_types);
        if !negative_types.is_empty() {
            parsed.excluded_resource_types = Some(negative_types);
        }
    }
    initiators.sort();
    initiators.dedup();
    excluded_initiators.sort();
    excluded_initiators.dedup();
    if !initiators.is_empty() {
        parsed.initiator_domains = Some(initiators);
    }
    if !excluded_initiators.is_empty() {
        parsed.excluded_initiator_domains = Some(excluded_initiators);
    }
    ParseOutcome::Rule(Box::new(parsed))
}

/// uBO/ABP rule semantics: a blocking filter without type options does NOT
/// match the top-level document (main_frame) unless it is a hosts/domain-only
/// filter (`||host^`, where `$document` is implied) or explicitly names
/// `$document`/`$all`. Converting a generic path filter like `||site/x/` to a
/// DNR block with no resourceTypes would block top-level navigations through
/// it and break pages on EVERY site (e.g. Yandex Images image clicks go via
/// `yandex.ru/clck/...`). To_rule therefore adds `main_frame` to
/// excludedResourceTypes for generic non-exception non-CSP rules.
fn is_domain_only_filter(p: &ParsedOptions) -> bool {
    if p.resource_types.is_some() || p.regex_filter.is_some() {
        return false;
    }
    let Some(p) = p.url_filter.as_deref() else {
        return false;
    };
    let Some(rest) = p.strip_prefix("||") else {
        return false;
    };
    let host = rest.strip_suffix('^').unwrap_or(rest);
    if host.is_empty() || host.contains('/') || host.contains('?') || host.contains('*') {
        return false;
    }
    host.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
}

/// Priority ladder: block 1 < redirect 2 < allow 3 < important block 4.
fn to_rule(mut p: ParsedOptions) -> Rule {
    if !p.exception && p.csp.is_none() && p.resource_types.is_none() && !is_domain_only_filter(&p) {
        let mut ex = p.excluded_resource_types.take().unwrap_or_default();
        if !ex.iter().any(|t| t == "main_frame") {
            ex.push("main_frame".to_string());
        }
        ex.sort();
        ex.dedup();
        p.excluded_resource_types = Some(ex);
    }
    let (action, priority) = if p.exception {
        (
            Action {
                kind: "allow".to_string(),
                redirect: None,
                response_headers: None,
            },
            3,
        )
    } else if let Some(redirect) = p.redirect {
        (
            Action {
                kind: "redirect".to_string(),
                redirect: Some(redirect),
                response_headers: None,
            },
            2,
        )
    } else if let Some(csp) = p.csp {
        (
            Action {
                kind: "modifyHeaders".to_string(),
                redirect: None,
                response_headers: Some(vec![HeaderOp {
                    header: "Content-Security-Policy".to_string(),
                    operation: "append".to_string(),
                    value: csp,
                }]),
            },
            2,
        )
    } else if p.important {
        (
            Action {
                kind: "block".to_string(),
                redirect: None,
                response_headers: None,
            },
            4,
        )
    } else {
        (
            Action {
                kind: "block".to_string(),
                redirect: None,
                response_headers: None,
            },
            1,
        )
    };
    let condition = Condition {
        url_filter: p.url_filter,
        regex_filter: p.regex_filter,
        is_url_filter_case_sensitive: if p.match_case { Some(true) } else { None },
        domain_type: p.domain_type,
        resource_types: p.resource_types,
        excluded_resource_types: p.excluded_resource_types,
        initiator_domains: p.initiator_domains,
        excluded_initiator_domains: p.excluded_initiator_domains,
    };
    Rule {
        id: 0,
        priority,
        action,
        condition,
    }
}

/// `$document` block rules would block the whole page; the MV3-style approach
/// is to redirect the main frame to the extension blocking page instead. Rules
/// that also target other resource types are split so subresources stay
/// blocked normally.
fn finalize_rule(rule: Rule) -> Vec<Rule> {
    let is_block_main_frame = rule.action.kind == "block"
        && rule
            .condition
            .resource_types
            .as_ref()
            .is_some_and(|t| t.iter().any(|x| x == "main_frame"));
    if !is_block_main_frame {
        return vec![rule];
    }
    let mut out = Vec::new();
    let others: Vec<String> = rule
        .condition
        .resource_types
        .as_ref()
        .map(|t| t.iter().filter(|x| *x != "main_frame").cloned().collect())
        .unwrap_or_default();
    if !others.is_empty() {
        let mut sub = rule.clone();
        sub.condition.resource_types = Some(others);
        out.push(sub);
    }
    let mut page = rule;
    page.action = Action {
        kind: "redirect".to_string(),
        redirect: Some(Redirect {
            extension_path: BLOCKED_PAGE.to_string(),
        }),
        response_headers: None,
    };
    page.priority = 2;
    page.condition.resource_types = Some(vec!["main_frame".to_string()]);
    out.push(page);
    out
}

fn load_source(src: &str) -> Result<String, Box<dyn Error>> {
    if src.starts_with("http://") || src.starts_with("https://") {
        let mut res = ureq::get(src).call()?;
        Ok(res.body_mut().read_to_string()?)
    } else {
        Ok(fs::read_to_string(Path::new(src))?)
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args().skip(1);
    let mut out_dir = String::new();
    let mut max_per_file: usize = 25_000;
    let mut sources: Vec<String> = Vec::new();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--out" => out_dir = args.next().ok_or("--out needs a value")?,
            "--max-per-file" => {
                max_per_file = args.next().ok_or("--max-per-file needs a value")?.parse()?
            }
            "--list" => sources.push(args.next().ok_or("--list needs a value")?),
            other => return Err(format!("unknown argument: {other}").into()),
        }
    }
    if out_dir.is_empty() || sources.is_empty() {
        return Err(
            "usage: dnr-builder --out <dir> [--max-per-file N] --list <url|path>...".into(),
        );
    }

    let mut rules: Vec<Rule> = Vec::new();
    let mut regex_total: usize = 0;
    let mut regex_capped: u64 = 0;
    for src in &sources {
        let text = load_source(src)?;
        let mut stats = ListStats::default();
        let mut in_list: HashSet<(Action, Condition, u32)> = HashSet::new();
        for line in text.lines() {
            stats.lines += 1;
            match parse_line(line) {
                ParseOutcome::Rule(p) => {
                    for rule in finalize_rule(to_rule(*p)) {
                        if rule.condition.regex_filter.is_some() {
                            if regex_total >= MAX_REGEX_RULES {
                                regex_capped += 1;
                                stats.skip.regex_capped += 1;
                                continue;
                            }
                            regex_total += 1;
                        }
                        let key = (rule.action.clone(), rule.condition.clone(), rule.priority);
                        if !in_list.insert(key) {
                            stats.skip.duplicate += 1;
                            continue;
                        }
                        stats.emitted += 1;
                        rules.push(rule);
                    }
                }
                ParseOutcome::Skip(kind) => match kind {
                    SkipKind::Comment => stats.skip.comment += 1,
                    SkipKind::Cosmetic => stats.skip.cosmetic += 1,
                    SkipKind::Unsupported => stats.skip.unsupported += 1,
                    SkipKind::Invalid => stats.skip.invalid += 1,
                    SkipKind::UnsafeGeneric => stats.skip.unsafe_generic += 1,
                },
            }
        }
        println!(
            "{src}: lines={} emitted={} (cosmetic={} comment={} unsupported={} invalid={} unsafe_generic={})",
            stats.lines,
            stats.emitted,
            stats.skip.cosmetic,
            stats.skip.comment,
            stats.skip.unsupported,
            stats.skip.invalid,
            stats.skip.unsafe_generic
        );
    }
    if regex_capped > 0 {
        println!("regex rules capped at {MAX_REGEX_RULES}: dropped {regex_capped}");
    }

    // Deduplicate across lists, preserving order.
    let mut unique: Vec<Rule> = Vec::with_capacity(rules.len());
    let mut global_seen: HashSet<(Action, Condition, u32)> = HashSet::new();
    for rule in rules {
        let key = (rule.action.clone(), rule.condition.clone(), rule.priority);
        if global_seen.insert(key.clone()) {
            unique.push(rule);
        }
    }

    let out = Path::new(&out_dir);
    fs::create_dir_all(out)?;
    let mut manifest: Vec<serde_json::Value> = Vec::new();
    let mut file_idx = 0usize;
    for chunk in unique.chunks(max_per_file) {
        let mut chunk_rules: Vec<Rule> = chunk.to_vec();
        for (i, rule) in chunk_rules.iter_mut().enumerate() {
            rule.id = (i + 1) as u32;
        }
        let id = format!("dnr-{file_idx}");
        let file = format!("dnr-{file_idx}.json");
        let path = out.join(&file);
        fs::write(&path, serde_json::to_vec(&chunk_rules)?)?;
        manifest.push(serde_json::json!({
            "id": id,
            "path": file,
        }));
        file_idx += 1;
    }
    if unique.is_empty() {
        println!("no rules emitted");
        return Ok(());
    }
    fs::write(
        out.join("rule_resources.json"),
        serde_json::to_vec_pretty(&manifest)?,
    )?;
    let regex_rules = unique
        .iter()
        .filter(|r| r.condition.regex_filter.is_some())
        .count();
    let redirect_rules = unique
        .iter()
        .filter(|r| r.action.kind == "redirect")
        .count();
    fs::write(
        out.join("stats.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "totalRules": unique.len(),
            "rulesets": file_idx,
            "maxPerFile": max_per_file,
            "regexRules": regex_rules,
            "redirectRules": redirect_rules,
        }))?,
    )?;
    println!(
        "total: {} unique rules (regex={} redirect={}) -> {} ruleset file(s) of <= {} rules in {}",
        unique.len(),
        regex_rules,
        redirect_rules,
        file_idx,
        max_per_file,
        out.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(line: &str) -> Vec<Rule> {
        match parse_line(line) {
            ParseOutcome::Rule(p) => finalize_rule(to_rule(*p)),
            ParseOutcome::Skip(_) => panic!("expected a rule for {line}"),
        }
    }

    fn rule(line: &str) -> Rule {
        let mut r = rules(line);
        assert_eq!(r.len(), 1, "expected single rule for {line}");
        r.pop().unwrap()
    }

    fn skipped(line: &str) -> bool {
        matches!(parse_line(line), ParseOutcome::Skip(_))
    }

    #[test]
    fn block_rule_with_third_party_and_type() {
        let r = rule("||ads.example.com^$third-party,script");
        assert_eq!(r.action.kind, "block");
        assert_eq!(r.priority, 1);
        assert_eq!(
            r.condition.url_filter.as_deref(),
            Some("||ads.example.com^")
        );
        assert_eq!(r.condition.domain_type.as_deref(), Some("thirdParty"));
        assert_eq!(r.condition.resource_types, Some(vec!["script".to_string()]));
    }

    #[test]
    fn exception_rule_with_domains() {
        let r = rule("@@||example.com/ok.js$domain=site.com|~bad.site.com");
        assert_eq!(r.action.kind, "allow");
        assert_eq!(r.priority, 3);
        assert_eq!(
            r.condition.initiator_domains,
            Some(vec!["site.com".to_string()])
        );
        assert_eq!(
            r.condition.excluded_initiator_domains,
            Some(vec!["bad.site.com".to_string()])
        );
    }

    #[test]
    fn hosts_style_and_bare_domain() {
        assert_eq!(
            rule("0.0.0.0 ads.example.org")
                .condition
                .url_filter
                .as_deref(),
            Some("||ads.example.org^")
        );
        assert_eq!(
            rule("tracker.example.net").condition.url_filter.as_deref(),
            Some("||tracker.example.net^")
        );
    }

    #[test]
    fn important_raises_priority() {
        assert_eq!(rule("||example.com^$important").priority, 4);
    }

    #[test]
    fn skips_unsupported_and_invalid() {
        assert!(skipped("##.ad-banner"));
        assert!(skipped("! comment"));
        assert!(skipped("||ads.example.com^$redirect-rule=noopjs"));
        assert!(skipped("||ads.example.com^$popup"));
        assert!(skipped("||exa|mple.com^"));
        assert!(skipped("||example.com^$domain=bad_domain!.com"));
        assert!(skipped("||example.com^$removeparam=utm_source"));
        assert!(skipped("||ads.example.com^$redirect=doesnotexist"));
    }

    #[test]
    fn csp_rule_becomes_modify_headers() {
        let r = rule("||example.com^$csp=script-src 'none'");
        assert_eq!(r.action.kind, "modifyHeaders");
        let h = r.action.response_headers.as_ref().unwrap();
        assert_eq!(h[0].header, "Content-Security-Policy");
        assert_eq!(h[0].operation, "append");
        assert_eq!(h[0].value, "script-src 'none'");
        assert_eq!(r.condition.url_filter.as_deref(), Some("||example.com^"));
        assert_eq!(
            r.condition.resource_types,
            Some(vec!["main_frame".to_string(), "sub_frame".to_string()])
        );
    }

    #[test]
    fn csp_with_trailing_domain_option() {
        let r = rule("||example.com^$csp=default-src 'self',domain=site.com");
        assert_eq!(
            r.condition.initiator_domains,
            Some(vec!["site.com".to_string()])
        );
        assert_eq!(r.action.kind, "modifyHeaders");
    }

    #[test]
    fn csp_exception_skipped() {
        assert!(skipped("@@||example.com^$csp=script-src 'none'"));
    }

    #[test]
    fn type_exclusions_kept() {
        let r = rule("||cdn.example.com^$~image");
        assert!(r.condition.resource_types.is_none());
        assert_eq!(
            r.condition.excluded_resource_types,
            Some(vec!["image".to_string()])
        );
    }

    #[test]
    fn generic_path_rule_excludes_main_frame_like_ubo() {
        // Generic path filter: uBO does not match top-level document.
        for line in [
            "||yandex.*/clck/",
            "||yandex.ru/clck/",
            "||example.com/ads/banner.js",
            "/path/ads",
        ] {
            let r = rule(line);
            assert!(r.condition.resource_types.is_none(), "{line}");
            let ex = r.condition.excluded_resource_types.unwrap_or_default();
            assert!(ex.contains(&"main_frame".to_string()), "{line} -> {ex:?}");
        }
        // `$~ping` plus default main_frame exclusion.
        let r = rule("||yandex.*/clck/$~ping");
        let ex = r.condition.excluded_resource_types.unwrap_or_default();
        assert!(ex.contains(&"main_frame".to_string()));
        assert!(ex.contains(&"ping".to_string()));
        // `$important` does not change the default non-document scope.
        let r = rule("||example.com/ads/*$important");
        let ex = r.condition.excluded_resource_types.unwrap_or_default();
        assert!(ex.contains(&"main_frame".to_string()));
        // Redirect rules without types also stay off main_frame.
        let r = rule("||example.com/ad.js$redirect=noopjs");
        let ex = r.condition.excluded_resource_types.unwrap_or_default();
        assert!(ex.contains(&"main_frame".to_string()));
    }

    #[test]
    fn domain_only_and_document_rules_keep_main_frame() {
        // Hosts/domain-only filter: uBO implies $document.
        for line in [
            "||ads.example.com^",
            "ads.example.com",
            "0.0.0.0 ads.example.org",
        ] {
            let r = rule(line);
            assert!(
                r.condition.excluded_resource_types.is_none(),
                "{line}: {:?}",
                r.condition.excluded_resource_types
            );
        }
        // `$all` explicitly includes main_frame: finalize_rule splits that into
        // a main_frame blocking-page redirect plus a block for the rest.
        let rs = rules("||example.com/ads/*$all");
        assert!(rs.iter().any(|r| r.action.kind == "redirect"
            && r.condition.resource_types.as_deref() == Some(&["main_frame".to_string()][..])));
        assert!(rs.iter().any(|r| {
            r.action.kind == "block"
                && r.condition
                    .resource_types
                    .as_ref()
                    .is_some_and(|rt| !rt.contains(&"main_frame".to_string()) && !rt.is_empty())
        }));
        assert!(rs.iter().all(|r| {
            !r.condition
                .excluded_resource_types
                .as_ref()
                .is_some_and(|ex| ex.contains(&"main_frame".to_string()))
        }));
        // Allow exceptions keep matching main_frame (needed for unbreak rules).
        let r = rule("@@||example.com/redirect/");
        assert!(r.condition.excluded_resource_types.is_none());
        // Path + negated type gets main_frame exclusion merged.
        let r = rule("||example.com/track/$~image");
        let ex = r.condition.excluded_resource_types.unwrap_or_default();
        assert!(ex.contains(&"main_frame".to_string()));
        assert!(ex.contains(&"image".to_string()));
    }

    #[test]
    fn dnr_urlfilter_anchor_validation() {
        assert!(pattern_anchors_ok("||example.com^"));
        assert!(pattern_anchors_ok("|http://x"));
        assert!(pattern_anchors_ok("foo|"));
        assert!(!pattern_anchors_ok("||a|b"));
        assert!(!pattern_anchors_ok("|"));
    }

    #[test]
    fn regex_memory_budget_rejects_expanded_repeats() {
        // `.{100,}` expands to >100 instructions -> Chrome skips it (2KB compiled limit)
        assert!(regex_compiled_bytes("(https?:\\/\\/)104\\.154\\..{100,}") > REGEX_MEMORY_BUDGET);
        assert!(regex_compiled_bytes("\\/t\\.js\\?site=[0-9a-f]{40}") > REGEX_MEMORY_BUDGET);
        assert!(!regex_is_supported("(https?:\\/\\/)104\\.154\\..{100,}"));
        // short patterns fit
        assert!(
            regex_compiled_bytes("^https?:\\/\\/ads?\\.example\\.com\\/") <= REGEX_MEMORY_BUDGET
        );
        assert!(regex_is_supported("^https?:\\/\\/ads?\\.example\\.com\\/"));
    }

    #[test]
    fn regex_filter_supported_subset() {
        let r = rule(r"/banner\d+\.example\.com\//");
        assert!(r.condition.url_filter.is_none());
        assert_eq!(
            r.condition.regex_filter.as_deref(),
            Some(r"banner\d+\.example\.com\/")
        );
        assert!(skipped(r"/ads(?=\.example)/"));
        assert!(skipped(r"/(ad)\1/"));
    }

    #[test]
    fn redirect_uses_local_noop_resource() {
        let r = rule("||example.com/ad.js$script,redirect=noopjs");
        assert_eq!(r.action.kind, "redirect");
        assert_eq!(r.priority, 2);
        assert_eq!(
            r.action
                .redirect
                .as_ref()
                .map(|x| x.extension_path.as_str()),
            Some("/redirect/noop.js")
        );
    }

    #[test]
    fn document_blocks_become_blocking_page_redirect() {
        let rs = rules("||evil.example.com^$document");
        assert_eq!(rs.len(), 1);
        assert_eq!(rs[0].action.kind, "redirect");
        assert_eq!(
            rs[0]
                .action
                .redirect
                .as_ref()
                .map(|x| x.extension_path.as_str()),
            Some("/blocked.html")
        );
        assert_eq!(
            rs[0].condition.resource_types,
            Some(vec!["main_frame".to_string()])
        );

        let rs = rules("||evil.example.com^$document,script");
        assert_eq!(rs.len(), 2);
        assert!(rs.iter().any(|r| r.action.kind == "block"));
        assert!(rs.iter().any(|r| r.action.kind == "redirect"));
    }

    #[test]
    fn unsafe_generic_short_patterns_skipped() {
        assert!(skipped("&rb="));
        assert!(skipped("$ad"));
        assert!(!skipped("&rb=&uuid="));
    }
}
