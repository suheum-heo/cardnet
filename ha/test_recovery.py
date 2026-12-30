import fcntl
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import guard
from wal import archive


class RecoveryTests(unittest.TestCase):
    def test_archive_retry_is_idempotent_collision_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, target = Path(tmp) / "wal", Path(tmp) / "published"
            src.write_bytes(b"committed WAL")
            archive(src, target)
            archive(src, target)
            src.write_bytes(b"different WAL")
            with self.assertRaises(RuntimeError):
                archive(src, target)
            self.assertEqual(target.read_bytes(), b"committed WAL")

    def setUp(self):
        self.rows = {
            k: {"key": guard.b64(guard.PREFIX + k), "value": guard.b64(v),
                "mod_revision": str(i), "lease": "35"}
            for i, (k, v) in enumerate({
                "initialize": "678", "leader": "pg1", "members/pg1": "{}",
                "sync": json.dumps({"leader": "pg1", "sync_standby": "pg2"})
            }.items(), 1)
        }

    def exercise(self, blocked, **overrides):
        replica = dict(role="replica", state="running", xlog={"paused": False},
                       database_system_identifier="678")
        replica.update(overrides)
        with tempfile.NamedTemporaryFile() as lock:
            if blocked:
                fcntl.flock(lock, fcntl.LOCK_EX)
            with patch.object(guard, "state", return_value=self.rows), \
                 patch.object(guard, "open", create=True, side_effect=lambda p, mode: open(lock.name, mode)), \
                 patch.object(guard, "request", return_value=replica), \
                 patch.object(guard.time, "sleep"), \
                 patch.object(guard, "etcd", return_value={"succeeded":False}) as txn:
                guard.check()
                return txn

    def test_no_fencing_when_process_holds_lock(self):
        self.exercise(True).assert_not_called()

    def test_no_fencing_when_candidate_paused_or_wrong_cluster(self):
        self.exercise(False, xlog={"paused":True}).assert_not_called()
        self.exercise(False, database_system_identifier="another").assert_not_called()

    def test_changed_lease(self):
        self.rows["members/pg1"]["lease"] = "88"
        self.exercise(False).assert_not_called()

    def test_only_conditional_deletion(self):
        txn = self.exercise(False)
        txn.assert_called_once()
        endpoint, body = txn.call_args.args
        self.assertEqual(endpoint, "txn")
        self.assertEqual(len(body["compare"]), 4)
        self.assertEqual({x["request_delete_range"]["key"] for x in body["success"]},
                         {self.rows[k]["key"] for k in ("leader", "members/pg1")})
