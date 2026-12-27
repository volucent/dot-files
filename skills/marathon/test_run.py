"""Run with python3 -B -m unittest discover -s skills/marathon."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime
from unittest.mock import patch

import run


class Marathon(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)
        self.addCleanup(time.tzset)
        env = patch.dict(os.environ, dict(HOME=str(self.root), PATH=os.environ["PATH"],
                                         GIT_CONFIG_NOSYSTEM="1", TZ="America/New_York",
                                         XDG_STATE_HOME=str(self.root/"state"),
                                         OPENCODE_SESSION_ID="lead"), clear=True)
        env.start()
        self.addCleanup(env.stop)
        time.tzset()
        self.folder = self.root/"state/marathon"
        self.now = int(datetime(2026, 12, 27, 23, 0).timestamp())
        self.project = self.root/"project"
        self.project.mkdir()
        os.chdir(self.project)

    def call(self, op, **kwargs):
        from argparse import Namespace
        args = dict(op=op, owner="lead", id=getattr(self, "uid", None), budget="9h",
                    policy="push", mission="Improve onboarding", constraints="Synthetic data",
                    success="Fresh install passes")
        note = kwargs.pop("note", None)
        with patch.object(run.time, "time", return_value=self.now):
            result = run.execute(Namespace(**{**args, **kwargs}), self.folder, note)
        if op == "start":
            self.uid = result["id"]
        return result

    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True)

    def test_deadlines(self):
        for spec in ("9h", "until 8am", "until 08:00", "8h60m"):
            self.assertEqual(run.deadline(spec, self.now), self.now + 32400)
        for spec in ("0m", "-1h", "until 25:00", "until 0pm"):
            with self.assertRaises(ValueError):
                run.deadline(spec, self.now)
        spring = int(datetime(2026, 3, 8, 0).timestamp())
        self.assertEqual(run.deadline("until 8am", spring), spring + 7*3600)
        with self.assertRaises(ValueError):
            run.deadline("until 02:30", spring)

    def test_expiry(self):
        s = self.call("start", budget="10m")
        self.assertIsNone(s["baseline"]["base"])
        with self.assertRaises(ValueError):
            self.call("reserve", seconds=600)
        ticket = self.call("reserve", seconds=500)["wake"]["ticket"]
        self.now += 599
        self.assertEqual(self.call("guard")["phase"], "handoff")
        self.now += 1
        for op in ("guard", "note", "consume", "reserve", "takeover"):
            with self.assertRaises(ValueError):
                self.call(op, ticket=ticket, previous="lead")
        self.assertEqual(self.call("status")["status"], "expired")
        self.call("clear", ticket=ticket)

    def test_recovery_and_cancellation(self):
        start = self.call("start")
        self.call("note", note={"next": "Test offline", "blockers": "Needs approval"})
        with self.assertRaises(ValueError):
            self.call("note", note={"end": self.now + 99999})
        status = subprocess.check_output([sys.executable, "-B", run.__file__, "status", self.uid])
        recovered = json.loads(status)
        self.assertEqual(recovered["record"]["next"], "Test offline")
        self.assertEqual(recovered["end"], start["end"])
        self.call("takeover", previous="lead", owner="replacement")
        with self.assertRaises(ValueError):
            self.call("guard")
        self.call("cancel")
        with self.assertRaises(ValueError):
            self.call("guard", owner="replacement")

    def test_wake(self):
        self.call("start")
        ticket = self.call("reserve", seconds=60)["wake"]["ticket"]
        with self.assertRaises(ValueError):
            self.call("reserve", seconds=60)
        self.call("bind", ticket=ticket, job="aut_example")
        with self.assertRaises(ValueError):
            self.call("consume", ticket=ticket)
        self.now += 60
        self.call("consume", ticket=ticket)
        with self.assertRaises(ValueError):
            self.call("consume", ticket=ticket)
        self.call("finish", reason="No remaining value")
        with self.assertRaises(ValueError):
            self.call("reserve", seconds=1)

    def test_concurrent_reservation(self):
        command = [sys.executable, "-B", run.__file__]
        started = subprocess.check_output(command + ["start", "10m", "--mission", "UX",
                                                     "--constraints", "local", "--success", "usable"])
        uid = json.loads(started)["id"]
        procs = [subprocess.Popen(command + ["reserve", uid, "30"], stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL) for _ in range(2)]
        self.assertEqual(sorted(p.wait() for p in procs), [0, 1])

    def init_project(self):
        self.git("init", "-q")
        self.assertIsNone(run.snapshot()["base"])
        Path("owned").write_text("base")
        self.git("add", "owned")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "commit", "-qm", "baseline")

    def test_push_gate(self):
        self.init_project()
        self.call("start", policy="local")
        with self.assertRaisesRegex(ValueError, "disabled"):
            self.call("prepush", verified="invalid")
        self.call("finish", reason="local only")
        s = self.call("start")
        with self.assertRaisesRegex(ValueError, "dedicated"):
            self.call("prepush", verified=s["baseline"]["base"])
        self.git("checkout", "-qb", s["branch"])
        Path("owned").write_text("tested")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "commit", "-qam", "Change behavior")
        sha = self.git("rev-parse", "HEAD").strip()
        with self.assertRaisesRegex(ValueError, "verified"):
            self.call("prepush", verified="unexpected")
        self.call("prepush", verified=sha)
        Path("new").write_text("unrelated")
        with self.assertRaisesRegex(ValueError, "dirty"):
            self.call("prepush", verified=sha)

    def test_preserve_user_work(self):
        self.init_project()
        Path("owned").write_text("staged")
        self.git("add", "owned")
        Path("owned").write_text("unstaged")
        Path("new").write_text("untracked")
        before = run.snapshot()
        s = self.call("start")
        self.assertEqual(s["baseline"], before)
        work = self.root/"isolated"
        self.git("worktree", "add", "-q", "-b", s["branch"], str(work), before["base"])
        with self.assertRaises(ValueError):
            os.chdir(work)
            try:
                self.call("start")
            finally:
                os.chdir(self.project)
        (work/"owned").write_text("agent")
        self.call("cancel")
        self.assertEqual(run.snapshot(), before)
        self.assertEqual(self.git("show", ":owned"), "staged")
        self.assertEqual(Path("owned").read_text(), "unstaged")
        self.assertEqual(Path("new").read_text(), "untracked")
