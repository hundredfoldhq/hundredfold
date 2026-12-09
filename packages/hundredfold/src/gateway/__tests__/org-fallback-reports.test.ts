import { describe, expect, it } from "vitest";
import type { Employee } from "../../shared/types.js";
import { fallbackCascadeReports } from "../org-fallback-cascade.js";

const member = (name: string, extra: Partial<Employee> = {}): Employee => ({
  name, displayName: name, department: "platform", rank: "employee", engine: "claude", model: "opus", persona: "p", ...extra,
}) as Employee;

describe("fallbackCascadeReports", () => {
  it("leaves out a built-in system employee, whose fallback is not writable, and anything only reachable through it", () => {
    const registry = new Map<string, Employee>([
      ["boss", member("boss", { rank: "manager" })],
      ["worker", member("worker", { reportsTo: "boss" })],
      ["helper", member("helper", { reportsTo: "boss", system: true })],
      ["under-helper", member("under-helper", { reportsTo: "helper" })],
    ]);
    expect(fallbackCascadeReports(registry, "boss")).toEqual(["worker"]);
  });

  it("is empty for a name not in the roster", () => {
    expect(fallbackCascadeReports(new Map(), "nobody")).toEqual([]);
  });
});
