use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DesktopProvider {
    Openai,
    Gemini,
    Grok,
    Deepseek,
    Anthropic,
    Mixed,
    Other,
    Media,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesktopTarget {
    Codex,
    Traecode,
    Workbuddy,
}

#[derive(Debug, Serialize)]
pub struct DesktopModelCatalog {
    pub models: Vec<String>,
    pub recommended: Vec<String>,
}

impl DesktopProvider {
    pub fn from_group(platform: &str, name: &str) -> Self {
        let name = name.trim().to_ascii_lowercase();
        if [
            "视频",
            "視頻",
            "視訊",
            "影片",
            "video",
            "sora",
            "veo",
            "seedance",
            "minimax-h3",
        ]
        .iter()
        .any(|s| name.contains(s))
        {
            return Self::Media;
        }
        // A group with image capability may also carry chat models. Filter the
        // actual IDs unless this is a dedicated media destination.
        if matches!(
            name.as_str(),
            "生图"
                | "生圖"
                | "绘图"
                | "音频"
                | "语音"
                | "image"
                | "audio"
                | "gpt-image"
                | "nano-banana"
        ) || [
            "图片专用",
            "生图专用",
            "音频专用",
            "image only",
            "image-only",
            "audio only",
            "audio-only",
        ]
        .iter()
        .any(|s| name.contains(s))
        {
            return Self::Media;
        }
        match platform.trim().to_ascii_lowercase().as_str() {
            "openai" => Self::Openai,
            "anthropic" => Self::Anthropic,
            "gemini" => Self::Gemini,
            "grok" => Self::Grok,
            "deepseek" => Self::Deepseek,
            "antigravity" | "composite" => Self::Mixed,
            "video" | "image" | "audio" => Self::Media,
            _ => Self::Other,
        }
    }

    pub fn supports(self, target: DesktopTarget) -> bool {
        match target {
            DesktopTarget::Codex => self == Self::Openai,
            DesktopTarget::Traecode => !matches!(self, Self::Media | Self::Other),
            DesktopTarget::Workbuddy => self != Self::Media,
        }
    }

    pub fn catalog(self, target: DesktopTarget, raw: Vec<String>) -> DesktopModelCatalog {
        let mut groups = std::collections::BTreeMap::<Self, Vec<_>>::new();
        if self.supports(target) {
            for id in raw {
                let id = id.trim();
                let Some((family, rank)) = text_model(id) else {
                    continue;
                };
                if self != Self::Mixed && self != family {
                    continue;
                }
                if target == DesktopTarget::Codex && !id.to_ascii_lowercase().starts_with("gpt-") {
                    continue;
                }
                groups
                    .entry(family)
                    .or_default()
                    .push((std::cmp::Reverse(rank), id.to_owned()));
            }
        }
        let mut recommended = Vec::new();
        let mut alternatives = Vec::new();
        for entries in groups.values_mut() {
            entries.sort_unstable();
            entries.dedup();
            let mut ids = entries.drain(..).map(|(_, id)| id);
            recommended.extend(ids.next());
            alternatives.extend(ids);
        }
        let mut models = recommended.clone();
        models.extend(alternatives);
        DesktopModelCatalog {
            models,
            recommended,
        }
    }
}

// Gateway listings do not carry release dates. Compare numeric versions first,
// then prefer the general text variant and its rolling ID over dated snapshots.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    major: u32,
    minor: u32,
    omni: bool,
    stable: bool,
    variant: u8,
    rolling: bool,
    snapshot: u32,
}

