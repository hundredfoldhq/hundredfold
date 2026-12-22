// A fake opencode goes when the test run that started it goes. The pool starts a server detached, in its own process
// group, so nothing else takes it down when a run is killed, or when a test ends with a start still in flight.
//
// The parent covers a spawner that dies (on Windows a process keeps the dead parent's id). HUNDREDFOLD_TEST_OWNER_PID,
// the vitest worker (vitest.setup.ts), covers the rest: a spawner that died before this line ran, and a shell between
// the worker and this process that outlives the worker.
// A scoped launch drops the variable from its environment, so the scoped tests' wrappers export it again.
const parent = process.ppid;
const owner = Number(process.env.HUNDREDFOLD_TEST_OWNER_PID) || 0;

function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code !== "EPERM";
  }
}

setInterval(() => {
  if (process.ppid !== parent || (owner && gone(owner))) process.exit(0);
}, 200).unref();
