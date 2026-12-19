//! Windows parser outcomes for the vendored mirror manifests.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use codex_win_engine::manifest::parse_manifest_for_arch;

struct ExpectedX64 {
    package_version: &'static str,
    package_moniker: &'static str,
    download_architecture: Option<&'static str>,
}

const PREPARED: ExpectedX64 = ExpectedX64 {
    package_version: "1.2.3.4",
    package_moniker: "OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0",
    download_architecture: Some("x64"),
};
const LATEST: ExpectedX64 = ExpectedX64 {
    package_version: "26.924.2738.0",
    package_moniker: "OpenAI.Codex_26.924.2738.0_x64__2p2nqsd0c76g0",
    download_architecture: Some("x64"),
};

const ACCEPTED: &[(&str, ExpectedX64)] = &[
    (
        "stable/architectures-x64-only-no-top-level-fallback.json",
        PREPARED,
    ),
    ("stable/fixture-prepare-arm64-drift.json", PREPARED),
    ("stable/fixture-prepare-arm64-preserved.json", PREPARED),
    ("stable/fixture-prepare-backend-unavailable.json", PREPARED),
    ("stable/fixture-prepare-complete.json", PREPARED),
    (
        "stable/legacy-schema-v2-top-level-only.json",
        ExpectedX64 {
            package_version: "26.602.3474.0",
            package_moniker: "OpenAI.Codex_26.602.3474.0_x64__2p2nqsd0c76g0",
            download_architecture: None,
        },
    ),
    ("stable/live-latest.json", LATEST),
    (
        "stable/release-26.903.71938.json",
        ExpectedX64 {
            package_version: "26.903.9818.0",
            package_moniker: "OpenAI.Codex_26.903.9818.0_x64__2p2nqsd0c76g0",
            download_architecture: Some("x64"),
        },
    ),
    (
        "stable/release-26.917.61114-prerelease.json",
        ExpectedX64 {
            package_version: "26.917.6896.0",
            package_moniker: "OpenAI.Codex_26.917.6896.0_x64__2p2nqsd0c76g0",
            download_architecture: Some("x64"),
        },
    ),
    ("stable/release-26.924.22138.json", LATEST),
    // The publishing schema is stricter. The parser falls back to the top-level
    // version and passes through the selected architecture's moniker unchanged.
    ("invalid/downloadable-arch-missing-version.json", LATEST),
    (
        "invalid/package-moniker-bad-chars.json",
        ExpectedX64 {
            package_moniker: "not a valid moniker!!",
            ..LATEST
        },
    ),
];

const REJECTED: &[(&str, Option<&str>)] = &[
    (
        "beta/beta-emergency-schema-v1.json",
        Some("unsupported schemaVersion"),
    ),
    ("linux-preview/fixture-linux-preview-finalize.json", None),
    ("linux-preview/linux-preview-26.803.81509.json", None),
    (
        "invalid/architectures-x64-missing.json",
        Some("missing Windows version"),
    ),
    (
        "invalid/architectures-x64-not-downloadable-no-fallback.json",
        Some("Windows x64 package is not available"),
    ),
    (
        "invalid/architectures-x64-not-downloadable-with-top-level-fallback.json",
        Some("Windows x64 package is not available"),
    ),
    ("invalid/content-length-as-string.json", None),
    ("invalid/missing-schema-version.json", None),
    ("invalid/missing-windows-source.json", None),
    (
        "invalid/no-package-moniker-anywhere.json",
        Some("missing Windows packageMoniker"),
    ),
    ("invalid/schema-version-not-integer.json", None),
];

fn fixture_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/contracts/release-manifest/fixtures")
}

fn fixture(name: &str) -> String {
    fs::read_to_string(fixture_root().join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

#[test]
fn every_vendored_manifest_has_a_parser_expectation() {
    let root = fixture_root();
    let mut pending = vec![root.clone()];
    let mut expected: BTreeSet<_> = ACCEPTED
        .iter()
        .map(|(name, _)| root.join(name))
        .chain(REJECTED.iter().map(|(name, _)| root.join(name)))
        .collect();
    assert_eq!(
        expected.len(),
        ACCEPTED.len() + REJECTED.len(),
        "duplicate parser expectation"
    );

    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                pending.push(path);
            } else if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
            {
                assert!(
                    expected.remove(&path),
                    "missing parser expectation for {}",
                    path.display()
                );
            }
        }
    }
    assert!(expected.is_empty(), "missing fixture files: {expected:?}");
}

#[test]
fn accepted_manifests_select_the_expected_x64_package() {
    for (name, expected) in ACCEPTED {
        let release = parse_manifest_for_arch(&fixture(name), Some("x64"))
            .unwrap_or_else(|e| panic!("{name}: expected a Windows package, got {e}"));
        assert_eq!(
            release.package_version, expected.package_version,
            "{name}: package_version"
        );
        assert_eq!(
            release.package_moniker, expected.package_moniker,
            "{name}: package_moniker"
        );
        assert_eq!(
            release.download_architecture.as_deref(),
            expected.download_architecture,
            "{name}: download_architecture"
        );
    }
}

#[test]
fn unsuitable_manifests_cannot_supply_a_windows_package() {
    for &(name, reason) in REJECTED {
        let err = parse_manifest_for_arch(&fixture(name), Some("x64")).expect_err(name);
        if let Some(message) = reason {
            assert!(
                err.to_string().contains(message),
                "{name}: expected {message:?}, got {err}"
            );
        }
    }
}

#[test]
fn arm64_requests_reject_rollout_drift_but_accept_preserved_builds() {
    let drift = fixture("stable/fixture-prepare-arm64-drift.json");
    let err = parse_manifest_for_arch(&drift, Some("arm64")).unwrap_err();
    assert!(
        err.to_string()
            .contains("Windows arm64 package is not available"),
        "unexpected error: {err}"
    );

    let preserved = fixture("stable/fixture-prepare-arm64-preserved.json");
    let ok = parse_manifest_for_arch(&preserved, Some("arm64")).unwrap();
    assert_eq!(ok.package_version, "1.2.4.4");
    assert_eq!(
        ok.package_moniker,
        "OpenAI.Codex_1.2.4.4_arm64__2p2nqsd0c76g0"
    );
    assert_eq!(ok.download_architecture.as_deref(), Some("arm64"));
}
