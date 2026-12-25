//! Reader View extraction and the Shields rules snapshot.
//!
//! Websites load in native Tauri child browser views; there is no web
//! preview and no proxy. This module only fetches a page the user asked
//! Reader View for (public addresses only) and extracts its article text.

use crate::filters::FilterEngine;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, USER_AGENT};
use serde_json::Value;
use std::net::ToSocketAddrs;
use std::sync::OnceLock;
use std::time::Duration;

const MAX_BYTES: usize = 20 * 1024 * 1024;

pub struct ReaderEngine {
    trackers: FilterEngine,
    client: reqwest::blocking::Client,
}

impl ReaderEngine {
    pub fn new() -> Self {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_millis(18000))
            .connect_timeout(Duration::from_millis(6000))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(8)
            .redirect(reqwest::redirect::Policy::limited(5))
            .user_agent(
                // Match the platform the app actually runs on: a Linux UA sent
                // from a Windows desktop is an obvious bot signal, and search
                // engines key their challenge pages off exactly that mismatch.
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            )
            .build()
            .expect("failed to build HTTP client");
        ReaderEngine {
            trackers: FilterEngine::from_bundled_rules(),
            client,
        }
    }

    /// Public-address check for Reader View fetches.
    fn is_public_ip(addr: &str) -> bool {
        if let Ok(ip) = addr.parse::<std::net::Ipv4Addr>() {
            let [a, b, _c, _d] = ip.octets();
            return !(a == 0
                || a == 10
                || a == 127
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && (b == 168 || b == 0))
                || (a == 198 && (b == 18 || b == 19))
                || (a == 198 && b == 51)
                || (a == 203 && b == 0)
                || (a == 192 && b == 88));
        }
        if let Ok(ip) = addr.parse::<std::net::Ipv6Addr>() {
            if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() || ip.is_unicast_link_local() {
                return false;
            }
            if ip.segments()[0] == 0x2001 && ip.segments()[1] == 0x0db8 {
                return false;
            }
            if (0xfc00..=0xfdff).contains(&ip.segments()[0]) {
                return false;
            }
            if let Some(v4) = ip.to_ipv4_mapped() {
                return Self::is_public_ip(&v4.to_string());
            }
            return true;
        }
        false
    }

    fn validate_target(target: &str) -> Result<url::Url, String> {
        let u = url::Url::parse(target).map_err(|_| "Invalid website address.".to_string())?;
        if u.scheme() != "http" && u.scheme() != "https" {
            return Err("Only HTTP and HTTPS websites can be read.".to_string());
        }
        if !u.username().is_empty() || u.password().is_some() {
            return Err("URLs containing credentials are not allowed.".to_string());
        }
        let host = u.host_str().unwrap_or("").to_lowercase();
        {
            let addrs: Vec<std::net::IpAddr> = if host.parse::<std::net::IpAddr>().is_ok() {
                vec![host.parse().unwrap()]
            } else {
                (host.as_str(), 0)
                    .to_socket_addrs()
                    .map(|it| it.map(|a| a.ip()).collect())
                    .unwrap_or_default()
            };
            if addrs.is_empty() || !addrs.iter().any(|a| Self::is_public_ip(&a.to_string())) {
                return Err("Private and local network addresses are blocked.".to_string());
            }
        }
        Ok(u)
    }

    pub fn fetch_remote(&self, target_url: &str, sec_gpc: &str, dnt: &str) -> Result<FetchResult, String> {
        let url = Self::validate_target(target_url)?;
        let mut headers = HeaderMap::new();
        headers.insert(
            USER_AGENT,
            HeaderValue::from_static(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            ),
        );
        headers.insert(
            "accept",
            HeaderValue::from_static("text/html,application/xhtml+xml,image/avif,image/webp,*/*;q=0.8"),
        );
        headers.insert("accept-language", HeaderValue::from_static("en-US,en;q=0.9"));
        if !sec_gpc.is_empty() {
            headers.insert("sec-gpc", HeaderValue::from_str(sec_gpc).unwrap_or(HeaderValue::from_static("1")));
        }
        if !dnt.is_empty() {
            headers.insert("dnt", HeaderValue::from_str(dnt).unwrap_or(HeaderValue::from_static("1")));
        }

        let resp = self
            .client
            .get(url.clone())
            .headers(headers)
            .send()
            .map_err(|e| format!("Could not reach this site. ({e})"))?;

        let status = resp.status().as_u16();
        let final_url = resp.url().to_string();
        if resp.content_length().unwrap_or(0) > MAX_BYTES as u64 {
            return Err("This resource is too large for Reader View (20 MB limit).".to_string());
        }
        let header_map = resp.headers().clone();
        let body = resp
            .bytes()
            .map_err(|e| format!("Could not read the website response. ({e})"))?;
        if body.len() > MAX_BYTES {
            return Err("This resource is too large for Reader View (20 MB limit).".to_string());
        }
        Ok(FetchResult {
            status,
            headers: header_map,
            body: body.to_vec(),
            final_url,
        })
    }

    /// Reader View article extraction .
    pub fn extract_article(&self, html: &str, url: &str) -> (String, String, String) {
        let text: String = html.chars().take(4 * 1024 * 1024).collect();
        let title_raw = first_group(&h1_re(), &text)
            .or_else(|| first_group(&title_tag_re(), &text))
            .unwrap_or("Article");
        let title = decode_entities(&strip_tags(title_raw)).trim().to_string();
        let body = first_group(&article_re(), &text)
            .or_else(|| first_group(&main_re(), &text))
            .or_else(|| first_group(&body_re(), &text))
            .unwrap_or(&text);
        let mut cleaned = remove_block_elements(body);
        cleaned = block_close_re().replace_all(&cleaned, "\n\n").to_string();
        cleaned = tag_any_re().replace_all(&cleaned, "").to_string();
        cleaned = decode_entities(&cleaned);
        cleaned = collapse_ws(&cleaned);
        let cleaned = cleaned.trim().to_string();
        let cleaned: String = cleaned.chars().take(120_000).collect();
        (
            title.chars().take(500).collect(),
            cleaned,
            url.to_string(),
        )
    }

}

