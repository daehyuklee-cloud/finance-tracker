import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { merge3 } = await import("data:text/javascript," + encodeURIComponent(readFileSync(new URL("../src/merge.js", import.meta.url), "utf8")));
const owed = [{ id: 1, who: "Sam" }];

test("a device that doesn't know a section cannot erase it", () => {
  assert.deepEqual(merge3({ receivables: owed, tags: [] }, { tags: [] }, { receivables: owed, tags: [] }).receivables, owed);
});
test("dividends added on two devices are both kept", () => {
  const doc = (value, dividends) => ({ investments: [{ id: 1, items: [{ id: 2, value, dividends }] }] });
  const out = merge3(doc(1, []), doc(2, [{ id: 10 }]), doc(1, [{ id: 11 }]));
  assert.deepEqual(out.investments[0].items[0].dividends.map(d => d.id).sort(), [10, 11]);
  assert.equal(out.investments[0].items[0].value, 2);
});
