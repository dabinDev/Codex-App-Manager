import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..");
const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]).status === 0;

describe("signed Windows distribution contract", () => {
  it("exposes only the fail-closed delivery script as the distribution command", async () => {
    const packageJson = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
    expect(packageJson.scripts["windows:distribute"]).toBe(
      "pwsh -NoProfile -File scripts/build-windows-distributable.ps1",
    );

    const script = await readFile(
      join(repoRoot, "scripts", "build-windows-distributable.ps1"),
      "utf8",
    );
    expect(script).toContain("-Mode required");
    expect(script.indexOf('"sign-verify"')).toBeLessThan(script.indexOf("Copy-ToVerifiedArchive"));
    expect(script.indexOf("Copy-ToVerifiedArchive")).toBeLessThan(
      script.indexOf("Publish-VerifiedDelivery"),
    );
    expect(script).toContain("build --no-bundle --target $rustTarget");
    expect(script).toContain("bundle --bundles nsis --target $rustTarget");
    expect(script).toContain('Join-Path $targetRoot "codex-app-manager.exe"');
    expect(script).toContain("[Diagnostics.FileVersionInfo]::GetVersionInfo");

    const signMain = script.indexOf("-Path $mainExecutable.FullName");
    const bundle = script.indexOf("bundle --bundles nsis");
    const signInstaller = script.indexOf("-Path $installer.FullName");
    expect(signMain).toBeGreaterThan(-1);
    expect(signMain).toBeLessThan(bundle);
    expect(bundle).toBeLessThan(signInstaller);
    expect(script.lastIndexOf("verify-windows-authenticode.ps1")).toBeGreaterThan(
      script.indexOf("Copy-ToVerifiedArchive"),
    );
  });

  it("signs Authenticode bytes before producing the updater signature", async () => {
    const workflow = await readFile(join(repoRoot, ".github", "workflows", "release.yml"), "utf8");
    const authenticode = workflow.indexOf("sign-windows-authenticode.ps1");
    const updater = workflow.indexOf('npx tauri signer sign "$exe"');
    expect(authenticode).toBeGreaterThan(-1);
    expect(authenticode).toBeLessThan(updater);
    expect(workflow).toContain("-Mode $env:AUTHENTICODE_MODE");
  });

  it("requires an exact non-empty signer subject for distributable output", async () => {
    const buildScript = await readFile(
      join(repoRoot, "scripts", "build-windows-distributable.ps1"),
      "utf8",
    );
    const verifyScript = await readFile(
      join(repoRoot, "scripts", "verify-windows-authenticode.ps1"),
      "utf8",
    );

    expect(buildScript).toContain("expected publisher identity is required");
    expect(verifyScript).toContain("$subject -ne $ExpectedSubject");
    expect(verifyScript).not.toContain('-notlike "*$ExpectedSubject*"');
  });

  it.skipIf(!hasPwsh).each([
    ["", "CN=Fixture", /certificate is required/],
    ["fixture", "", /publisher identity is required/],
  ])("refuses incomplete signing credentials before touching delivery (%s, %s)", async (cert, publisher, reason) => {
    const dir = await mkdtemp(join(tmpdir(), "distribution-preflight-"));
    try {
      const existing = join(dir, "previous.exe");
      await writeFile(existing, "known-good");
      const result = spawnSync("pwsh", [
        "-NoProfile", "-NonInteractive", "-File", join(repoRoot, "scripts/build-windows-distributable.ps1"),
        "-Brand", "rotten-tomato", "-Worktree", join(dir, "missing"),
        "-ExpectedCommit", "0".repeat(40), "-DeliveryDirectory", dir,
      ], {
        encoding: "utf8",
        env: {
          ...process.env,
          WINDOWS_CERTIFICATE: cert,
          WINDOWS_CERTIFICATE_PASSWORD: "",
          WINDOWS_EXPECTED_PUBLISHER: publisher,
          NO_COLOR: "1",
        },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(reason);
      expect(await readdir(dir)).toEqual(["previous.exe"]);
      expect(await readFile(existing, "utf8")).toBe("known-good");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
