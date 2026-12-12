"""Talent book tests: SKILL.md parsing, per-user isolation, purchases, reset.

Run: python3 tests/test_talents.py
"""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class TalentTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user(
            "talentuser", "Talent User", "talent@example.com", "correct horse battery",
        )
        self.user_id = self.user["id"]

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    # ---- Layer 1: built-in catalog --------------------------------------
    def test_builtin_talents_are_listed_from_repo_folder(self):
        books = server.list_builtin_talents()
        slugs = {book["slug"] for book in books}
        self.assertIn("web-game-designer", slugs)
        book = next(item for item in books if item["slug"] == "web-game-designer")
        self.assertEqual(book["name"], "Web Game Designer")
        self.assertEqual(book["category"], "Engineering")
        self.assertEqual(book["costAl"], 0)
        self.assertEqual(book["origin"], "builtin")
        self.assertIn("update(dt)", book["body"])
        self.assertNotIn("slug:", book["body"])  # frontmatter stripped

    def test_index_is_compact_and_stable(self):
        first = server.talent_catalog_index(self.user_id)
        second = server.talent_catalog_index(self.user_id)
        self.assertEqual(first, second)
        self.assertTrue(first.startswith("TALENT BOOKS"))
        self.assertIn("web-game-designer", first)
        self.assertIn("read_talent", first)
        # Layer 1 must not leak playbook bodies (that is Layer 2's job).
        self.assertNotIn("update(dt)", first)

    def test_talent_index_returns_metadata_without_bodies(self):
        index = server.talent_index(self.user_id)
        self.assertGreaterEqual(index["count"], 3)
        for entry in index["talents"]:
            self.assertIn("slug", entry)
            self.assertIn("description", entry)
            self.assertNotIn("body", entry)

    # ---- Layer 2: full book reads ---------------------------------------
    def test_read_talent_returns_full_body(self):
        book = server.talent_book(self.user_id, "web-game-designer")
        self.assertEqual(book["slug"], "web-game-designer")
        self.assertIn("requestAnimationFrame", book["body"])

    def test_unknown_and_invalid_slugs_are_rejected(self):
        with self.assertRaises(server.TalentError):
            server.talent_book(self.user_id, "does-not-exist")
        for bad in ("../escape", "/etc/passwd", "UPPER!", "a", "", "..", "x" * 50):
            with self.assertRaises(server.TalentError, msg=bad):
                server.talent_book(self.user_id, bad)
            with self.assertRaises(server.TalentError, msg=bad):
                server.validate_talent_slug(bad)

    # ---- Per-user isolation ---------------------------------------------
    def test_user_talents_are_isolated_between_accounts(self):
        other = server.create_user(
            "otheruser", "Other User", "other@example.com", "correct horse battery",
        )
        server.save_talent(self.user_id, "custom-notes", "My Notes", "A private playbook", "General", "# Playbook\n1. Do the thing.")
        mine = {book["slug"] for book in server.list_talents(self.user_id)}
        theirs = {book["slug"] for book in server.list_talents(other["id"])}
        self.assertIn("custom-notes", mine)
        self.assertNotIn("custom-notes", theirs)
        with self.assertRaises(server.TalentError):
            server.talent_book(other["id"], "custom-notes")

    def test_save_talent_round_trips_frontmatter(self):
        book = server.save_talent(
            self.user_id, "recipe-test", "Recipe Tester", "Cook things well", "Everyday",
            "# Playbook\n1. Taste as you go.",
        )
        self.assertEqual(book["slug"], "recipe-test")
        self.assertEqual(book["origin"], "user")
        self.assertEqual(book["costAl"], 0)
        self.assertIn("Taste as you go", book["body"])
        path = server.user_talent_dir(self.user_id) / "recipe-test" / "SKILL.md"
        self.assertTrue(path.is_file())
        self.assertIn("slug: recipe-test", path.read_text(encoding="utf-8"))

    def test_save_talent_rejects_bad_input(self):
        with self.assertRaises(server.TalentError):
            server.save_talent(self.user_id, "../evil", "X", "Y", "Z", "body")
        with self.assertRaises(server.TalentError):
            server.save_talent(self.user_id, "empty-body", "X", "Y", "Z", "   ")
        with self.assertRaises(server.TalentError):
            server.save_talent(self.user_id, "too-long", "X", "Y", "Z", "x" * 30000)

    # ---- aStore purchase flow -------------------------------------------
    def _set_balance(self, amount):
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_profiles SET acash_balance = ? WHERE user_id = ?",
                    (amount, self.user_id),
                )
        finally:
            conn.close()

    def _delete_owned(self, slug):
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "DELETE FROM user_talents WHERE user_id = ? AND slug = ?",
                    (self.user_id, slug),
                )
        finally:
            conn.close()

    def _seed_paid_user_book(self):
        """Registers a paid custom talent book (user origin, 5 AL) that is
        visible in the catalog but NOT yet owned — the 'for sale' state."""
        server.save_talent(
            self.user_id, "paid-test-book", "Paid Test Book", "A paid book.",
            "Testing", "# Playbook\n1. Pay up.",
        )
        path = server.user_talent_dir(self.user_id) / "paid-test-book" / "SKILL.md"
        path.write_text(
            path.read_text(encoding="utf-8").replace("cost_al: 0", "cost_al: 5"),
            encoding="utf-8",
        )
        self._delete_owned("paid-test-book")

    def test_paid_talent_purchase_debits_balance_once(self):
        self._seed_paid_user_book()
        self._set_balance(10)
        result = server.unlock_talent(self.user_id, "paid-test-book")
        self.assertTrue(result["ok"])
        self.assertFalse(result["alreadyUnlocked"])
        self.assertEqual(result["balance"], 5)
        # Second purchase is a no-op and never double-charges.
        again = server.unlock_talent(self.user_id, "paid-test-book")
        self.assertTrue(again["alreadyUnlocked"])
        self.assertEqual(again["balance"], 5)
        slugs = {row["slug"] for row in server.list_user_talent_rows(self.user_id)}
        self.assertEqual(slugs, {"paid-test-book"})
        book = server.talent_book(self.user_id, "paid-test-book")
        self.assertEqual(book["origin"], "user")

    def test_paid_talent_purchase_requires_funds(self):
        self._seed_paid_user_book()
        self._set_balance(2)
        with self.assertRaises(server.TalentError):
            server.unlock_talent(self.user_id, "paid-test-book")
        self.assertEqual(server.list_user_talent_rows(self.user_id), [])
        self.assertEqual(server._profile_acash(self.user_id), 2)

    def test_free_builtin_learn_is_recorded_and_paced(self):
        result = server.unlock_talent(self.user_id, "web-game-designer")
        self.assertTrue(result["ok"])
        self.assertFalse(result["alreadyUnlocked"])
        rows = server.list_user_talent_rows(self.user_id)
        self.assertEqual([row["slug"] for row in rows], ["web-game-designer"])
        self.assertEqual(result["cooldownRemainingSec"], server.TALENT_LEARN_COOLDOWN_SEC)
        # Re-learning the same book is a no-op and never hits the cooldown.
        again = server.unlock_talent(self.user_id, "web-game-designer")
        self.assertTrue(again["alreadyUnlocked"])
        self.assertEqual(again["cooldownRemainingSec"], 0)

    def test_learn_cooldown_blocks_a_second_talent_for_twenty_minutes(self):
        server.unlock_talent(self.user_id, "web-game-designer")
        self.assertGreater(server.talent_learn_cooldown_remaining(self.user_id), 0)
        with self.assertRaises(server.TalentError) as ctx:
            server.unlock_talent(self.user_id, "public-speaking")
        self.assertIn("cooldown", str(ctx.exception).lower())
        self.assertEqual(
            {row["slug"] for row in server.list_user_talent_rows(self.user_id)},
            {"web-game-designer"},
        )
        # After the cooldown window, the next learn is allowed.
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE user_talents SET unlocked_at = ? WHERE user_id = ?",
                    ("2020-01-01T00:00:00.000Z", self.user_id),
                )
        finally:
            conn.close()
        self.assertEqual(server.talent_learn_cooldown_remaining(self.user_id), 0)
        result = server.unlock_talent(self.user_id, "public-speaking")
        self.assertTrue(result["ok"])
        self.assertFalse(result["alreadyUnlocked"])
        self.assertEqual(result["cooldownRemainingSec"], server.TALENT_LEARN_COOLDOWN_SEC)

    def test_uninstall_removes_user_book_but_not_builtins(self):
        self._seed_paid_user_book()
        self._set_balance(10)
        server.unlock_talent(self.user_id, "paid-test-book")
        server.uninstall_talent(self.user_id, "paid-test-book")
        self.assertEqual(server.list_user_talent_rows(self.user_id), [])
        with self.assertRaises(server.TalentError):
            server.talent_book(self.user_id, "paid-test-book")
        with self.assertRaises(server.TalentError):
            server.uninstall_talent(self.user_id, "web-game-designer")

    # ---- Zero state ------------------------------------------------------
    def test_reset_returns_to_default_starter_set(self):
        self._seed_paid_user_book()
        self._set_balance(10)
        server.unlock_talent(self.user_id, "paid-test-book")
        server.save_talent(self.user_id, "custom-two", "Custom Two", "More", "General", "# Playbook\n1. Two.")
        self.assertEqual(len(server.list_user_talent_rows(self.user_id)), 2)

        server.reset_user_talents(self.user_id)

        self.assertEqual(server.list_user_talent_rows(self.user_id), [])
        self.assertFalse((server.user_talent_dir(self.user_id)).exists())
        slugs = {book["slug"] for book in server.list_talents(self.user_id)}
        self.assertIn("web-game-designer", slugs)
        self.assertNotIn("paid-test-book", slugs)
        self.assertNotIn("custom-two", slugs)

    def test_account_reset_clears_talents(self):
        self._seed_paid_user_book()
        self._set_balance(10)
        server.unlock_talent(self.user_id, "paid-test-book")
        server.save_talent(self.user_id, "custom-two", "Custom Two", "More", "General", "# Playbook\n1. Two.")
        server.reset_user_account(self.user_id)
        self.assertEqual(server.list_user_talent_rows(self.user_id), [])
        slugs = {book["slug"] for book in server.list_talents(self.user_id)}
        self.assertIn("web-game-designer", slugs)
        self.assertNotIn("paid-test-book", slugs)
        self.assertNotIn("custom-two", slugs)


if __name__ == "__main__":
    unittest.main()
