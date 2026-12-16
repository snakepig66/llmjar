#!/usr/bin/env python3
"""Online hot backup of the LLM Jar SQLite database.

Uses the sqlite3 online backup API so the gateway keeps serving reads and
writes while the copy runs - the service is never stopped or restarted.
The copy is verified with PRAGMA quick_check before it joins the rotation;
a failed copy is discarded and the previous backups are left untouched.

Usage:
    sqlite3_backup.py /opt/llmjar/one-api.db /opt/llmjar/backups [--keep 14]

Exit codes: 0 success, 1 backup or verification failure, 2 usage error.
The script writes one journald-friendly line per step to stdout/stderr.
"""

import argparse
import re
import os
import sqlite3
import sys
import time
from pathlib import Path


def log(msg: str) -> None:
    print(f"llmjar-backup: {msg}", flush=True)


def fail(msg: str) -> int:
    print(f"llmjar-backup: ERROR: {msg}", file=sys.stderr, flush=True)
    return 1


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Online hot backup of the LLM Jar SQLite database")
    parser.add_argument("source", type=Path, help="path to the live database, e.g. /opt/llmjar/one-api.db")
    parser.add_argument("backup_dir", type=Path, help="directory holding the rotated backup copies")
    parser.add_argument("--keep", type=int, default=14, help="number of newest copies to retain (default 14)")
    args = parser.parse_args(argv)
    if args.keep < 1:
        parser.error("--keep must be >= 1")
    return args


def run_backup(source: Path, backup_dir: Path, keep: int) -> int:
    if not source.is_file():
        return fail(f"source database not found: {source}")
    backup_dir.mkdir(parents=True, exist_ok=True)
    # The database holds password hashes and encrypted credentials; keep the
    # directory and every copy private even under a permissive umask.
    try:
        os.chmod(backup_dir, 0o700)
    except OSError as exc:
        return fail(f"cannot tighten backup directory permissions: {exc}")

    # UTC stamps keep rotation order unambiguous across DST transitions.
    # Second resolution can still collide when a run repeats quickly
    # (retry, manual verification); wait for the clock to move on.
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    while (backup_dir / f"{source.name}.{stamp}").exists():
        time.sleep(0.2)
        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    tmp_copy = backup_dir / f".{source.name}.{stamp}.tmp"
    final_copy = backup_dir / f"{source.name}.{stamp}"

    start = time.monotonic()
    src = None
    dst = None
    try:
        # A generous busy timeout keeps the copy resilient when the live
        # database is under write pressure; the online backup API simply
        # restarts pages that change underneath it.
        src = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=30)
        dst = sqlite3.connect(str(tmp_copy), timeout=30)
        src.backup(dst)
        dst.commit()
        # The copy inherits WAL mode from the live database. Fold the wal
        # back and switch the copy to rollback-journal mode so each backup
        # is one self-contained file: later read-only opens (verification,
        # manual inspection) can never strand -shm/-wal debris next to it.
        dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        dst.execute("PRAGMA journal_mode=DELETE")
    except sqlite3.Error as exc:
        return fail(f"backup copy failed: {exc}")
    finally:
        if src is not None:
            src.close()
        if dst is not None:
            dst.close()

    # Verify before rotating in. A corrupt copy must never evict a good one.
    verifier = None
    try:
        verifier = sqlite3.connect(f"file:{tmp_copy}?mode=ro", uri=True, timeout=30)
        row = verifier.execute("PRAGMA quick_check").fetchone()
        if row is None or row[0] != "ok":
            return fail(f"quick_check on the copy returned {row!r}, discarding it")
    except sqlite3.Error as exc:
        return fail(f"quick_check on the copy failed: {exc}")
    finally:
        if verifier is not None:
            verifier.close()

    # The copy is already a rollback-journal single file at this point, so
    # verification cannot strand sidecars - sweep them anyway as a safety
    # net for interrupted or partially-failed earlier states.
    for suffix in ("-shm", "-wal", "-journal"):
        debris = tmp_copy.parent / (tmp_copy.name + suffix)
        try:
            debris.unlink()
        except OSError:
            pass

    os.chmod(tmp_copy, 0o600)
    tmp_copy.rename(final_copy)
    elapsed = time.monotonic() - start
    size_mb = final_copy.stat().st_size / (1024 * 1024)
    log(f"copied {source} -> {final_copy} ({size_mb:.1f} MiB) in {elapsed:.1f}s, quick_check ok")

    # Rotate: keep the newest `keep` copies, delete older ones. Match the
    # exact timestamp suffix so WAL/journal sidecars never count as copies.
    pattern = re.compile(re.escape(source.name) + r"\.\d{8}-\d{6}$")
    copies = sorted(
        (p for p in backup_dir.iterdir() if pattern.match(p.name)),
        reverse=True,
    )
    for stale in copies[keep:]:
        stale.unlink()
        log(f"rotated out {stale.name}")
    return 0


def main() -> int:
    args = parse_args(sys.argv[1:])
    try:
        return run_backup(args.source, args.backup_dir, args.keep)
    finally:
        # A partial copy must never linger; it is unverified by definition.
        # The tmp* wildcard also sweeps -shm/-wal debris of interrupted runs.
        for orphan in args.backup_dir.glob(f".{args.source.name}.*.tmp*"):
            try:
                orphan.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    sys.exit(main())
