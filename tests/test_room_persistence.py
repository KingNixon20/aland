"""Room-file persistence tests. Run: python3 tests/test_room_persistence.py"""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class RoomPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_state_save_mirrors_room_to_room_file(self):
        room = {"moodLighting": "DAYLIGHT_SOFT", "items": [{"id": "chair", "type": "CHAIR"}]}
        server.write_saved_state({"agent": {"name": "ALander"}, "room": room})
        self.assertTrue((server.DATA / "state.json").is_file())
        self.assertTrue((server.DATA / "room.json").is_file())
        self.assertEqual(server.read_json(server.DATA / "room.json"), room)

    def test_room_file_recovers_a_state_missing_room(self):
        room = {"items": [{"id": "lamp", "type": "LAMP"}]}
        server.write_json(server.DATA / "state.json", {"agent": {"name": "ALander"}})
        server.write_json(server.DATA / "room.json", room)
        self.assertEqual(server.read_saved_state()["room"], room)

    def test_clearing_room_removes_the_snapshot(self):
        server.write_json(server.DATA / "room.json", {"items": [{"id": "old"}]})
        server.write_saved_state({"agent": {"name": "ALander"}, "room": None})
        self.assertFalse((server.DATA / "room.json").exists())


if __name__ == "__main__":
    unittest.main()
