import { strict as assert } from "node:assert";
import { after, afterEach, test } from "node:test";
// node:test has no module mocks and the package has no Bun types; Bun runs both.
// @ts-ignore
import { mock } from "bun:test";

// The command is rendered by Raycast, which is not available here. Stand in
// for the two pieces it needs: the `@raycast/api` components (plain markers)
// and React's `useState` / `useEffect` (a tiny render loop below).
const React = await import("react");
let slots: unknown[] = [];
let cursor = 0;
let effects: Array<() => void | (() => void)> = [];
let rerender = () => {};

mock.module("react", () => ({
  ...React,
  useState: (initial: unknown) => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], (value: unknown) => { slots[i] = value; rerender(); }];
  },
  useEffect: (effect: () => void | (() => void)) => { effects.push(effect); },
}));
const marker = (name: string) => Object.assign(() => null, { displayName: name });
mock.module("@raycast/api", () => ({
  Icon: { Document: "document-icon" },
  ActionPanel: marker("ActionPanel"),
  Action: { OpenInBrowser: marker("Action.OpenInBrowser") },
  List: Object.assign(marker("List"), { EmptyView: marker("List.EmptyView"), Item: marker("List.Item") }),
}));

let recent: () => Promise<string[]>;
const spotlight = { ...(await import("./spotlight")) };
mock.module("./spotlight", () => ({ ...spotlight, recentFiles: () => recent() }));
const { default: Command } = await import("./recent");

type El = { type: { displayName?: string }; props: Record<string, any> };
const asArray = (children: unknown): El[] => [children].flat(Infinity).filter(Boolean) as El[];
const kids = (el: El) => asArray(el.props.children);
const named = (els: El[], name: string) => els.filter((e) => e.type.displayName === name);

let tree: El;
let cleanups: Array<() => void> = [];
function render() {
  cursor = 0;
  effects = [];
  tree = (Command as unknown as () => El)();
  return tree;
}
/** Mount the command, then let its Spotlight request settle. */
async function mount(files: () => Promise<string[]>) {
  recent = files;
  slots = [];
  cleanups = [];
  rerender = () => { render(); };
  render();
  for (const effect of effects) {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return tree;
}

afterEach(() => { for (const cleanup of cleanups) cleanup(); });

test("shows a loading list until Spotlight answers", async () => {
  let release: (files: string[]) => void = () => {};
  const view = await mount(() => new Promise((resolve) => { release = resolve; }));
  assert.equal(view.props.isLoading, true);
  release(["/notes/a.md"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(tree.props.isLoading, false);
});

test("lists each file by name with its path, opening it through the Ashlr MD deep link", async () => {
  const view = await mount(async () => ["/notes/plan.md", "/work/a b/readme.markdown"]);
  const items = named(kids(view), "List.Item");
  assert.deepEqual(items.map((i) => i.props.title), ["plan.md", "readme.markdown"]);
  assert.deepEqual(items.map((i) => i.props.subtitle), ["/notes/plan.md", "/work/a b/readme.markdown"]);
  assert.deepEqual(items[0].props.keywords, ["/notes/plan.md"]);
  const action = kids(items[1].props.actions)[0];
  assert.equal(action.props.title, "Open in Ashlr MD");
  assert.ok(action.props.url.startsWith("mdopener://open?path="));
  assert.ok(decodeURIComponent(action.props.url).includes("/work/a b/readme.markdown"));
});

test("says no Markdown files were found when Spotlight returns none", async () => {
  const view = await mount(async () => []);
  assert.equal(named(kids(view), "List.Item").length, 0);
  const empty = named(kids(view), "List.EmptyView")[0];
  assert.equal(empty.props.title, "No Markdown files found");
  assert.ok(empty.props.description.startsWith("Only Spotlight-indexed files appear here. "));
  assert.ok(empty.props.description.includes("run `mdutil -s /` to check indexing"));
  assert.equal(view.props.isLoading, false);
});

test("says Spotlight could not be read, and stops loading, when the search fails", async () => {
  const view = await mount(async () => { throw new Error("mdfind failed"); });
  const empty = named(kids(view), "List.EmptyView")[0];
  assert.equal(empty.props.title, "Could not read Spotlight results");
  assert.equal(empty.props.description,
    "The Spotlight search (mdfind) failed or took over 10 seconds. In Terminal, run `mdutil -s /` " +
    "to check indexing; if it is off, run `sudo mdutil -i on /`, then reopen this command.");
  assert.equal(view.props.isLoading, false);
});

test("ignores a Spotlight answer that arrives after the command closed", async () => {
  let release: (files: string[]) => void = () => {};
  await mount(() => new Promise((resolve) => { release = resolve; }));
  for (const cleanup of cleanups) cleanup();
  const before = JSON.stringify(slots);
  release(["/notes/late.md"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(JSON.stringify(slots), before);
});

// Module mocks outlive this file in a shared Bun process; put the real modules back.
after(() => {
  mock.module("react", () => React);
  mock.module("./spotlight", () => spotlight);
});
