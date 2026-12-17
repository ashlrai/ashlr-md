/**
 * ot.test.ts — suite for the Operational Transformation primitives.
 *
 * Covers:
 *  - apply: basic insert, delete, retain
 *  - normalise: merging adjacent same-type components
 *  - Error paths: out-of-bounds, empty text, etc.
 */

import { describe, expect, it } from "vitest";
import {
  apply,
  del,
  insert,
  normalise,
  type OtComponent,
  type OtOperation,
  retain,
  type VectorClock,
} from "./ot";

// ── Helpers ───────────────────────────────────────────────────────────────────

function op(
  id: string,
  agentId: string,
  seq: number,
  clock: VectorClock,
  components: OtComponent[],
): OtOperation {
  return { id, agentId, seq, clock, components };
}

// ── retain / insert / del builders ───────────────────────────────────────────

describe("component builders", () => {
  it("retain creates a retain component", () => {
    expect(retain(5)).toEqual({ type: "retain", count: 5 });
  });

  it("insert creates an insert component", () => {
    expect(insert("hello")).toEqual({ type: "insert", text: "hello" });
  });

  it("del creates a delete component", () => {
    expect(del(3)).toEqual({ type: "delete", count: 3 });
  });

  it("retain throws for count <= 0", () => {
    expect(() => retain(0)).toThrow(RangeError);
    expect(() => retain(-1)).toThrow(RangeError);
  });

  it("insert throws for empty string", () => {
    expect(() => insert("")).toThrow(RangeError);
  });

  it("del throws for count <= 0", () => {
    expect(() => del(0)).toThrow(RangeError);
    expect(() => del(-2)).toThrow(RangeError);
  });
});

// ── normalise ─────────────────────────────────────────────────────────────────

describe("normalise", () => {
  it("merges adjacent retains", () => {
    expect(normalise([retain(3), retain(4)])).toEqual([retain(7)]);
  });

  it("merges adjacent inserts", () => {
    expect(normalise([insert("foo"), insert("bar")])).toEqual([insert("foobar")]);
  });

  it("merges adjacent deletes", () => {
    expect(normalise([del(2), del(3)])).toEqual([del(5)]);
  });

  it("does not merge inserts across retains", () => {
    const cs = [insert("a"), retain(1), insert("b")];
    expect(normalise(cs)).toEqual(cs);
  });

  it("preserves interleaved different types", () => {
    const cs: OtComponent[] = [retain(2), insert("X"), del(1), retain(3)];
    expect(normalise(cs)).toEqual(cs);
  });

  it("handles empty input", () => {
    expect(normalise([])).toEqual([]);
  });
});

// ── apply ─────────────────────────────────────────────────────────────────────

describe("apply", () => {
  const mkOp = (components: OtComponent[]) => op("x", "a", 0, {}, components);

  it("identity op (all retain) returns the same string", () => {
    const doc = "hello";
    const o = mkOp([retain(5)]);
    expect(apply(doc, o)).toBe("hello");
  });

  it("insert at the start", () => {
    const o = mkOp([insert("Hi "), retain(5)]);
    expect(apply("world", o)).toBe("Hi world");
  });

  it("insert in the middle", () => {
    const o = mkOp([retain(2), insert("XX"), retain(3)]);
    expect(apply("abcde", o)).toBe("abXXcde");
  });

  it("insert at the end", () => {
    const o = mkOp([retain(5), insert("!")]);
    expect(apply("hello", o)).toBe("hello!");
  });

  it("delete at the start", () => {
    const o = mkOp([del(3), retain(2)]);
    expect(apply("hello", o)).toBe("lo");
  });

  it("delete in the middle", () => {
    const o = mkOp([retain(1), del(2), retain(2)]);
    expect(apply("abcde", o)).toBe("ade");
  });

  it("delete at the end", () => {
    const o = mkOp([retain(3), del(2)]);
    expect(apply("hello", o)).toBe("hel");
  });

  it("insert + delete in same op", () => {
    const o = mkOp([retain(2), del(1), insert("Z"), retain(2)]);
    expect(apply("abcde", o)).toBe("abZde");
  });

  it("insert on empty doc", () => {
    const o = mkOp([insert("new")]);
    expect(apply("", o)).toBe("new");
  });

  it("throws when retain overruns doc length", () => {
    const o = mkOp([retain(10)]);
    expect(() => apply("hi", o)).toThrow(RangeError);
  });

  it("throws when delete overruns doc length", () => {
    const o = mkOp([del(10)]);
    expect(() => apply("hi", o)).toThrow(RangeError);
  });

  it("throws when op does not cover full doc length", () => {
    const o = mkOp([retain(2)]);
    expect(() => apply("hello", o)).toThrow(RangeError);
  });
});