fn text_model(id: &str) -> Option<(DesktopProvider, Rank)> {
    use DesktopProvider::*;
    if !super::codex_model_config::valid_model_id(id)
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._/:+".contains(&b))
        || id.split('/').any(|part| part.is_empty() || part == "..")
    {
        return None;
    }
    let lower = id.to_ascii_lowercase();
    let normalized = lower.replace(['_', '.', ':', '+'], "-");
    if normalized.contains("vision-only") || normalized.contains("preview-only") {
        return None;
    }
    if lower.split(['-', '_', '.', ':', '/', '+']).any(|s| {
        matches!(
            s,
            "image"
                | "images"
                | "imagine"
                | "video"
                | "banana"
                | "veo"
                | "sora"
                | "audio"
                | "tts"
                | "stt"
                | "speech"
                | "transcribe"
                | "transcription"
                | "whisper"
                | "realtime"
                | "live"
                | "music"
                | "embed"
                | "embedding"
                | "embeddings"
                | "reranker"
                | "rerank"
                | "moderation"
                | "reserve"
                | "search"
                | "auto"
                | "review"
                | "computer"
                | "robotics"
                | "deepresearch"
                | "research"
                | "previewonly"
                | "imagen"
                | "visiononly"
                | "nativeaudio"
        )
    }) {
        return None;
    }
    // Namespaced identifiers are sent to TRAE verbatim. Only use the final
    // component for recognizing the family and version.
    let leaf = lower.rsplit('/').next()?;
    let (prefix, suffix) = match leaf.split('-').next()? {
        "o1" | "o3" | "o4" => ("gpt", &leaf[1..]),
        _ => leaf.split_once('-')?,
    };
    let family = match prefix {
        "gpt" => Openai,
        "gemini" => Gemini,
        "grok" => Grok,
        "deepseek" => Deepseek,
        "claude" => Anthropic,
        _ => return None,
    };
    let mut parts = suffix.split(['-', '.', '_', ':', '+']).peekable();
    if family == Anthropic
        && matches!(
            parts.peek(),
            Some(&("opus" | "sonnet" | "haiku" | "fable" | "mythos"))
        )
    {
        parts.next();
    }
    let alias = suffix.strip_suffix("-latest").unwrap_or(suffix);
    let known_alias = matches!(
        (family, alias),
        (Anthropic, "opus" | "sonnet" | "haiku" | "fable" | "mythos")
            | (Gemini, "pro" | "flash" | "flash-lite")
            | (Deepseek, "chat" | "reasoner" | "flash")
    );
    let first = if known_alias { "0" } else { parts.next()? };
    let version = match (family, first) {
        (Grok, "code") if suffix.starts_with("code-fast-") => "0",
        (Openai, "oss") => "0",
        (Deepseek, _) => first.trim_start_matches(['v', 'r']),
        (Openai, "4o") => "4",
        _ => first,
    };
    let major = version.parse::<u32>().ok()?;
    let mut minor = parts
        .next()
        .filter(|s| s.len() <= 3)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    // Grok 4.20 is the older 4.2 series, including its 0309 snapshots.
    if family == Grok && major == 4 && minor == 20 {
        minor = 2;
    }
    let tokens: Vec<_> = suffix.split(['-', '_', ':', '+']).collect();
    let has = |s| tokens.contains(&s);
    let variant = if has("mini") || has("nano") || has("lite") || has("haiku") {
        0
    } else if has("astra") || has("neon") || has("opus") || has("pro") {
        4
    } else if has("sol") || has("hydrogen") || has("sonnet") {
        3
    } else if has("carbon") || has("terra") || has("flash") {
        2
    } else {
        1
    };
    let snapshot = snapshot_date(&tokens);
    Some((
        family,
        Rank {
            major,
            minor,
            omni: family == Openai && first == "4o",
            stable: !has("preview") && !has("experimental") && !has("exp"),
            variant,
            rolling: snapshot == 0,
            snapshot,
        },
    ))
}