impl Default for ReaderEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl ReaderEngine {
    /// Rules summary served at /api/filters for Shields counts.
    pub fn rules_snapshot(&self) -> Value {
        serde_json::json!({
            "rules": self.trackers.stats,
            "generatedAt": crate::state::now_stamp(),
        })
    }
}

#[derive(Debug)]
pub struct FetchResult {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
    pub final_url: String,
}

pub fn host_of(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
        .unwrap_or_default()
}

fn decode_entities(text: &str) -> String {
    let named: [(&str, &str); 12] = [
        ("amp", "&"),
        ("lt", "<"),
        ("gt", ">"),
        ("quot", "\""),
        ("apos", "'"),
        ("nbsp", " "),
        ("mdash", "—"),
        ("ndash", "–"),
        ("hellip", "…"),
        ("rsquo", "’"),
        ("lsquo", "‘"),
        ("rdquo", "”"),
    ];
    entity_re()
        .replace_all(text, |caps: &regex::Captures| {
            let entity = caps.get(1).unwrap().as_str();
            if let Some(rest) = entity.strip_prefix('#') {
                let (radix, digits) = if rest.starts_with(['x', 'X']) {
                    (16, &rest[1..])
                } else {
                    (10, rest)
                };
                if let Ok(n) = u32::from_str_radix(digits, radix) {
                    if n > 0 && n <= 0x10FFFF {
                        return char::from_u32(n).unwrap_or('\u{FFFD}').to_string();
                    }
                }
                return caps.get(0).unwrap().as_str().to_string();
            }
            named
                .iter()
                .find(|(k, _)| *k == entity)
                .map(|(_, v)| v.to_string())
                .unwrap_or_else(|| caps.get(0).unwrap().as_str().to_string())
        })
        .to_string()
}

fn strip_tags(s: &str) -> String {
    tag_any_re().replace_all(s, "").to_string()
}

fn remove_block_elements(s: &str) -> String {
    // The Node pattern `<(name)\b[^>]*>.*?</\1>` closes each block with a
    // backreference, which the regex crate cannot express — expand it into one
    // pattern per tag so every closing tag still only matches its own opener.
    let mut out = s.to_string();
    for name in BLOCK_REMOVE_TAGS {
        let re = Regex::new(&format!(r"(?is)<{name}\b[^>]*>.*?</{name}>"))
            .expect("static block-removal pattern");
        out = re.replace_all(&out, "").to_string();
    }
    out
}

fn collapse_ws(s: &str) -> String {
    let mut collapsed = String::with_capacity(s.len());
    let mut prev_space = false;
    for c in s.chars() {
        if c == ' ' || c == '\t' || c == '\r' {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(c);
            prev_space = false;
        }
    }
    let mut out = String::with_capacity(collapsed.len());
    let mut newline_run = 0;
    for c in collapsed.chars() {
        if c == '\n' {
            newline_run += 1;
            if newline_run <= 2 {
                out.push(c);
            }
        } else {
            newline_run = 0;
            out.push(c);
        }
    }
    out
}

fn first_group<'a>(re: &Regex, text: &'a str) -> Option<&'a str> {
    let caps = re.captures(text)?;
    Some(caps.get(1).unwrap().as_str())
}

fn entity_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);").unwrap())
}
fn tag_any_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<[^>]*>").unwrap())
}
fn block_close_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)<(br|/p|/div|/h[1-6]|/li|/blockquote|/section)[^>]*>").unwrap())
}
fn h1_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<h1\b[^>]*>(.*?)</h1>").unwrap())
}
fn title_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap())
}
fn article_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<article\b[^>]*>(.*?)</article>").unwrap())
}
fn main_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<main\b[^>]*>(.*?)</main>").unwrap())
}
fn body_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<body\b[^>]*>(.*?)</body>").unwrap())
}
/// Element names whose entire `<name>…</name>` block is stripped in reader
/// view (port of the Node `blockRemoveRe`).
const BLOCK_REMOVE_TAGS: [&str; 11] = [
    "script",
    "style",
    "nav",
    "header",
    "footer",
    "aside",
    "form",
    "noscript",
    "svg",
    "iframe",
    "button",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_lazy_pattern_compiles() {
        for re in [entity_re(), tag_any_re(), block_close_re(), h1_re(), title_tag_re(), article_re(), main_re(), body_re()] {
            let _ = re.is_match("");
        }
        let _ = remove_block_elements("<nav></nav>");
    }

    #[test]
    fn block_removal_drops_whole_elements() {
        assert_eq!(remove_block_elements("<nav>A</nav>B"), "B");
        assert_eq!(remove_block_elements("<nav><form>x</form></nav>"), "");
        assert_eq!(remove_block_elements("<nav>unclosed"), "<nav>unclosed");
        assert_eq!(remove_block_elements("plain text"), "plain text");
        assert_eq!(remove_block_elements("<SCRIPT>a</script>"), "");
    }

    #[test]
    fn extract_article_reads_title_and_body() {
        let engine = ReaderEngine::new();
        let (title, text, url) = engine.extract_article(
            "<html><head><title>T</title></head><body><article><h1>Hello</h1><p>World &amp; friends.</p><script>x</script></article></body></html>",
            "https://example.com/a",
        );
        assert_eq!(title, "Hello");
        assert!(text.contains("World & friends."), "{text}");
        assert_eq!(url, "https://example.com/a");
    }
}
