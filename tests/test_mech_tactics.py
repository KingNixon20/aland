"""Mech Tactics: Ricochet engine, persistence, install lifecycle, and HTTP routes.

Run: python3 tests/test_mech_tactics.py
"""
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import mech_tactics_service as mech
import server


class MechArenaTests(unittest.TestCase):
    def test_new_state_starts_a_symmetrical_duel(self):
        state = mech.new_state(seed=7)
        self.assertEqual(state["phase"], "planning")
        self.assertIsNone(state["winner"])
        self.assertEqual(state["roundNumber"], 1)
        human, theo = state["humanMech"], state["theoMech"]
        self.assertEqual((human["x"], human["y"], human["dir"]), (4, 9, "N"))
        self.assertEqual((theo["x"], theo["y"], theo["dir"]), (4, 1, "S"))
        self.assertEqual(human["hp"], mech.MAX_HP)
        self.assertEqual(theo["hp"], mech.MAX_HP)
        grid = state["grid"]
        self.assertEqual(grid["width"], 9)
        self.assertEqual(grid["height"], 11)
        for mirror in grid["mirrors"]:
            self.assertIn(mirror["slash"], ("/", "\\"))
            twin_x = 8 - mirror["x"]
            twin_y = 10 - mirror["y"]
            self.assertTrue(
                any(m["x"] == twin_x and m["y"] == twin_y for m in grid["mirrors"]),
                "mirrors must sit in 180-degree symmetric pairs",
            )

    def test_arena_seed_is_reproducible(self):
        first = mech.new_state(seed=42)["grid"]
        second = mech.new_state(seed=42)["grid"]
        self.assertEqual(first, second)

    def test_arena_has_no_duplicate_obstacles_or_center_walls(self):
        for seed in range(20):
            grid = mech.new_state(seed=seed)["grid"]
            walls = [tuple(cell) for cell in grid["walls"]]
            crates = [tuple(cell) for cell in grid["crates"]]
            hazards = [tuple(cell) for cell in grid["hazards"]]
            self.assertEqual(len(walls), len(set(walls)), f"duplicate walls in seed {seed}")
            self.assertEqual(len(crates), len(set(crates)), f"duplicate crates in seed {seed}")
            self.assertEqual(len(hazards), len(set(hazards)), f"duplicate hazards in seed {seed}")
            for wx, wy in walls:
                self.assertFalse(wx == 4 and 2 <= wy <= 8, f"wall blocks the fire lane in seed {seed}")

    def test_commands_are_validated(self):
        self.assertEqual(mech.validate_queue(["turn_left", "fire_shell", "Dash"]), ["TURN_LEFT", "FIRE_SHELL", "DASH"])
        with self.assertRaises(mech.MechError):
            mech.validate_queue(["MOVE_FORWARD"])
        with self.assertRaises(mech.MechError):
            mech.validate_queue(["MOVE_FORWARD", "MOVE_FORWARD", "JUMP"])

    def test_steps_per_round_is_configurable(self):
        short = mech.new_state(seed=1, steps=2)
        self.assertEqual(short["stepsPerRound"], 2)
        long = mech.new_state(seed=1, steps=6)
        self.assertEqual(long["stepsPerRound"], 6)
        self.assertEqual(mech.new_state(seed=1, steps=99)["stepsPerRound"], 6)
        self.assertEqual(mech.new_state(seed=1, steps=0)["stepsPerRound"], 2)

        mech.submit_queue(short, "human", ["FIRE_SHELL", "FIRE_SHELL"])
        with self.assertRaises(mech.MechError):
            mech.submit_queue(short, "theo", ["FIRE_SHELL"] * 3)
        mech.submit_queue(short, "theo", ["TURN_LEFT", "FIRE_SHELL"])
        self.assertIsNotNone(short["lastRoundReplay"])
        self.assertEqual(len(short["lastRoundReplay"]["steps"]), 2)

        mech.submit_queue(long, "human", ["FIRE_SHELL"] * 6)
        mech.submit_queue(long, "theo", ["RAISE_SHIELD"] * 6)
        self.assertEqual(len(long["lastRoundReplay"]["steps"]), 6)

    def test_auto_queue_matches_steps_per_round(self):
        for steps in (2, 3, 4, 5, 6):
            state = mech.new_state(seed=5, steps=steps)
            queue = mech.auto_queue(state, "theo")
            self.assertEqual(len(queue), steps)
            self.assertTrue(all(command in mech.COMMANDS for command in queue))


