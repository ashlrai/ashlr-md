/**
 * walk.ts: visit every node of one type in a unist (mdast or hast) tree.
 *
 * The render pipeline walks each block's tree eight times. `unist-util-visit`
 * builds a closure, a parents array and a display name
 * (`Object.defineProperty`) for every node it passes, which was about 15% of
 * the time to render a document; this is the part of it the pipeline uses.
 */

interface Parent {
  type: string;
  children?: Parent[];
}

/**
 * Call `visitor` on each descendant of `tree` whose type is `type`, parents
 * before children, with its index in `parent.children`. As with
 * `unist-util-visit`, a visitor that splices `parent.children` returns the
 * index to go on from; the visited node's own children are walked either way.
 */
export function walk<N extends { type: string }, P = unknown>(
  tree: unknown,
  type: N["type"],
  // biome-ignore lint/suspicious/noConfusingVoidType: a visitor that splices nothing returns nothing
  visitor: (node: N, index: number, parent: P) => number | void,
): void {
  const children = (tree as Parent).children;
  if (!children) return;
  let index = 0;
  while (index < children.length) {
    const child = children[index];
    let next = index + 1;
    if (child.type === type) {
      const moved = visitor(child as unknown as N, index, tree as P);
      if (typeof moved === "number") next = moved;
    }
    walk(child, type, visitor);
    index = next;
  }
}
