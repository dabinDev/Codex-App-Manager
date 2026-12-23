import { describe, expect, it } from "vitest";

import styles from "./styles.css?inline";

function tokenHex(css: string, name: string) {
  const match = css.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, "i"));
  if (!match) throw new Error(`Missing hex token: ${name}`);
  return match[1];
}

function relativeLuminance(hex: string) {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)!
    .map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(first: string, second: string) {
  const [lighter, darker] = [relativeLuminance(first), relativeLuminance(second)].sort(
    (a, b) => b - a,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

function themeBlock(theme: string) {
  return styles.split(`[data-theme="${theme}"] {`)[1].split("}")[0];
}

function checkContrast(block: string, foreground: string, background: string, minimum = 4.5) {
  const ratio = contrastRatio(tokenHex(block, foreground), tokenHex(block, background));
  expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(minimum);
}

describe("application visual tokens", () => {
  it.each(["dark", "light"])("keeps text and primary controls readable in %s mode", (theme) => {
    const block = themeBlock(theme);
    for (const state of ["--accent", "--accent-hover", "--accent-pressed"]) {
      checkContrast(block, "--accent-ink", state);
    }
    for (const background of ["--bg", "--surface", "--surface-2"]) {
      for (const color of ["--text", "--text-soft", "--text-faint", "--accent-deep"]) {
        checkContrast(block, color, background);
      }
      checkContrast(block, "--ring-focus", background, 3);
    }
    for (const color of ["--success-deep", "--amber-deep", "--danger-deep"]) {
      checkContrast(block, color, "--surface");
    }
  });

  it.each(["dark", "light"])("keeps the navigation readable in %s mode", (theme) => {
    const palette = themeBlock(theme);
    checkContrast(palette, "--text-soft", "--rail-bg");
    checkContrast(palette, "--text-faint", "--rail-bg");
    checkContrast(palette, "--text", "--surface");
    checkContrast(palette, "--accent-ink", "--accent");
    checkContrast(palette, "--ring-focus", "--rail-bg", 3);
  });

  it("distinguishes nested control, panel and modal corners without pill-shaped rectangles", () => {
    const radii = ["sm", "md", "lg", "xl"].map(size =>
      Number(styles.match(new RegExp(`--r-${size}:\\s*(\\d+)px`))?.[1]));
    expect(radii[0]).toBeGreaterThanOrEqual(4);
    expect(radii[3]).toBeLessThanOrEqual(20);
    expect(radii.slice(1).every((radius, index) => radius > radii[index])).toBe(true);
  });

  it("defines every visual token referenced by the stylesheet", () => {
    const referenced = [...styles.matchAll(/var\(--([a-z0-9-]+)/g)].map((match) => match[1]);
    const defined = new Set(
      [...styles.matchAll(/--([a-z0-9-]+)\s*:/g)].map((match) => match[1]),
    );
    const missing = [...new Set(referenced)].filter((token) => !defined.has(token));

    expect(missing).toEqual([]);
  });
});
