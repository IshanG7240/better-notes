import { expect, test } from "vitest";
import { diff, merge3, shiftPos } from "../src/live/text";

const apply = (a: string, b: string) => { const h = diff(a, b)!; return a.slice(0, h.at) + h.ins + a.slice(h.at + h.del); };

test("diff turns one into the other", () => {
  const words = ["", "a", "aa", "ab", "hello", "help", "hello world", "x\ny", "😀", "😃", "a😀b", "a😃b"];
  for (const a of words) for (const b of words) if (a !== b) expect(apply(a, b)).toBe(b);
});
test("diff never cuts an emoji in half", () => {
  expect(diff("a😀b", "a😃b")).toEqual({ at: 1, del: 2, ins: "😃" });
});
test("merge keeps both edits", () => {
  expect(merge3("one two", "ONE two", "one TWO")).toBe("ONE TWO");
  expect(merge3("one two", "one TWO", "ONE two")).toBe("ONE TWO");
  expect(merge3("ab", "aXb", "aYb")).toBe("aYXb");
  expect(merge3("hello", "hello!", "hello?")).toBe("hello?!");
  expect(merge3("one two three", "one three", "one two! three")).toContain("!");
  expect(merge3("abc", "abc", "xyz")).toBe("xyz");
  expect(merge3("abc", "xyz", "abc")).toBe("xyz");
  expect(merge3("abc", "", "")).toBe("");
});
test("the caret follows edits made before it", () => {
  expect(shiftPos(5, { at: 0, del: 0, ins: "abc" })).toBe(8);
  expect(shiftPos(2, { at: 5, del: 1, ins: "" })).toBe(2);
  expect(shiftPos(3, { at: 1, del: 4, ins: "" })).toBe(1);
});
