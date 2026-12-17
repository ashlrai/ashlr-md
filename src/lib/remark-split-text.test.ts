/**
 * splitTextOnMatches is the traversal remark-comments, remark-highlights and
 * remark-wikilinks share. These tests pin its contract directly: what it
 * splits, what it leaves literal, and what `build` may answer.
 */
import type { Emphasis, Root, Text } from "mdast";
import { describe, expect, it } from "vitest";
import { splitTextOnMatches } from "./remark-split-text";

function tree(...children: Root["children"]): Root {
  return { type: "root", children };
}
const text = (value: string): Text => ({ type: "text", value });
const para = (...children: Text[] | unknown[]) =>
  ({ type: "paragraph", children }) as unknown as Root["children"][number];

const MARK = (v: string): Emphasis => ({ type: "emphasis", children: [text(v)] });

function run(
  root: Root,
  build: Parameters<typeof splitTextOnMatches>[3] = (m) => [MARK(m[1])],
  skip: string[] = ["code", "inlineCode"],
) {
  splitTextOnMatches("==", skip, /==(\w+)==/g, build)(root);
  return root;
}

describe("splitTextOnMatches", () => {
  it("replaces a match and keeps the literal text around it", () => {
    const root = run(tree(para(text("a ==b== c"))));
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      text("a "),
      MARK("b"),
      text(" c"),
    ]);
  });

  it("handles several matches, with and without gaps between them", () => {
    const root = run(tree(para(text("==a====b== x ==c=="))));
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      MARK("a"),
      MARK("b"),
      text(" x "),
      MARK("c"),
    ]);
  });

  it("leaves a text node alone when it lacks the marker", () => {
    const node = text("no markers here");
    const root = run(tree(para(node)));
    expect((root.children[0] as { children: unknown[] }).children[0]).toBe(node);
  });

  it("leaves the node alone when the marker is present but nothing matches", () => {
    const root = run(tree(para(text("a == b"))));
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      text("a == b"),
    ]);
  });

  it("keeps text literal under skipped parents", () => {
    const code = { type: "inlineCode", value: "==x==" };
    const link = {
      type: "link",
      url: "u",
      children: [text("==x==")],
    } as unknown as Root["children"][number];
    const root = run(tree(para(code), link), undefined, ["link", "inlineCode"]);
    expect((root.children[1] as { children: unknown[] }).children).toEqual([
      text("==x=="),
    ]);
  });

  it("treats a null answer as no match: the text stays whole", () => {
    const root = run(tree(para(text("a ==b== c"))), () => null);
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      text("a ==b== c"),
    ]);
  });

  it("splits around only the matches build accepts", () => {
    const root = run(tree(para(text("==a== and ==b=="))), (m) =>
      m[1] === "b" ? [MARK("b")] : null,
    );
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      text("==a== and "),
      MARK("b"),
    ]);
  });

  it("deletes a match when build answers []", () => {
    const root = run(tree(para(text("a ==b== c"))), () => []);
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      text("a "),
      text(" c"),
    ]);
  });

  it("removes the text node entirely when one deleted match is all of it", () => {
    const root = run(tree(para(text("==b=="))), () => []);
    expect((root.children[0] as { children: unknown[] }).children).toEqual([]);
  });

  it("does not revisit the nodes it inserted, and reaches later siblings", () => {
    const seen: string[] = [];
    const root = run(tree(para(text("==a=="), MARK("keep"), text("==b=="))), (m) => {
      seen.push(m[1]);
      return [MARK(m[1])];
    });
    expect(seen).toEqual(["a", "b"]);
    expect((root.children[0] as { children: unknown[] }).children).toEqual([
      MARK("a"),
      MARK("keep"),
      MARK("b"),
    ]);
  });

  it("restarts the regex for each text node, even after an earlier scan", () => {
    const run2 = splitTextOnMatches("==", [], /==(\w+)==/g, (m) => [MARK(m[1])]);
    for (let i = 0; i < 2; i++) {
      const root = tree(para(text("==a==")), para(text("==b==")));
      run2(root);
      expect(root.children.map((p) => (p as { children: unknown[] }).children)).toEqual(
        [[MARK("a")], [MARK("b")]],
      );
    }
  });
});