fn snapshot_date(tokens: &[&str]) -> u32 {
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    for (i, token) in tokens.iter().enumerate() {
        if !matches!(token.len(), 4 | 8) || !digits(token) {
            continue;
        }
        if token.len() == 4 {
            if let [month, day, ..] = &tokens[i + 1..] {
                if month.len() == 2 && day.len() == 2 && digits(month) && digits(day) {
                    return format!("{token}{month}{day}").parse().unwrap_or(0);
                }
            }
        }
        return token.parse().unwrap_or(0);
    }
    if let [.., month, day] = tokens {
        if month.len() == 2 && day.len() == 2 && digits(month) && digits(day) {
            return format!("{month}{day}").parse().unwrap_or(0);
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::{DesktopProvider as Provider, DesktopTarget::*};

    fn ids(models: &[&str]) -> Vec<String> {
        models.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn configured_text_groups_recommend_one_current_model_and_never_cross_providers() {
        for (platform, name, expected, extra) in [
            ("openai", "chatgpt ", "gpt-6.3-astra", "gpt-6.2-sol"),
            ("gemini", "gemini-官key", "gemini-4-neon", "gemini-4-carbon"),
            ("grok", "gork", "grok-4.7", "grok-4.6"),
            (
                "deepseek",
                "Deepseek",
                "deepseek-v4.1-flash",
                "deepseek-v4.1-flash-1214",
            ),
            ("anthropic", "ccmax", "claude-opus-5-6", "claude-sonnet-5-6"),
        ] {
            let provider = Provider::from_group(platform, name);
            let foreign = if platform == "openai" {
                "grok-4.7"
            } else {
                "gpt-9"
            };
            let raw = ids(&[
                foreign,
                extra,
                expected,
                expected,
                "minimax-h3",
                "gemini-nano-banana-3",
            ]);
            let trae = provider.catalog(Traecode, raw.clone());
            assert_eq!(trae.recommended, [expected], "{platform}");
            assert_eq!(trae.models, [expected, extra], "{platform}");
            let codex = provider.catalog(Codex, raw);
            if platform == "openai" {
                assert_eq!(codex.recommended, [expected]);
                assert_eq!(codex.models, [expected, extra]);
            } else {
                assert!(codex.models.is_empty(), "{platform}");
            }
        }
    }

    #[test]
    fn image_capable_groups_keep_their_text_models_and_distinguish_gpt_generations() {
        for name in ["GPT Text + Image", "GPT 文本与生图", "GPT + Image"] {
            let provider = Provider::from_group("openai", name);
            assert!(provider.supports(Workbuddy));
            for target in [Codex, Traecode] {
                let mut raw = ids(&["gpt-4", "gpt-image-2", "gpt-4o"]);
                let catalog = provider.catalog(target, raw.clone());
                assert_eq!(catalog.recommended, ["gpt-4o"]);
                assert_eq!(catalog.models, ["gpt-4o", "gpt-4"]);
                raw.push("gpt-4.1".to_owned());
                assert_eq!(provider.catalog(target, raw).recommended, ["gpt-4.1"]);
            }
        }
    }

    #[test]
    fn grok_coding_ids_are_selectable_without_overriding_versioned_chat_models() {
        let mut raw = ids(&["grok-code-fast-1", "grok-vision-beta", "grok-imagine-video"]);
        let catalog = Provider::Grok.catalog(Traecode, raw.clone());
        assert_eq!(catalog.models, ["grok-code-fast-1"]);
        assert_eq!(catalog.recommended, ["grok-code-fast-1"]);
        raw.push("grok-4.7".to_owned());
        assert_eq!(
            Provider::Grok.catalog(Traecode, raw).recommended,
            ["grok-4.7"]
        );
    }

    #[test]
    fn unversioned_text_aliases_remain_selectable_below_versioned_models() {
        for (provider, alias, current) in [
            (Provider::Anthropic, "claude-sonnet", "claude-sonnet-5-6"),
            (Provider::Anthropic, "claude-opus-latest", "claude-opus-5-6"),
            (Provider::Gemini, "gemini-pro", "gemini-4-neon"),
            (Provider::Gemini, "gemini-flash", "gemini-3.8-flash"),
        ] {
            assert_eq!(
                provider.catalog(Traecode, ids(&[alias])).recommended,
                [alias]
            );
            let catalog = provider.catalog(Traecode, ids(&[alias, current]));
            assert_eq!(catalog.models, [current, alias]);
            assert_eq!(catalog.recommended, [current]);
        }
    }

    #[test]
    fn reasoning_aliases_are_trae_only_and_deepseek_flash_survives_discovery() {
        let raw = ids(&["o3", "o3-mini", "o4-mini", "o3-deep-research"]);
        let catalog = Provider::Openai.catalog(Traecode, raw.clone());
        assert_eq!(catalog.recommended, ["o4-mini"]);
        assert_eq!(catalog.models, ["o4-mini", "o3", "o3-mini"]);
        assert!(Provider::Openai.catalog(Codex, raw).models.is_empty());
        assert_eq!(
            Provider::Deepseek
                .catalog(Traecode, ids(&["deepseek-flash"]))
                .recommended,
            ["deepseek-flash"]
        );
    }

    #[test]
    fn dated_snapshots_and_rolling_text_aliases_prefer_the_current_model() {
        let previews = ids(&[
            "gemini-2.5-pro-preview-05-06",
            "gemini-2.5-pro-preview-06-05",
        ]);
        assert_eq!(
            Provider::Gemini.catalog(Traecode, previews).recommended,
            ["gemini-2.5-pro-preview-06-05"]
        );
        let snapshots = ids(&["gpt-4o-2024-05-13", "gpt-4o-2024-11-20"]);
        for target in [Codex, Traecode] {
            assert_eq!(
                Provider::Openai
                    .catalog(target, snapshots.clone())
                    .recommended,
                ["gpt-4o-2024-11-20"]
            );
        }
        let aliases = ids(&[
            "gemini-pro-latest",
            "gemini-flash-latest",
            "gemini-flash-lite-latest",
        ]);
        let catalog = Provider::Gemini.catalog(Traecode, aliases.clone());
        assert_eq!(catalog.models, aliases);
        assert_eq!(catalog.recommended, ["gemini-pro-latest"]);
    }

    #[test]
    fn video_groups_never_offer_even_a_misleading_text_catalog() {
        for (platform, name) in [
            ("openai", "GPT 視訊"),
            ("composite", "md视频"),
            ("openai", "GPT 视频"),
            ("grok", "X Video"),
            ("openai", "gpt-image"),
            ("gemini", "Veo 生图"),
            ("openai", "SORA"),
        ] {
            let provider = Provider::from_group(platform, name);
            for target in [Codex, Traecode, Workbuddy] {
                assert!(!provider.supports(target), "{name}");
                assert!(provider
                    .catalog(target, ids(&["gpt-6.3-astra", "grok-4.7"]))
                    .models
                    .is_empty());
            }
        }
    }

    #[test]
    fn non_text_and_router_placeholders_are_never_manually_selectable() {
        let raw = ids(&[
            "gpt-image-2.6-flare",
            "gpt-reserve",
            "gpt-6-video",
            "gpt-6-vision-only",
            "gpt-6-vision_only",
            "gemini-4-preview-only",
            "gpt-6-realtime",
            "gpt-4o-mini-tts",
            "gpt-6-transcribe",
            "gpt-6-audio",
            "gpt-5-embedding",
            "gpt-6-search-preview",
            "gpt-6-moderation",
            "gpt-6-*",
            "gpt-6\nfoo",
            "gpt-auto",
            "grok-imagine-video",
            "grok-4-image",
            "gemini-3.1-flash-image-preview",
            "google/gemini-nano-banana-3",
            "gemini-2.5-flash-native-audio",
            "gemini-live-2.5",
            "deepseek-rerank",
            "minimax-h3",
            "veo-3",
            "claude-auto",
            "unknown",
            "codex-auto-review",
        ]);
        for provider in [Provider::Mixed, Provider::Openai] {
            for target in [Codex, Traecode] {
                let result = provider.catalog(target, raw.clone());
                assert!(result.models.is_empty(), "{:?}", result.models);
                assert!(result.recommended.is_empty());
            }
        }
    }

    #[test]
    fn a_mixed_key_recommends_per_provider_with_exact_slugs_and_numeric_versions() {
        let mut raw = ids(&[
            "gpt-6.9-sol",
            "openai/gpt-6.10-astra",
            "gpt-6.10-mini",
            "x-ai/grok-4.7",
            "grok-4.20-0309-reasoning",
            "grok-4.6",
            "claude-opus-4-5-20251101",
            "anthropic/claude-sonnet-5-6",
            "google/gemini-3.8-flash",
            "gemini-3.8-flash-preview",
            "deepseek-v4-pro-0813",
        ]);
        let first = Provider::Mixed.catalog(Traecode, raw.clone());
        raw.reverse();
        let second = Provider::Mixed.catalog(Traecode, raw);
        assert_eq!(first.recommended, second.recommended);
        assert_eq!(first.models, second.models);
        assert_eq!(first.recommended.len(), 5);
        assert!(first.models.starts_with(&first.recommended));
        for expected in [
            "openai/gpt-6.10-astra",
            "x-ai/grok-4.7",
            "anthropic/claude-sonnet-5-6",
            "google/gemini-3.8-flash",
            "deepseek-v4-pro-0813",
        ] {
            assert!(
                first.recommended.iter().any(|s| s == expected),
                "{expected}"
            );
        }
        assert!(!Provider::Mixed.supports(Codex));
        assert!(Provider::Openai
            .catalog(Codex, ids(&["openai/gpt-6.10-astra"]))
            .models
            .is_empty());
    }
}
