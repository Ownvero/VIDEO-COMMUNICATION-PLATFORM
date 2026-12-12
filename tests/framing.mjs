import test from "node:test";
import assert from "node:assert/strict";
import { geometry, punchIn, sourcePoint, design } from "../src/framing.ts";
import { defaults, focusAt } from "../src/model.ts";
test("inverse point mapping round trips padded landscape footage inside portrait with eased focus", () => {
  const layout = { ...defaults, padding: 8 };
  const f = { scale: 2, x: 29, y: 82 };
  const g = geometry(720, 1280, 1920, 1080, layout, f);
  for (const u of [0, 0.5, 1])
    for (const v of [0, 0.5, 1]) {
      const p = sourcePoint(g, g.x + u * g.sw, g.y + v * g.sh);
      assert.ok(Math.abs(p.x * g.dw + g.dx - g.x - u * g.sw) < 1e-5);
      assert.ok(Math.abs(p.y * g.dh + g.dy - g.y - v * g.sh) < 1e-5);
    }
});
test("point zoom fits within a gap and keeps all previous manual moves", () => {
  const c = {
    start: 1,
    end: 10,
    focus: [
      { at: 2, x: 0, y: 50, scale: 1 },
      { at: 4, x: 50, y: 50, scale: 1 },
      { at: 4.2, x: 50, y: 50, scale: 2 },
    ],
  };
  const p = { x: 0.25, y: 0.76 };
  const keys = punchIn(c, 3.8, p);
  assert.equal(keys.length, 7);
  assert.equal(keys[0], c.focus[0]);
  assert.equal(keys[5], c.focus[1]);
  assert.deepEqual(focusAt(keys, 3), { at: 3, x: 25, y: 76, scale: 2 });
  assert.equal(punchIn(c, 4.1, p), undefined);
});
test("saved canvas design excludes source media, text, masks and audio settings", () => {
  const json = JSON.stringify(
    design({
      ...defaults,
      title: "private",
      masks: [{ x: 0, y: 0, w: 1, h: 1 }],
    }),
  );
  assert.doesNotMatch(json, /private|masks|gain|title/);
});
