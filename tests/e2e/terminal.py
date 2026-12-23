"""Run a command in a terminal and type into it.

usage: terminal.py '{"size": [40, 100], "steps": [["wait for this", "type this"]]}' command...
Prints what the terminal showed and ends with the status of the command, or 97 after 20 s.
"""

import fcntl, json, os, pty, select, struct, sys, termios, time

script = json.loads(sys.argv[1])
pid, terminal = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", *script["size"], 0, 0))
    os.execvp(sys.argv[2], sys.argv[2:])

shown, seen, steps = b"", 0, script["steps"]
deadline = time.monotonic() + 20
while True:
    if time.monotonic() > deadline:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
        status = 97
        break
    if select.select([terminal], [], [], 0.2)[0]:
        try:
            data = os.read(terminal, 65536)
        except OSError:
            data = b""
        if not data:
            status = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
            break
        shown += data
    # Each step looks only at what came after the one before.
    if steps and (at := shown.find(steps[0][0].encode(), seen)) >= 0:
        seen = at + len(steps[0][0].encode())
        time.sleep(0.2)
        os.write(terminal, steps.pop(0)[1].encode())

sys.stdout.buffer.write(shown)
sys.exit(status)
