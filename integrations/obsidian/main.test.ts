/**
 * What the plugin does in Obsidian, run against a stand-in for the `obsidian`
 * module (the npm package ships types only; the real one exists inside the
 * app) and for Electron's `shell`.
 */

import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

// ─── The `obsidian` stand-in ─────────────────────────────────────────────────

const notices: string[] = [];

class Notice {
	constructor(message: string) {
		notices.push(message);
	}
}

class TAbstractFile {
	path: string;
	name: string;
	constructor(path: string) {
		this.path = path;
		this.name = path.split("/").pop() ?? "";
	}
}

class TFile extends TAbstractFile {
	get extension(): string {
		return this.name.includes(".") ? (this.name.split(".").pop() ?? "") : "";
	}
}

class FileSystemAdapter {
	getBasePath(): string {
		return "/Users/me/My Vault";
	}
}

interface MenuEntry {
	title: string;
	click: () => void;
}

class Menu {
	items: MenuEntry[] = [];
	addItem(build: (item: unknown) => void): this {
		const entry: MenuEntry = { title: "", click: () => {} };
		const item = {
			setTitle: (title: string) => ((entry.title = title), item),
			setIcon: () => item,
			setSection: () => item,
			onClick: (click: () => void) => ((entry.click = click), item),
		};
		build(item);
		this.items.push(entry);
		return this;
	}
}

interface Command {
	id: string;
	name: string;
	checkCallback: (checking: boolean) => boolean;
}

interface FakeApp {
	vault: { adapter: unknown };
	workspace: {
		active: TFile | null;
		getActiveFile(): TFile | null;
		on(name: string, handler: (...args: unknown[]) => void): string;
	};
}

class Plugin {
	app: FakeApp;
	commands: Command[] = [];
	ribbon: { title: string; click: () => void }[] = [];
	menus = new Map<string, (...args: unknown[]) => void>();
	tabs: { display(): void }[] = [];
	/** What Obsidian has stored for the plugin (its `data.json`). */
	stored: unknown = null;

	constructor(app: FakeApp) {
		this.app = app;
		app.workspace.on = (name, handler) => {
			this.menus.set(name, handler);
			return name;
		};
	}
	addRibbonIcon(_icon: string, title: string, click: () => void): void {
		this.ribbon.push({ title, click });
	}
	addCommand(command: Command): void {
		this.commands.push(command);
	}
	registerEvent(): void {}
	addSettingTab(tab: { display(): void }): void {
		this.tabs.push(tab);
	}
	async loadData(): Promise<unknown> {
		return this.stored;
	}
	async saveData(data: unknown): Promise<void> {
		this.stored = JSON.parse(JSON.stringify(data));
	}
}

/** The toggles the settings tab shows, by setting name. */
const toggles = new Map<string, { value: boolean; change: (value: boolean) => Promise<void> }>();

class Setting {
	private name = "";
	setName(name: string): this {
		this.name = name;
		return this;
	}
	setDesc(): this {
		return this;
	}
	addToggle(build: (toggle: unknown) => void): this {
		const entry = { value: false, change: async (_value: boolean) => {} };
		const toggle = {
			setValue: (value: boolean) => ((entry.value = value), toggle),
			onChange: (change: (value: boolean) => Promise<void>) => ((entry.change = change), toggle),
		};
		build(toggle);
		toggles.set(this.name, entry);
		return this;
	}
}

class PluginSettingTab {
	containerEl = element();
	constructor(_app: unknown, _plugin: unknown) {}
}

/** An element that accepts what the settings tab builds and keeps none of it. */
function element(): Record<string, (...args: unknown[]) => unknown> {
	return { empty: () => {}, createEl: element, createDiv: element, setAttr: () => {} };
}

const stub = { App: class {}, FileSystemAdapter, Menu, MenuItem: class {}, Notice, Plugin, PluginSettingTab, Setting, TAbstractFile, TFile };
const globals = globalThis as Record<string, unknown>;
globals.__obsidianStub = stub;
const stubSource = Object.keys(stub)
	.map((name) => `export const ${name} = globalThis.__obsidianStub.${name};`)
	.join("\n");

type Resolve = (specifier: string, context: unknown) => unknown;
(nodeModule as unknown as { registerHooks(hooks: { resolve(s: string, c: unknown, next: Resolve): unknown }): void }).registerHooks({
	resolve: (specifier, context, next) =>
		specifier === "obsidian"
			? { url: `data:text/javascript,${encodeURIComponent(stubSource)}`, shortCircuit: true }
			: next(specifier, context),
});

