import type { Element, Root } from "hast";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../render/pipeline";

/** Each task checkbox's `data-task-line`, in document order. */
function taskLines(tree: Root): Array<number | undefined> {
  const out: Array<number | undefined> = [];
  visit(tree, "element", (n: Element) => {
    if (n.tagName === "input" && n.properties.type === "checkbox") {
      out.push(n.properties.dataTaskLine as number | undefined);
    }
  });
  return out;
}

describe("task checkboxes carry their source line", () => {
  it("numbers a tight list by source line", () => {
    expect(taskLines(parseMarkdown("- [ ] a\n- [x] b\n- [ ] c\n"))).toEqual([1, 2, 3]);
  });

  it("counts lines above the list", () => {
    expect(taskLines(parseMarkdown("# Title\n\ntext\n\n- [ ] a\n"))).toEqual([5]);
  });

  it("numbers a loose list (paragraph-wrapped items)", () => {
    expect(taskLines(parseMarkdown("- [ ] a\n\n- [x] b\n"))).toEqual([1, 3]);
  });

  it("numbers nested tasks", () => {
    expect(taskLines(parseMarkdown("- [ ] a\n  - [x] b\n"))).toEqual([1, 2]);
  });

  it("uses the next line for an item opened by a bare marker", () => {
    expect(taskLines(parseMarkdown("-\n  [ ] t\n"))).toEqual([2]);
  });

  it("gives a task-looking line in a code fence no checkbox", () => {
    expect(taskLines(parseMarkdown("```\n- [ ] not a task\n```\n"))).toEqual([]);
  });

  it("cannot be forged by raw HTML in the document", () => {
    const tree = parseMarkdown('<input type="checkbox" data-task-line="7">\n');
    expect(taskLines(tree)).not.toContain(7);
  });
});
