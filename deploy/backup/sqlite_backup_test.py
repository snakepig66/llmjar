"""Acceptance test for sqlite_backup.py: hot backup under concurrent writes.

Simulates a live gateway database being hammered by writer threads while the
backup script runs. Acceptance criteria from the upgrade plan:
  1. writers never see an interruption (no sqlite errors, no stalls fatal to commits)
  2. the produced backup passes PRAGMA integrity_check
"""

import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

SCRIPT = Path(__file__).parent / "sqlite_backup.py"


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="backup-test-"))
    db = tmp / "live.db"
    backup_dir = tmp / "backups"

    setup = sqlite3.connect(db)
    setup.execute("PRAGMA journal_mode=WAL")
    setup.execute("CREATE TABLE traffic (id INTEGER PRIMARY KEY, payload TEXT)")
    setup.commit()
    setup.close()

    stop = threading.Event()
    errors: list[str] = []
    commits = [0]

    def writer(worker: int) -> None:
        try:
            conn = sqlite3.connect(db, timeout=30)
            conn.execute("PRAGMA busy_timeout=30000")
            i = 0
            while not stop.is_set():
                conn.execute("INSERT INTO traffic (payload) VALUES (?)", (f"w{worker}-{i}" + "x" * 200,))
                conn.commit()
                i += 1
                commits[0] += 1
            conn.close()
        except sqlite3.Error as exc:
            errors.append(f"writer{worker}: {exc}")

    threads = [threading.Thread(target=writer, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()

    # Let the writers ramp up, then run the backup mid-write.
    time.sleep(0.5)
    result = subprocess.run(
        [sys.executable, str(SCRIPT), str(db), str(backup_dir), "--keep", "14"],
        capture_output=True, text=True, timeout=120,
    )
    time.sleep(0.3)
    stop.set()
    for t in threads:
        t.join()

    failures = []
    if result.returncode != 0:
        failures.append(f"backup exited {result.returncode}: {result.stderr.strip()}")
    if errors:
        failures.append(f"writer interruptions: {errors[:3]}")

    def real_copies() -> list[Path]:
        # Match exact timestamped copies only; sidecar artifacts never count.
        return sorted(
            p for p in backup_dir.iterdir()
            if p.name.startswith("live.db.2") and len(p.name) == len("live.db.") + 15
        )

    copies = real_copies()
    if len(copies) != 1:
        failures.append(f"expected exactly one backup copy, found {len(copies)}")
    else:
        verifier = sqlite3.connect(f"file:{copies[0]}?mode=ro", uri=True)
        row = verifier.execute("PRAGMA integrity_check").fetchone()
        count = verifier.execute("SELECT COUNT(*) FROM traffic").fetchone()[0]
        verifier.close()
        if row is None or row[0] != "ok":
            failures.append(f"integrity_check: {row!r}")
        print(f"backup rows: {count}, live commits: {commits[0]}")

    # Rotation check: run twice more with --keep 2 and confirm pruning.
    for _ in range(2):
        time.sleep(1.1)  # distinct timestamps
        rotation = subprocess.run([sys.executable, str(SCRIPT), str(db), str(backup_dir), "--keep", "2"],
                                  capture_output=True, text=True, timeout=120)
        if rotation.returncode != 0:
            failures.append(f"rotation run failed: {rotation.stderr.strip()[-150:]}")
    remaining = real_copies()
    if len(remaining) > 2:
        failures.append(f"rotation kept {len(remaining)} copies, expected <= 2")

    print(f"copies after rotation: {len(remaining)}, stdout sample: {result.stdout.strip()[:120]}")
    if failures:
        for f in failures:
            print(f"FAIL: {f}")
        return 1
    print("PASS: zero writer interruption, integrity_check ok, rotation correct")
    return 0


if __name__ == "__main__":
    sys.exit(main())
