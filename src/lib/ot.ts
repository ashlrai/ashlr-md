/**
 * ot.ts — Operational Transformation primitives for atomic document patching.
 *
 * ## Model
 *
 * A document is a plain string.  An *operation* is a sequence of *components*
 * that fully describes a transformation of that string:
 *   - retain(n)   — keep the next `n` characters unchanged
 *   - insert(s)   — insert string `s` at the current position
 *   - delete(n)   — delete the next `n` characters
 *
 * An operation is *complete* when the sum of (retain + delete) lengths equals
 * the length of the input string it targets.  The output length is
 * (retain + insert lengths).
 *
 * ## Usage
 *
 * ```ts
 * const op: OtOperation = {
 *   id: `${agentId}:${seq}`,
 *   agentId,
 *   seq,
 *   clock: {},
 *   components: [retain(5), insert("hi"), retain(3)],
 * };
 * const newContent = apply(content, op);
 * ```
 */

// ── Component types ───────────────────────────────────────────────────────────

export type RetainComponent = { type: "retain"; count: number };
export type InsertComponent = { type: "insert"; text: string };
export type DeleteComponent = { type: "delete"; count: number };
export type OtComponent = RetainComponent | InsertComponent | DeleteComponent;

// ── Operation ─────────────────────────────────────────────────────────────────

/** Vector clock: maps agent id → logical timestamp. */
export type VectorClock = Readonly<Record<string, number>>;

export interface OtOperation {
  /** Unique operation id (agent + sequence). */
  id: string;
  /** The agent that produced this operation. */
  agentId: string;
  /** Sequence number within this agent's log (monotonically increasing). */
  seq: number;
  /**
   * Vector clock BEFORE this operation was applied — i.e. the state against
   * which the operation was composed.
   */
  clock: VectorClock;
  /** The operation components. */
  components: OtComponent[];
}

// ── Builder helpers ───────────────────────────────────────────────────────────

export function retain(count: number): RetainComponent {
  if (count <= 0) throw new RangeError(`retain count must be > 0, got ${count}`);
  return { type: "retain", count };
}

export function insert(text: string): InsertComponent {
  if (text.length === 0) throw new RangeError("insert text must be non-empty");
  return { type: "insert", text };
}

export function del(count: number): DeleteComponent {
  if (count <= 0) throw new RangeError(`delete count must be > 0, got ${count}`);
  return { type: "delete", count };
}

// ── Normalise ─────────────────────────────────────────────────────────────────

/**
 * Compress adjacent same-type components and strip no-ops (retain/delete 0).
 * Keeps the semantics identical while reducing component count.
 */
export function normalise(components: OtComponent[]): OtComponent[] {
  const out: OtComponent[] = [];
  for (const c of components) {
    const last = out[out.length - 1];
    if (c.type === "retain") {
      if (c.count <= 0) continue;
      if (last?.type === "retain") {
        out[out.length - 1] = { type: "retain", count: last.count + c.count };
      } else {
        out.push({ ...c });
      }
    } else if (c.type === "insert") {
      if (c.text.length === 0) continue;
      if (last?.type === "insert") {
        out[out.length - 1] = { type: "insert", text: last.text + c.text };
      } else {
        out.push({ ...c });
      }
    } else {
      // delete
      if (c.count <= 0) continue;
      if (last?.type === "delete") {
        out[out.length - 1] = { type: "delete", count: last.count + c.count };
      } else {
        out.push({ ...c });
      }
    }
  }
  return out;
}

// ── Apply ─────────────────────────────────────────────────────────────────────

/**
 * Apply an operation to a document string.
 *
 * @throws if the operation is inconsistent with the document length.
 */
export function apply(doc: string, op: OtOperation): string {
  let pos = 0;
  let out = "";
  for (const c of op.components) {
    if (c.type === "retain") {
      if (pos + c.count > doc.length) {
        throw new RangeError(
          `retain(${c.count}) at pos ${pos} exceeds document length ${doc.length}`,
        );
      }
      out += doc.slice(pos, pos + c.count);
      pos += c.count;
    } else if (c.type === "insert") {
      out += c.text;
    } else {
      if (pos + c.count > doc.length) {
        throw new RangeError(
          `delete(${c.count}) at pos ${pos} exceeds document length ${doc.length}`,
        );
      }
      pos += c.count;
    }
  }
  if (pos !== doc.length) {
    throw new RangeError(
      `operation covers ${pos} chars but document is ${doc.length} chars`,
    );
  }
  return out;
}