// ─── Electron's shell ────────────────────────────────────────────────────────

const opened: string[] = [];
/** How `shell.openExternal` goes: it opens, or no app takes `mdopener://`. */
let appInstalled = true;

// The bundled plugin is CommonJS, so its `require("electron")` is this one.
globals.require = (id: string) => {
	assert.equal(id, "electron");
	return {
		shell: {
			openExternal: async (url: string) => {
				if (!appInstalled) throw new Error("no application is registered");
				opened.push(url);
			},
		},
	};
};

// Loaded after the hook above, which a static `import` would run before.
const { default: AshlrMdPlugin } = await import("./main.ts");

// ─── Helpers ─────────────────────────────────────────────────────────────────

type Loaded = Plugin & { onload(): Promise<void> };

async function load(options: { stored?: unknown; adapter?: unknown } = {}): Promise<Loaded> {
	const app: FakeApp = {
		vault: { adapter: options.adapter ?? new FileSystemAdapter() },
		workspace: {
			active: null,
			getActiveFile() {
				return this.active;
			},
			on: () => "",
		},
	};
	const plugin = new (AshlrMdPlugin as unknown as new (app: FakeApp) => Loaded)(app);
	plugin.stored = options.stored ?? null;
	await plugin.onload();
	return plugin;
}

function command(plugin: Plugin, id: string): Command {
	const found = plugin.commands.find((c) => c.id === id);
	assert.ok(found, `command ${id} is registered`);
	return found;
}

/** Lets the rejected `openExternal` reach the plugin's notice. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The one link opened, parsed the way the app reads it. */
function openedLink(): URL {
	assert.equal(opened.length, 1, "one link is opened");
	return new URL(opened[0]);
}

