import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "h-cli-recover-"));
/**
 * `hundredfold operator-account recover <email>` of an account that is not the operator's (call C79): it says who the
 * operator is now, what the account is, and what recovering it opens, and asks. Where nobody can answer it refuses, and a
 * board member's account is not turned into an owner and the operator by a command that asked nothing.
 */
it("of a board member's email asks first, changes nothing without an answer, and goes ahead with --yes", async () => {
  const { initDb } = await import("../../shared/db.js");
  const { createUser, deleteUser, getUserByEmail } = await import("../../accounts/users.js");
  const { setOperatorAccount } = await import("../../calendar/operator-account.js");
  const { runOperatorAccountRecover } = await import("../../cli/operator-account.js");
  const db = initDb();
  const gone = createUser(db, { email: "gone@example.test", displayName: "Gone", passwordHash: null, createdBy: "@operator", instanceRole: "owner" });
  createUser(db, { email: "other@example.test", displayName: "Other", passwordHash: null, createdBy: "@operator", instanceRole: "owner" });
  createUser(db, { email: "mia@example.test", displayName: "Mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
  setOperatorAccount(db, gone.id, "test", undefined, { confirm: true });
  deleteUser(db, gone.id);
  const logs: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => { logs.push(parts.join(" ")); };
  try {
    // No terminal and no --yes: it said who and what, and then refused.
    await expect(runOperatorAccountRecover("mia@example.test", {})).rejects.toThrow(/Not a terminal/);
    expect(logs.join("\n")).toMatch(/Nobody has an account that is the operator's now\. mia@example\.test is a board member's account, not an owner's/);
    expect(getUserByEmail(db, "mia@example.test")?.instanceRole).toBe("member");
    // Said yes: it goes ahead, and says what it did.
    await runOperatorAccountRecover("mia@example.test", { yes: true });
    expect(getUserByEmail(db, "mia@example.test")?.instanceRole).toBe("owner");
  } finally {
    console.log = log;
  }
}, 90_000);
