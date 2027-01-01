import { beforeEach, describe, expect, it } from "vitest";
import type { StoreId } from "../types.js";
import { searchTerms } from "../word-search.js";
import { agent, DAY, person, platform, setup, stores, support, type Harness } from "./harness.js";

let h: Harness;

beforeEach(async () => {
  h = await setup();
});

const write = (text: string, store: StoreId = support, extra: { todoId?: string; kind?: "fact" | "log" } = {}) =>
  h.service.write({ stores: [store], store, text, kind: extra.kind, by: { ...agent, todoId: extra.todoId } });

const recall = (query: string, extra: { stores?: StoreId[]; limit?: number; todoId?: string; kind?: "fact" | "log" } = {}) =>
  h.service.recall({ stores, query, ...extra });

const texts = async (...args: Parameters<typeof recall>) => (await recall(...args)).entries.map((entry) => entry.text);

describe("a backend that answers with other stores' entries (SC-001)", () => {
  it("never gets one through, by any namespace or id", async () => {
    const mine = write("support knows the printer password rotates");
    const theirs = write("platform knows the root password", platform);
    const company = write("everyone knows the guest password", "company");
    await h.index();
    const refOf = (id: string) => h.db.prepare("SELECT index_ref FROM memory_entries WHERE id = ?").pluck().get(id) as string;
    h.backend.lies = [
      { ref: refOf(theirs.id), score: 99, entryId: theirs.id },
      { ref: "ref-unknown", score: 99, entryId: theirs.id },
      { ref: refOf(theirs.id), score: 99, entryId: mine.id },
    ];
    const answer = await recall("password");
    expect(answer.entries.map((entry) => entry.id).sort()).toEqual([mine.id, company.id].sort());
    expect(answer).toMatchObject({ degraded: false, stores });
  });

  it("is asked only about the namespaces of the stores asked for", async () => {
    write("a", support);
    write("b", platform);
    await h.index();
    await recall("a", { limit: 5 });
    const asked = h.backend.calls.filter((call) => call.method === "search").map((call) => [call.args[0], call.args[2]]);
    expect(asked).toEqual([[h.namespace(support), 15]]);
  });
});

describe("copies the record does not refer to", () => {
  const deletes = () => h.jobs().filter((job) => job.op === "delete").map((job) => job.ref);

  it("are ignored while the entry is pending, and removed once it has another or is archived", async () => {
    const entry = write("the staging key lives in the vault");
    const early = await h.backend.put(h.namespace(support), entry.id, "the staging key lives in the vault");
    await recall("staging key");
    expect(deletes()).toEqual([]);

    await h.index();
    await recall("staging key");
    await recall("staging key");
    expect(deletes()).toEqual([early]);
    expect(h.jobs().find((job) => job.ref === early)).toMatchObject({ entry_id: null, namespace: h.namespace(support) });
  });

  it("are left when their entry is unknown here, and removed when it was deleted for good", async () => {
    write("something so the store exists");
    await h.index();
    const foreign = await h.backend.put(h.namespace(support), "mem_of_another_instance", "shared words");
    const deleted = await h.backend.put(h.namespace(support), "mem_deleted", "shared words");
    h.db.prepare("INSERT INTO memory_activity (ref, at, action, entry_id) VALUES ('mac_1', 'then', 'delete', 'mem_deleted')").run();
    await recall("shared words");
    expect(deletes()).toEqual([deleted]);
    expect(deletes()).not.toContain(foreign);
  });
});

describe("when the backend cannot answer", () => {
  it.each(["down", "open", "unauthorised"] as const)("answers from a word search, says so, and sends nothing (%s)", async (state) => {
    write("releases go out on Monday");
    await h.index();
    h.backend.calls.length = 0;
    h.backend.state = state;
    expect(await recall("Monday releases")).toMatchObject({ degraded: true, entries: [{ text: "releases go out on Monday" }] });
    expect(h.backend.calls).toEqual([]);
  });

  it("does the same when a search fails", async () => {
    write("releases go out on Monday");
    await h.index();
    const service = (await import("../service.js")).createMemoryService({ backend: () => h.backend, now: h.clock.now });
    h.backend.state = "down";
    await expect(service.recall({ stores, query: "Monday" })).resolves.toMatchObject({ degraded: true, entries: [{}] });
  });

  it("waits for a slow one and reads the record as it is by then", async () => {
    const entry = write("releases go out on Monday");
    await h.index();
    h.backend.delayMs = 20;
    const answer = recall("Monday");
    h.service.archive({ stores, id: entry.id, version: 1, by: person });
    expect((await answer).entries).toEqual([]);
  });
});

