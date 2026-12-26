import assert from "node:assert/strict";
import test from "node:test";
import postcss from "postcss";
import { BP_TOKENS } from "../src/views/big-picture/bp-tokens.ts";

// These styles are added at runtime, so the build never converts them for Chromium 87.
test("a light theme keeps its colors on a TV that cannot mix them", () => {
  const root = postcss.parse(BP_TOKENS);
  root.walkRules(/data-theme-mode="light"/, (rule) => {
    assert.doesNotMatch(rule.selector, /:(?:is|where)\(/, "older TVs drop the whole rule");
    const group = rule.parent;
    const mixes = /color-mix\(/.test(rule.toString());
    if (mixes)
      assert.ok(
        group?.type === "atrule" &&
          (group as postcss.AtRule).params.startsWith("(color: color-mix"),
        "a color older TVs cannot read must not outrank the plain one",
      );
  });
});
