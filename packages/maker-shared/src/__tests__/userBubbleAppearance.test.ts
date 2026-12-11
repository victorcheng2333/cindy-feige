import { describe, expect, it } from "vitest";
import {
  USER_BUBBLE_PRESETS,
  bubbleHueColor,
  contrastRatio,
  parseUserBubblePreference,
  resolveUserBubbleColors,
  userBubbleChipColors,
  userBubbleSeed,
  WECHAT_BUBBLE_GREEN,
  WECHAT_GREEN,
  type UserBubblePreference,
} from "../userBubbleAppearance";

function luminance(hex: string) {
  const rgb = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
describe("personal message bubble appearance", () => {
  it("leaves default theme values alone and rejects malformed storage values", () => {
    expect(resolveUserBubbleColors("default", "dark")).toBeNull();
    for (const value of [
      null,
      {},
      "unknown",
      "#fff",
      "#000000;url(x)",
      "#zzzzzz",
    ]) {
      expect(parseUserBubblePreference(value)).toBe("default");
    }
    expect(parseUserBubblePreference("#AbCdEf")).toBe("#abcdef");
  });
  it("keeps every preset and extreme custom color readable in both modes", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const preference of [
        ...USER_BUBBLE_PRESETS.slice(1),
        "#000000",
        "#ffffff",
        "#ff0000",
        "#00ff00",
        "#0000ff",
      ] as const) {
        const colors = resolveUserBubbleColors(preference, mode)!;
        const a = luminance(colors.background);
        const b = luminance(colors.foreground);
        expect(
          (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        ).toBeGreaterThanOrEqual(7);
      }
    }
  });
  it("keeps every text role drawn in the bubble readable, tinting only as far as needed", () => {
    const roles = {
      light: ["#0F0F0F", "#4D4D4A", "#686864"],
      dark: ["#EDEDED", "#BDBDBD", "#999999"],
    } as const;
    const custom: UserBubblePreference[] = [
      "#000000",
      "#ffffff",
      "#ff0000",
      "#00ff00",
      "#0000ff",
      ...Array.from(
        { length: 36 },
        (_, i) => bubbleHueColor(i * 10) as `#${string}`,
      ),
    ];
    for (const mode of ["light", "dark"] as const) {
      for (const preference of [...USER_BUBBLE_PRESETS.slice(1), ...custom]) {
        if (preference === "wechat" && mode === "light") continue;
        const { background } = resolveUserBubbleColors(
          preference,
          mode,
          roles[mode],
        )!;
        for (const role of roles[mode]) {
          expect(contrastRatio(background, role)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    expect(resolveUserBubbleColors("sage", "light", roles.light)).toEqual(
      resolveUserBubbleColors("sage", "light"),
    );
  });
  it("still tints when a theme role is already below the threshold on the plain surface", () => {
    const desktopLight = ["#1f1f1f", "#707070", "#8f8f8f"];
    const { background } = resolveUserBubbleColors("sage", "light", desktopLight)!;
    expect(background).not.toBe("#ffffff");
    expect(contrastRatio(background, "#707070")).toBeGreaterThanOrEqual(4.5);
  });
  it("derives reference chips as a deeper step of the bubble hue that keeps body text readable", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const preference of [...USER_BUBBLE_PRESETS.slice(1), "#ff0000", "#0000ff"] as const) {
        const colors = resolveUserBubbleColors(preference, mode)!;
        const chip = userBubbleChipColors(colors);
        const [bubble, edge, step] = [colors.background, colors.border, chip.background].map(luminance);
        expect(Math.min(bubble, edge) <= step && step <= Math.max(bubble, edge)).toBe(true);
        expect(chip.border).toBe(colors.border);
        for (const surface of [chip.background, chip.pressed]) {
          expect(contrastRatio(surface, colors.foreground)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
  it("offers WeChat green matching the WeChat desktop bubble in light mode and readable in dark mode", () => {
    expect(USER_BUBBLE_PRESETS).toContain("wechat");
    expect(parseUserBubblePreference("wechat")).toBe("wechat");
    expect(userBubbleSeed("wechat")).toBe(WECHAT_GREEN);
    const light = resolveUserBubbleColors("wechat", "light", ["#0F0F0F", "#4D4D4A", "#686864"])!;
    expect(light.background).toBe(WECHAT_BUBBLE_GREEN);
    expect(contrastRatio(light.background, light.foreground)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(light.background, "#4D4D4A")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.background, "#686864")).toBeGreaterThanOrEqual(4);
    const darkRoles = ["#EDEDED", "#BDBDBD", "#999999"];
    const dark = resolveUserBubbleColors("wechat", "dark", darkRoles)!;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(dark.background.slice(i, i + 2), 16));
    expect(g).toBeGreaterThan(r + 10);
    expect(g).toBeGreaterThan(b);
    for (const role of darkRoles) expect(contrastRatio(dark.background, role)).toBeGreaterThanOrEqual(4.5);
  });
});