describe("what is answered", () => {
  it("is the index's hits by score and strength, then what words add", async () => {
    write("alpha beta gamma");
    h.clock.advance(400 * DAY);
    write("alpha beta");
    await h.index();
    write("gamma only, still waiting to be indexed");
    // Full match but faded: 3/3 × 0.7 against 2/3 × 1.
    expect(await texts("alpha beta gamma")).toEqual(["alpha beta gamma", "alpha beta", "gamma only, still waiting to be indexed"]);
  });

  it("keeps room for what is still waiting to be indexed when the index alone would fill it", async () => {
    for (let n = 0; n < 4; n += 1) write(`rota note ${n}`);
    await h.index();
    write("rota note written just now");
    const answer = await texts("rota note", { limit: 4 });
    expect(answer).toHaveLength(4);
    expect(answer[3]).toBe("rota note written just now");
  });

  it("adds back an edited entry whose old copy the index ranks below the last place", async () => {
    for (let n = 0; n < 8; n += 1) write(`deploy window friday filler ${n}`);
    const edited = write("deploy notes");
    await h.index();
    h.service.edit({ stores, id: edited.id, version: 1, text: "deploy window friday is cancelled", by: person });
    const answer = await texts("deploy window friday", { limit: 8 });
    expect(answer).toHaveLength(8);
    expect(answer.at(-1)).toBe("deploy window friday is cancelled");
  });

  it("answers each entry once when a waiting one is among the last hits", async () => {
    for (let n = 0; n < 9; n += 1) write(`deploy window friday filler ${n}`);
    await h.index();
    const [last] = (await recall("deploy window friday", { limit: 8 })).entries.slice(-1);
    h.service.edit({ stores, id: last!.id, version: 1, text: "deploy window friday moved", by: person });
    const answer = await texts("deploy window friday", { limit: 8 });
    expect(new Set(answer).size).toBe(8);
    expect(answer).toContain("deploy window friday moved");
  });

  it("searches a long query by its eight longest words, equal lengths in the order asked", async () => {
    write("so is it");
    write("quarterly invoicing");
    h.backend.state = "down";
    const long = "so is it the and for but not you all can had her was one our out day quarterly invoicing";
    expect(await texts(long)).toEqual(["quarterly invoicing"]);
    expect(await texts("so is it")).toEqual(["so is it"]);
    expect(searchTerms("jj ii hh gg ff ee dd cc bb aa")).toEqual(["jj", "ii", "hh", "gg", "ff", "ee", "dd", "cc"]);
  });

  it("refuses a kind there is none of", async () => {
    await expect(recall("x", { kind: "facts" as never })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("covers only live entries of the stores and kind asked, each once", async () => {
    write("shared words fact");
    write("shared words log", support, { kind: "log" });
    write("shared words elsewhere", platform);
    const gone = write("shared words archived");
    h.service.archive({ stores, id: gone.id, version: 1, by: person });
    expect(await texts("shared words", { kind: "log" })).toEqual(["shared words log"]);
    await h.index();
    expect(await texts("shared words", { kind: "log" })).toEqual(["shared words log"]);
    expect((await texts("shared words")).sort()).toEqual(["shared words fact", "shared words log"]);
  });

  it("makes what it returns strong again, and nothing else", async () => {
    write("returned note");
    write("unmatched entry");
    h.clock.advance(30 * DAY);
    const [entry] = (await recall("returned note", { limit: 1 })).entries;
    expect(entry).toMatchObject({ recallCount: 1, version: 1, lastUsedAt: h.clock.now().toISOString() });
    expect(entry!.strength).toBeCloseTo(Math.SQRT1_2, 6);
    const rows = h.db.prepare("SELECT text, recall_count, strength_at FROM memory_entries ORDER BY text").all();
    expect(rows).toMatchObject([{ recall_count: 1, strength_at: h.clock.now().toISOString() }, { recall_count: 0 }]);
  });

  it("says when an agent last used an entry, which an edit or a restore is not", async () => {
    const { id } = write("rotate the pager weekly");
    const lastUsed = () => h.service.get({ stores, id }).lastUsedAt;
    expect(lastUsed()).toBeNull();
    h.clock.advance(DAY);
    await recall("pager");
    const used = h.clock.now().toISOString();
    expect(lastUsed()).toBe(used);
    h.clock.advance(DAY);
    h.service.edit({ stores, id, text: "rotate the pager daily", version: 1, by: person });
    h.service.archive({ stores, id, version: 2, by: person });
    h.service.restore({ stores, id, version: 3, by: person });
    expect(lastUsed()).toBe(used);
  });

  it.each([0, 26, 1.5])("refuses a limit of %s", async (limit) => {
    await expect(recall("x", { limit })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("refuses an empty query, and answers nothing for one with no words or no stores", async () => {
    write("something");
    await expect(recall("  ")).rejects.toMatchObject({ code: "bad_request" });
    h.backend.state = "down";
    expect(await texts("\"*(")).toEqual([]);
    expect(await texts("something", { stores: [] })).toEqual([]);
  });
});

describe("word search order (plan M17)", () => {
  const mine = ["invoice", "invoice printer", "printer toner invoice", "toner"];

  async function order(withOthers: boolean): Promise<string[]> {
    h = await setup();
    h.backend.state = "down";
    for (const text of mine) {
      write(text);
      h.clock.advance(1000);
      if (withOthers) for (let n = 0; n < 20; n += 1) write("toner toner toner supplies", platform);
    }
    return texts("toner printer invoice");
  }

  it("is by how many of the terms an entry has, then newest, whatever other stores hold", async () => {
    const alone = await order(false);
    expect(alone).toEqual(["printer toner invoice", "invoice printer", "toner", "invoice"]);
    expect(await order(true)).toEqual(alone);
  });
});

describe("the session's own project (plan M18)", () => {
  let inProject: string;
  let outside: string;
  let projectId: string;

  beforeEach(async () => {
    const { createProject } = await import("../../work-items/projects.js");
    const { createWorkItem } = await import("../../work-items/store.js");
    projectId = createProject({ department: "support", name: `Website ${Math.random().toString(36).slice(2, 8)}`, createdBy: "operator" }).id;
    inProject = createWorkItem({ title: "in the project", department: "support", projectId, createdBy: "operator" }).id;
    outside = createWorkItem({ title: "outside it", department: "support", createdBy: "operator" }).id;
  });

  const move = async (todo: string, project: string | null) => {
    const { setWorkItemProject } = await import("../../work-items/project-membership.js");
    setWorkItemProject(todo, project, "operator");
  };

  it("orders close hits and hides none", async () => {
    write("cache rules for the site", support, { todoId: inProject });
    h.clock.advance(1000);
    write("cache rules for the shop", support, { todoId: outside });
    await h.index();
    expect(await texts("cache rules")).toEqual(["cache rules for the shop", "cache rules for the site"]);
    expect(await texts("cache rules", { todoId: inProject })).toEqual(["cache rules for the site", "cache rules for the shop"]);
    // Too little to bury a much better answer from elsewhere.
    expect(await texts("cache rules shop", { todoId: inProject })).toEqual(["cache rules for the shop", "cache rules for the site"]);
  });

  it("breaks ties in a word search, and no more", async () => {
    write("cache rules one", support, { todoId: inProject });
    h.clock.advance(1000);
    write("cache rules two", support, { todoId: outside });
    write("cache only, newest");
    h.backend.state = "down";
    expect(await texts("cache rules", { todoId: inProject })).toEqual(["cache rules one", "cache rules two", "cache only, newest"]);
  });

  it("follows the entry's Todo to the project it is in now", async () => {
    write("cache rules one", support, { todoId: outside });
    h.clock.advance(1000);
    write("cache rules two");
    h.backend.state = "down";
    expect((await texts("cache rules", { todoId: inProject }))[0]).toBe("cache rules two");
    await move(outside, projectId);
    expect((await texts("cache rules", { todoId: inProject }))[0]).toBe("cache rules one");
  });
});