beforeEach(() => {
	notices.length = 0;
	opened.length = 0;
	toggles.clear();
	appInstalled = true;
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("the commands", () => {
	it("are the two the README names", async () => {
		const plugin = await load();
		assert.deepEqual(
			plugin.commands.map((c) => [c.id, c.name]),
			[
				["open-current", "Open current note in Ashlr MD"],
				["open-current-edit", "Open current note in Ashlr MD (edit mode)"],
			],
		);
	});

	it("are offered only for a note Ashlr MD opens", async () => {
		const plugin = await load();
		for (const id of ["open-current", "open-current-edit"]) {
			assert.equal(command(plugin, id).checkCallback(true), false, "no active file");
			plugin.app.workspace.active = new TFile("Boards/plan.canvas");
			assert.equal(command(plugin, id).checkCallback(true), false, "a canvas");
			plugin.app.workspace.active = new TFile("Notes/.hidden.md");
			assert.equal(command(plugin, id).checkCallback(true), false, "a dotfile");
			plugin.app.workspace.active = new TFile("Notes/plan.md");
			assert.equal(command(plugin, id).checkCallback(true), true, "a note");
			plugin.app.workspace.active = null;
		}
		// Asking whether a command applies opens nothing.
		assert.deepEqual(opened, []);
	});

	it("open the note at its path on disk, keeping the app's view", async () => {
		const plugin = await load();
		plugin.app.workspace.active = new TFile("Projects/Q&A #1/50% plan.md");
		assert.equal(command(plugin, "open-current").checkCallback(false), true);
		const link = openedLink();
		assert.equal(link.protocol, "mdopener:");
		assert.equal(link.hostname, "open");
		assert.equal(link.searchParams.get("path"), "/Users/me/My Vault/Projects/Q&A #1/50% plan.md");
		assert.equal([...link.searchParams].length, 1);
		assert.equal(link.hash, "");
	});

	it("open in edit mode from the edit-mode command, whatever the setting", async () => {
		const plugin = await load({ stored: { openInEditMode: false } });
		plugin.app.workspace.active = new TFile("plan.md");
		command(plugin, "open-current-edit").checkCallback(false);
		assert.equal(openedLink().searchParams.get("mode"), "edit");
	});
});

describe("the edit-mode setting", () => {
	it("is off until turned on, and a stored value is kept", async () => {
		const fresh = await load();
		fresh.app.workspace.active = new TFile("plan.md");
		command(fresh, "open-current").checkCallback(false);
		assert.equal(openedLink().searchParams.get("mode"), null);

		opened.length = 0;
		const saved = await load({ stored: { openInEditMode: true } });
		saved.app.workspace.active = new TFile("plan.md");
		command(saved, "open-current").checkCallback(false);
		assert.equal(openedLink().searchParams.get("mode"), "edit");
	});

	it("is shown in the settings tab, saved when toggled, and used at once", async () => {
		const plugin = await load();
		assert.equal(plugin.tabs.length, 1);
		plugin.tabs[0].display();
		const toggle = toggles.get("Open in edit mode by default");
		assert.ok(toggle, "the toggle is shown");
		assert.equal(toggle.value, false);

		await toggle.change(true);
		assert.deepEqual(plugin.stored, { openInEditMode: true });
		plugin.app.workspace.active = new TFile("plan.md");
		command(plugin, "open-current").checkCallback(false);
		assert.equal(openedLink().searchParams.get("mode"), "edit");
	});

	it("turned on in one vault does not turn it on in the next", async () => {
		const first = await load();
		first.tabs[0].display();
		await toggles.get("Open in edit mode by default")?.change(true);

		const second = await load();
		second.app.workspace.active = new TFile("plan.md");
		command(second, "open-current").checkCallback(false);
		assert.equal(openedLink().searchParams.get("mode"), null);
	});
});

describe("the menus", () => {
	it("offer a file in the explorer, and open that file, not the active one", async () => {
		const plugin = await load();
		plugin.app.workspace.active = new TFile("active.md");
		const menu = new Menu();
		plugin.menus.get("file-menu")?.(menu, new TFile("Archive/old note.md"));
		assert.deepEqual(menu.items.map((i) => i.title), ["Open in Ashlr MD"]);
		menu.items[0].click();
		assert.equal(openedLink().searchParams.get("path"), "/Users/me/My Vault/Archive/old note.md");
	});

	it("offer nothing for a folder or a file Ashlr MD does not open", async () => {
		const plugin = await load();
		for (const file of [new TAbstractFile("Archive"), new TFile("paper.pdf"), new TFile(".hidden.md")]) {
			const menu = new Menu();
			plugin.menus.get("file-menu")?.(menu, file);
			assert.deepEqual(menu.items, [], file.path);
		}
	});

	it("offer the active note in the editor menu, and nothing for a canvas", async () => {
		const plugin = await load();
		plugin.app.workspace.active = new TFile("plan.canvas");
		const none = new Menu();
		plugin.menus.get("editor-menu")?.(none);
		assert.deepEqual(none.items, []);

		plugin.app.workspace.active = new TFile("plan.md");
		const menu = new Menu();
		plugin.menus.get("editor-menu")?.(menu);
		assert.deepEqual(menu.items.map((i) => i.title), ["Open in Ashlr MD"]);
		menu.items[0].click();
		assert.equal(openedLink().searchParams.get("path"), "/Users/me/My Vault/plan.md");
	});
});

describe("the ribbon icon", () => {
	it("opens the active note", async () => {
		const plugin = await load();
		assert.deepEqual(plugin.ribbon.map((r) => r.title), ["Open in Ashlr MD"]);
		plugin.app.workspace.active = new TFile("plan.md");
		plugin.ribbon[0].click();
		assert.equal(openedLink().searchParams.get("path"), "/Users/me/My Vault/plan.md");
		assert.deepEqual(notices, []);
	});

	it("says why it opened nothing", async () => {
		const plugin = await load();
		plugin.ribbon[0].click();
		plugin.app.workspace.active = new TFile("paper.pdf");
		plugin.ribbon[0].click();
		assert.deepEqual(opened, []);
		assert.equal(notices.length, 2);
		assert.match(notices[0], /no active file\.\nOpen a Markdown note first, then run the command again\./);
		assert.match(notices[1], /opens only Markdown notes \(\.md, \.markdown, \.mdown, \.mkd, \.mdx\)/);
	});
});

describe("when the note cannot be opened", () => {
	it("says a vault with no folder on disk cannot be opened", async () => {
		const plugin = await load({ adapter: {} });
		plugin.app.workspace.active = new TFile("plan.md");
		command(plugin, "open-current").checkCallback(false);
		assert.deepEqual(opened, []);
		assert.equal(notices.length, 1);
		assert.match(notices[0], /does not expose a local file path/);
	});

	it("says to install Ashlr MD when nothing takes the link", async () => {
		const plugin = await load();
		appInstalled = false;
		plugin.app.workspace.active = new TFile("plan.md");
		const error = console.error;
		console.error = () => {};
		try {
			command(plugin, "open-current").checkCallback(false);
			await settle();
		} finally {
			console.error = error;
		}
		assert.equal(notices.length, 1);
		assert.match(notices[0], /could not launch the app/);
		assert.match(notices[0], /https:\/\/md\.ashlr\.ai/);
	});
});
