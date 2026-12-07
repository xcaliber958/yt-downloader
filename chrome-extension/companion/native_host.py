"""Chrome Native Messaging host that wakes bridge.py strictly on demand."""

from __future__ import annotations

import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import time

BRIDGE_PORT = 17420
COMPANION_DIR = Path(__file__).resolve().parent


def _read_message() -> dict:
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return {}
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len <= 0 or msg_len > 1024 * 1024:
        return {}
    payload = sys.stdin.buffer.read(msg_len)
    return json.loads(payload.decode("utf-8"))


def _write_message(obj: dict) -> None:
    encoded = json.dumps(obj).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def _bridge_up() -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.25)
        return s.connect_ex(("127.0.0.1", BRIDGE_PORT)) == 0


def _launch_on_demand_bridge(idle_seconds: int = 300) -> bool:
    if _bridge_up():
        return True

    py_dir = Path(sys.executable).parent
    pythonw = py_dir / "pythonw.exe"
    exe = str(pythonw if pythonw.is_file() else Path(sys.executable))
    bridge_script = str(COMPANION_DIR / "bridge.py")

    flags = (
        getattr(subprocess, "DETACHED_PROCESS", 0)
        | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    )
    subprocess.Popen(
        [exe, bridge_script, "--idle-exit", str(idle_seconds)],
        cwd=str(COMPANION_DIR),
        creationflags=flags,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
    )
    for _ in range(30):
        if _bridge_up():
            return True
        time.sleep(0.15)
    return False


if __name__ == "__main__":
    _msg = _read_message()
    ok = _launch_on_demand_bridge(idle_seconds=int(_msg.get("idle_seconds", 300)))
    _write_message({"ok": ok, "port": BRIDGE_PORT})