class MechResolutionTests(unittest.TestCase):
    def _locked_state(self, human_queue, theo_queue, seed=3):
        state = mech.new_state(seed=seed)
        state["humanMech"]["x"], state["humanMech"]["y"] = 4, 9
        state["theoMech"]["x"], state["theoMech"]["y"] = 4, 1
        state["humanMech"]["dir"], state["theoMech"]["dir"] = "N", "S"
        state["grid"] = {
            "width": 9, "height": 11, "walls": [], "mirrors": [], "crates": [],
            "hazards": [], "pickups": [],
        }
        state["humanMech"]["lockedQueue"] = list(human_queue)
        state["theoMech"]["lockedQueue"] = list(theo_queue)
        return state

    def test_turn_and_move_resolve_per_step(self):
        state = self._locked_state(["TURN_LEFT", "MOVE_FORWARD", "TURN_RIGHT"], ["RAISE_SHIELD"] * 3)
        replay = mech.resolve_round(state)
        self.assertEqual(replay["steps"][0]["commands"]["human"], "TURN_LEFT")
        self.assertEqual(state["humanMech"]["dir"], "N")
        self.assertEqual(state["humanMech"]["x"], 3)
        self.assertEqual(state["humanMech"]["y"], 9)
        self.assertEqual(state["phase"], "planning")
        self.assertEqual(state["roundNumber"], 2)
        self.assertIsNone(state["humanMech"]["lockedQueue"])

    def test_fire_shell_travels_and_damages(self):
        state = self._locked_state(["FIRE_SHELL", "RAISE_SHIELD", "RAISE_SHIELD"], ["MOVE_FORWARD"] * 3)
        replay = mech.resolve_round(state)
        shell = replay["steps"][0]["projectiles"][0]
        self.assertEqual(shell["hit"], "theo")
        self.assertEqual(state["theoMech"]["hp"], mech.MAX_HP - 1)
        self.assertGreaterEqual(len(shell["points"]), 8)

    def test_mirror_bounces_shell(self):
        state = self._locked_state(["FIRE_SHELL", "RAISE_SHIELD", "RAISE_SHIELD"], ["RAISE_SHIELD"] * 3)
        state["grid"]["mirrors"] = [{"x": 4, "y": 5, "slash": "/"}]
        replay = mech.resolve_round(state)
        shell = replay["steps"][0]["projectiles"][0]
        self.assertEqual(len(shell["bounces"]), 1)
        self.assertEqual(shell["bounces"][0]["slash"], "/")
        self.assertIsNone(shell["hit"])
        # `/` turns a northbound shell east: it exits the grid at the right edge.
        self.assertEqual(shell["points"][-1], [8, 5])
        self.assertEqual(shell["points"][1], [4, 8])

    def test_shield_blocks_exactly_one_hit(self):
        state = self._locked_state(
            ["FIRE_SHELL", "FIRE_SHELL", "RAISE_SHIELD"],
            ["RAISE_SHIELD", "TURN_LEFT", "TURN_LEFT"],
        )
        mech.resolve_round(state)
        self.assertEqual(state["theoMech"]["hp"], mech.MAX_HP - 1)

    def test_raised_shield_blocks_every_shell_in_its_step(self):
        state = self._locked_state(["FIRE_SHELL", "FIRE_SHELL", "FIRE_SHELL"], ["RAISE_SHIELD"] * 3)
        mech.resolve_round(state)
        self.assertEqual(state["theoMech"]["hp"], mech.MAX_HP)

    def test_dash_breaks_crates(self):
        state = self._locked_state(["DASH", "RAISE_SHIELD", "RAISE_SHIELD"], ["RAISE_SHIELD"] * 3)
        state["grid"]["crates"] = [[4, 7], [4, 8]]
        mech.resolve_round(state)
        self.assertNotIn([4, 8], state["grid"]["crates"])
        self.assertNotIn([4, 7], state["grid"]["crates"])
        self.assertEqual(state["humanMech"]["y"], 7)

    def test_crate_stops_shell(self):
        state = self._locked_state(["FIRE_SHELL", "RAISE_SHIELD", "RAISE_SHIELD"], ["RAISE_SHIELD"] * 3)
        state["grid"]["crates"] = [[4, 5]]
        replay = mech.resolve_round(state)
        shell = replay["steps"][0]["projectiles"][0]
        self.assertIsNone(shell["hit"])
        self.assertEqual(shell["destroyedCrate"], [4, 5])
        self.assertNotIn([4, 5], state["grid"]["crates"])

    def test_hazard_damages_and_pickup_repairs(self):
        state = self._locked_state(["MOVE_FORWARD", "MOVE_FORWARD", "RAISE_SHIELD"], ["RAISE_SHIELD"] * 3)
        state["grid"]["hazards"] = [[4, 8]]
        state["humanMech"]["hp"] = 2
        state["grid"]["pickups"] = [{"x": 4, "y": 7, "kind": "repair"}]
        mech.resolve_round(state)
        self.assertEqual(state["humanMech"]["hp"], 2)

    def test_simultaneous_collision_keeps_both_in_place(self):
        state = self._locked_state(["MOVE_FORWARD"] * 3, ["MOVE_FORWARD"] * 3)
        state["humanMech"]["y"], state["theoMech"]["y"] = 6, 4
        mech.resolve_round(state)
        self.assertEqual((state["humanMech"]["x"], state["humanMech"]["y"]), (4, 6))
        self.assertEqual((state["theoMech"]["x"], state["theoMech"]["y"]), (4, 4))

    def test_first_to_zero_hp_wins(self):
        state = self._locked_state(["FIRE_SHELL", "FIRE_SHELL", "FIRE_SHELL"], ["TURN_LEFT"] * 3)
        state["humanMech"]["y"] = 2
        state["theoMech"]["y"] = 1
        state["theoMech"]["hp"] = 1
        mech.resolve_round(state)
        self.assertEqual(state["winner"], "human")
        self.assertEqual(state["phase"], "finished")
        self.assertEqual(state["stats"]["humanWins"], 1)

    def test_draw_when_both_die(self):
        state = self._locked_state(["RAISE_SHIELD"] * 3, ["RAISE_SHIELD"] * 3)
        state["humanMech"]["hp"] = 1
        state["theoMech"]["hp"] = 1
        state["humanMech"]["y"] = 5
        state["theoMech"]["y"] = 5
        state["humanMech"]["x"] = 4
        state["theoMech"]["x"] = 4
        state["grid"]["hazards"] = [[4, 5]]
        mech.resolve_round(state)
        self.assertIsNone(state["winner"])
        self.assertEqual(state["phase"], "finished")

    def test_queues_hidden_until_resolution(self):
        state = mech.new_state(seed=1)
        mech.submit_queue(state, "theo", ["FIRE_SHELL", "TURN_LEFT", "DASH"], banter="Nice try.")
        view = mech.public_state(state, viewer="human")
        self.assertIsNone(view["theoMech"]["lockedQueue"])
        self.assertTrue(view["waitingForTheo"] is False)
        mech.submit_queue(state, "human", ["MOVE_FORWARD", "FIRE_SHELL", "RAISE_SHIELD"], banter="gl")
        view = mech.public_state(state, viewer="human")
        self.assertEqual(view["theoMech"]["trashTalk"], "Nice try.")
        self.assertEqual(view["humanMech"]["banter"], "gl")
        self.assertIsNotNone(view["lastRoundReplay"])

    def test_inspect_hides_human_queue_while_planning(self):
        state = mech.new_state(seed=2)
        mech.submit_queue(state, "human", ["FIRE_SHELL", "DASH", "TURN_LEFT"])
        payload = mech.inspect(state, viewer="theo")
        self.assertTrue(payload["waitingForTheo"])
        self.assertIsNone(payload["humanMech"]["lockedQueue"])
        self.assertIn("H=", payload["ascii"])
        self.assertIn("firingLines", payload)
        self.assertIn("N", payload["firingLines"])

    def test_submit_rejects_bad_transitions(self):
        state = mech.new_state(seed=4)
        mech.submit_queue(state, "human", ["FIRE_SHELL"] * 3)
        with self.assertRaises(mech.MechError):
            mech.submit_queue(state, "human", ["DASH"] * 3)
        mech.submit_queue(state, "theo", ["FIRE_SHELL"] * 3)
        with self.assertRaises(mech.MechError):
            mech.submit_queue(state, "human", ["DASH"] * 3)

    def test_auto_queue_is_legal_and_deterministic(self):
        state = mech.new_state(seed=5)
        first = mech.auto_queue(state, "theo")
        second = mech.auto_queue(state, "theo")
        self.assertEqual(first, second)
        self.assertEqual(len(first), 3)
        self.assertTrue(all(command in mech.COMMANDS for command in first))


class MechPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_install_reset_returns_to_zero_state(self):
        installed = server.install_phone_app(self.user["id"], "mech-tactics")
        self.assertEqual([entry["app_id"] for entry in installed["installed"]], ["mech-tactics"])
        self.assertEqual(installed["app"]["name"], "Mech Tactics: Ricochet")

        result = server.mech_tactics_do_action(self.user["id"], "submit_queue", actor="human", queue=["FIRE_SHELL"] * 3)
        self.assertTrue(result["waitingForTheo"])

        server.reset_user_account(self.user["id"])
        self.assertEqual(server.list_installed_apps(self.user["id"]), [])
        state = server.load_mech_tactics_state(self.user["id"])
        self.assertEqual(state["roundNumber"], 1)
        self.assertIsNone(state["humanMech"]["lockedQueue"])

    def test_state_is_isolated_per_user(self):
        bob = server.create_user("bob", "Bob", "bob@example.com", "correct horse battery")
        server.mech_tactics_do_action(self.user["id"], "submit_queue", actor="human", queue=["DASH"] * 3)
        self.assertIsNone(server.load_mech_tactics_state(bob["id"])["humanMech"]["lockedQueue"])
        self.assertEqual(server.load_mech_tactics_state(self.user["id"])["humanMech"]["lockedQueue"], ["DASH"] * 3)

    def test_lock_moves_helper_resolves_round(self):
        server.mech_tactics_do_action(self.user["id"], "submit_queue", actor="human", queue=["FIRE_SHELL"] * 3)
        view = server.mech_tactics_lock_moves(self.user["id"], ["RAISE_SHIELD"] * 3, taunt="hold the line")
        self.assertTrue(view["ok"])
        self.assertIsNotNone(view["lastRoundReplay"])
        self.assertEqual(view["theoMech"]["trashTalk"], "hold the line")


class MechEndpointTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:%d" % self.port
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        status, payload, _ = self.request("/api/auth/signup", "POST", {
            "displayName": "Alice", "username": "alice", "email": "alice@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_catalog_lists_mech_tactics(self):
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(status, 200, payload)
        match = [app for app in payload["apps"] if app["id"] == "mech-tactics"]
        self.assertEqual(len(match), 1)
        self.assertEqual(match[0]["installed"], False)
        self.assertEqual(match[0]["category"], "Games")
        # The client's app sync derives valid ids from this catalog and merges
        # them with `installed` — a new app must appear in both after install.
        self.request("/api/apps/install", "POST", {"appId": "mech-tactics"})
        status, payload, _ = self.request("/api/apps")
        self.assertIn("mech-tactics", payload["installed"])
        self.assertIn("mech-tactics", [app["id"] for app in payload["apps"]])

    def test_install_state_action_and_hidden_queues(self):
        status, payload, _ = self.request("/api/apps/install", "POST", {"appId": "mech-tactics"})
        self.assertEqual(status, 200, payload)
        self.assertIn("mech-tactics", payload["installed"])

        status, payload, _ = self.request("/api/apps/mech-tactics/state")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["phase"], "planning")
        self.assertIsNone(payload["theoMech"]["lockedQueue"])
        self.assertEqual(payload["humanMech"]["hp"], 3)

        status, payload, _ = self.request("/api/apps/mech-tactics/action", "POST", {
            "action": "submit_queue", "actor": "theo",
            "queue": ["DASH", "DASH", "DASH"], "banter": "hidden taunt",
        })
        self.assertEqual(status, 200, payload)

        status, payload, _ = self.request("/api/apps/mech-tactics/state")
        self.assertIsNone(payload["theoMech"]["lockedQueue"])

        status, payload, _ = self.request("/api/apps/mech-tactics/action", "POST", {
            "action": "submit_queue", "actor": "human",
            "queue": ["TURN_LEFT", "MOVE_FORWARD", "FIRE_SHELL"], "banter": "ready",
        })
        self.assertEqual(status, 200, payload)
        self.assertIsNotNone(payload["lastRoundReplay"])
        self.assertEqual(payload["theoMech"]["trashTalk"], "hidden taunt")
        self.assertEqual(payload["humanMech"]["banter"], "ready")

    def test_new_match_and_auto_queue_actions(self):
        self.request("/api/apps/install", "POST", {"appId": "mech-tactics"})
        status, payload, _ = self.request("/api/apps/mech-tactics/action", "POST", {"action": "new_match", "steps": 4})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["roundNumber"], 1)
        self.assertEqual(payload["stepsPerRound"], 4)

        self.request("/api/apps/mech-tactics/action", "POST", {
            "action": "submit_queue", "actor": "human",
            "queue": ["FIRE_SHELL"] * 4,
        })
        status, payload, _ = self.request("/api/apps/mech-tactics/action", "POST", {
            "action": "auto_queue", "actor": "theo",
        })
        self.assertEqual(status, 200, payload)
        self.assertIsNotNone(payload["lastRoundReplay"])
        self.assertEqual(len(payload["autoMoves"]), 4)

    def test_invalid_queue_is_rejected(self):
        self.request("/api/apps/install", "POST", {"appId": "mech-tactics"})
        status, payload, _ = self.request("/api/apps/mech-tactics/action", "POST", {
            "action": "submit_queue", "actor": "human", "queue": ["JUMP"],
        })
        self.assertEqual(status, 400, payload)
        self.assertIn("error", payload)


if __name__ == "__main__":
    unittest.main()
