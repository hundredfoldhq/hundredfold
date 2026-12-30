# Runs a command in a terminal of its own and types Ctrl-C a given time after it says its grant started,
# as a person would. Prints the command's exit status, or "still there", and when Ctrl-C was typed: nanoseconds on the
# clock all processes share, or "never".
#
#   term.py <milliseconds> <command...>
import os
import pty
import select
import signal
import sys
import time

delay = float(sys.argv[1]) / 1000
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
said = b""
press_at = None
pressed = False
pressed_at = None
deadline = time.time() + 90
while time.time() < deadline:
    if press_at is None and b"started with" in said:
        press_at = time.time() + delay
    if press_at is not None and not pressed and time.time() >= press_at:
        pressed_at = time.monotonic_ns()
        os.write(terminal, b"\x03")
        pressed = True
    wait = 0.05 if press_at is None or pressed else max(0.0, min(0.05, press_at - time.time()))
    try:
        if select.select([terminal], [], [], wait)[0]:
            said += os.read(terminal, 4096)
    except OSError:
        time.sleep(0.01)
    done, status = os.waitpid(pid, os.WNOHANG)
    if done:
        print(os.waitstatus_to_exitcode(status), pressed_at or "never")
        sys.exit(0)
os.killpg(pid, signal.SIGKILL)
print("still there", pressed_at or "never")
