"""PostgreSQL archive_command and restore_command for the private lab volume."""
import filecmp
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile


def archive(src, dest):
    # Publish a complete, flushed file without ever overwriting an existing segment.
    with tempfile.NamedTemporaryFile(dir=dest.parent) as tmp:
        with src.open("rb") as stream:
            shutil.copyfileobj(stream, tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
        try:
            os.link(tmp.name, dest)
        except FileExistsError:
            if not filecmp.cmp(tmp.name, dest, shallow=False):
                raise RuntimeError(f"archive collision for {dest.name}")
        with_directory = os.open(dest.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(with_directory)
        finally:
            os.close(with_directory)


if __name__ == "__main__":
    action, name, path = sys.argv[1:]
    if not re.fullmatch(r"[A-F0-9]{24}(?:\.[A-F0-9]{8}\.backup|\.partial)?|[A-F0-9]{8}\.history", name):
        sys.exit("invalid archive filename")
    target = Path("/archive") / name
    if action == "archive":
        archive(Path(path), target)
    elif action == "restore":
        if not target.is_file():
            sys.exit(1)
        shutil.copyfile(target, path)
        print(f"cardnet restored {name}", file=sys.stderr)
    else:
        sys.exit("unknown action")
