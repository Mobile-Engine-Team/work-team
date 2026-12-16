import { describe, expect, test } from "bun:test";

import { createOrderedBootstrapBuffer } from "./ordered-bootstrap-buffer";

describe("ordered safety-policy bootstrap buffer", () => {
  test("events remain hidden until release, then drain once in arrival order", () => {
    const applied: string[] = [];
    const buffer = createOrderedBootstrapBuffer<string>((event) => applied.push(event));

    buffer.push("part.updated:raw-full");
    buffer.push("part.delta:tail");
    expect(applied).toEqual([]);

    buffer.release();
    buffer.release();
    expect(applied).toEqual(["part.updated:raw-full", "part.delta:tail"]);

    buffer.push("session.idle");
    expect(applied).toEqual(["part.updated:raw-full", "part.delta:tail", "session.idle"]);
  });

  test("dispose drops bootstrap events and prevents a late initializer from applying them", () => {
    const applied: string[] = [];
    const buffer = createOrderedBootstrapBuffer<string>((event) => applied.push(event));

    buffer.push("message.part.updated");
    buffer.dispose();
    buffer.release();
    buffer.push("message.part.delta");

    expect(applied).toEqual([]);
  });
});
