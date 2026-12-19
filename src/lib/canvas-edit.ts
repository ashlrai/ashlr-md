import { parseCanvas } from "./canvas";

export type CanvasEdit =
  | { type: "move_node"; id: string; x: number; y: number }
  | { type: "resize_node"; id: string; width: number; height: number }
  | { type: "edit_text"; id: string; text: string };

/** Patch the original JSON, never the lossy display model. Unknown data stays. */
export function editCanvas(content: string, edit: CanvasEdit): string {
  const parsed = parseCanvas(content);
  if (!parsed.ok) throw new Error(parsed.error);
  const document = JSON.parse(content) as Record<string, unknown>;
  const nodes: unknown[] = Array.isArray(document.nodes) ? document.nodes : [];
  const matches = nodes.filter(
    (n): n is Record<string, unknown> =>
      n !== null &&
      typeof n === "object" &&
      !Array.isArray(n) &&
      (n as Record<string, unknown>).id === edit.id,
  );
  if (matches.length !== 1 || !parsed.canvas.nodes.some((n) => n.id === edit.id))
    throw new Error(
      `no valid node has the id "${edit.id}" (it is missing, or two nodes share it). Give every node in the .canvas file its own "id" and reload it, then edit again.`,
    );
  const node = matches[0];
  let patch: Record<string, unknown>;
  switch (edit.type) {
    case "move_node":
      if (!Number.isFinite(edit.x) || !Number.isFinite(edit.y))
        throw new Error(
          "the new position is not a finite number. Drag the node again.",
        );
      patch = { x: edit.x, y: edit.y };
      break;
    case "resize_node":
      if (
        !Number.isFinite(edit.width) ||
        !Number.isFinite(edit.height) ||
        edit.width <= 0 ||
        edit.height <= 0
      )
        throw new Error(
          "the new size is not a positive, finite number. Resize the node again.",
        );
      patch = { width: edit.width, height: edit.height };
      break;
    case "edit_text":
      if (node.type !== "text")
        throw new Error(
          "only text nodes can be edited here. Edit the .canvas file itself to change a file, link or group node.",
        );
      patch = { text: edit.text };
      break;
  }
  if (Object.entries(patch).every(([key, value]) => node[key] === value))
    return content;
  return JSON.stringify(
    {
      ...document,
      nodes: nodes.map((n) => (n === node ? { ...node, ...patch } : n)),
    },
    null,
    2,
  );
}
