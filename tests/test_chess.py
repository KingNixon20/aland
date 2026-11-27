"""aChess engine, persistence, install lifecycle, and HTTP route tests.

Run: python3 tests/test_chess.py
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
import chess_service
import server


class ChessEngineTests(unittest.TestCase):
    def test_initial_position_has_twenty_legal_moves(self):
        game = chess_service.ChessGame.standard()
        moves = game.legal_moves()
        self.assertEqual(len(moves), 20)
        self.assertIn("e2e4", {move["uci"] for move in moves})
        self.assertIn("Nf3", {move["san"] for move in moves})

    def test_illegal_move_is_rejected_with_legal_options(self):
        game = chess_service.ChessGame.standard()
        with self.assertRaises(chess_service.ChessError) as raised:
            game.push("e2e5")
        self.assertIn("illegal move", str(raised.exception))

    def test_fools_mate_is_checkmate_for_black(self):
        game = chess_service.ChessGame.standard()
        for move in ("f2f3", "e7e5", "g2g4", "d8h4"):
            game.push(move)
        self.assertEqual(game.result(), ("CHECKMATE", "b"))
        self.assertEqual(game.history[-1]["san"], "Qh4#")

    def test_castling_en_passant_and_promotion(self):
        castle = chess_service.ChessGame.from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1")
        self.assertEqual({move["san"] for move in castle.legal_moves() if move["san"].startswith("O")}, {"O-O", "O-O-O"})
        castle.push("e1g1")
        self.assertIn("R4RK1", castle.to_fen())

        ep = chess_service.ChessGame.from_fen("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3")
        self.assertIn("e5f6", {move["uci"] for move in ep.legal_moves()})
        ep.push("e5f6")
        self.assertIn("5P2", ep.to_fen())
        self.assertEqual(ep.captured_pieces()["BLACK"], ["p"])

        promotion = chess_service.ChessGame.from_fen("8/P7/8/8/8/8/7k/4K3 w - - 0 1")
        promotions = [move["uci"] for move in promotion.legal_moves() if move["from"] == "a7"]
        self.assertEqual(set(promotions), {"a7a8q", "a7a8r", "a7a8b", "a7a8n"})
        promotion.push("a7a8q")
        self.assertEqual(promotion.piece_at("a8"), "Q")

    def test_stalemate_is_a_draw(self):
        game = chess_service.ChessGame.from_fen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")
        self.assertEqual(game.result(), ("STALEMATE", None))

    def test_view_maps_turn_and_winner_to_user(self):
        game = chess_service.ChessGame.standard()
        for move in ("f2f3", "e7e5", "g2g4", "d8h4"):
            game.push(move)
        view = chess_service.game_view(game, "g1", "WHITE")
        self.assertEqual(view["status"], "CHECKMATE")
        self.assertEqual(view["winner"], "AGENT")
        self.assertTrue(view["check"])
        self.assertEqual(view["checkSquare"], "e1")
        self.assertEqual(len(view["visual"]), 9)

        black_view = chess_service.game_view(game, "g2", "BLACK")
        self.assertEqual(black_view["winner"], "USER")


class ChessPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_new_account_starts_with_no_installed_apps_and_no_chess_stats(self):
        self.assertEqual(server.list_installed_apps(self.user["id"]), [])
        self.assertEqual(server.chess_stats(self.user["id"]), {"wins": 0, "losses": 0, "draws": 0, "total": 0})

    def test_install_agent_chess_and_reset_returns_to_zero(self):
        installed = server.install_phone_app(self.user["id"], "achess")
        self.assertEqual([entry["app_id"] for entry in installed["installed"]], ["achess"])
        created = server.create_chess_game(self.user["id"], "BLACK")
        game = created["game"]
        self.assertEqual(game["userColor"], "BLACK")
        self.assertEqual(game["turn"], "AGENT")

        played = server.auto_chess_move(self.user["id"], game["id"])
        self.assertEqual(played["game"]["turn"], "USER")
        user_move = played["game"]["legalMoves"][0]["uci"]
        moved = server.apply_chess_move(self.user["id"], game["id"], user_move, "USER")
        self.assertEqual(moved["game"]["turn"], "AGENT")
        with self.assertRaises(ValueError):
            server.apply_chess_move(self.user["id"], game["id"], "e7e5", "USER")

        resigned = server.resign_chess_game(self.user["id"], game["id"], "USER")
        self.assertEqual(resigned["game"]["status"], "RESIGNED")
        self.assertEqual(resigned["stats"]["losses"], 1)

        server.reset_user_account(self.user["id"])
        self.assertEqual(server.list_installed_apps(self.user["id"]), [])
        self.assertEqual(server.chess_stats(self.user["id"])["total"], 0)
        self.assertEqual(server.get_chess_game(self.user["id"], game["id"]), None)

    def test_games_are_isolated_per_user(self):
        bob = server.create_user("bob", "Bob", "bob@example.com", "correct horse battery")
        game = server.create_chess_game(self.user["id"], "WHITE")["game"]
        self.assertIsNone(server.get_chess_game(bob["id"], game["id"]))
        with self.assertRaises(ValueError):
            server.apply_chess_move(bob["id"], game["id"], "e2e4", "USER")



class ChessEndpointTests(unittest.TestCase):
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

    def test_zero_state_install_listing_and_home_state(self):
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["installed"], [])
        self.assertTrue(any(app["id"] == "achess" and app["installed"] is False for app in payload["apps"]))

        status, payload, _ = self.request("/api/apps/install", "POST", {"appId": "achess"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["installed"], ["achess"])
        self.assertEqual(payload["app"]["name"], "aChess")

        status, payload, _ = self.request("/api/apps")
        self.assertEqual(payload["installed"], ["achess"])

        status, payload, _ = self.request("/api/apps/uninstall", "POST", {"appId": "achess"})
        self.assertEqual(payload["installed"], [])

    def test_chess_http_flow_move_agent_move_and_stats(self):
        status, payload, _ = self.request("/api/games/chess", "POST", {"color": "WHITE"})
        self.assertEqual(status, 200, payload)
        game = payload["game"]
        self.assertEqual(game["status"], "ACTIVE")
        self.assertEqual(game["turn"], "USER")
        self.assertEqual(len(game["legalMoves"]), 20)

        status, payload, _ = self.request(f"/api/games/chess/{game['id']}/move", "POST", {
            "from": "e2", "to": "e4", "promotion": "",
        })
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["game"]["turn"], "AGENT")
        self.assertEqual(payload["move"]["san"], "e4")

        status, payload, _ = self.request(f"/api/games/chess/{game['id']}/agent-move", "POST", {"move": "e7e5"})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["game"]["turn"], "USER")

        status, payload, _ = self.request(f"/api/games/chess/{game['id']}/agent-move", "POST", {"move": "e7e5"})
        self.assertEqual(status, 400, payload)
        self.assertIn("turn", payload["error"])

        status, payload, _ = self.request(f"/api/games/chess/{game['id']}/resign", "POST", {})
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["game"]["status"], "RESIGNED")
        self.assertEqual(payload["stats"]["losses"], 1)

    def test_reset_clears_apps_games_and_stats(self):
        self.request("/api/apps/install", "POST", {"appId": "achess"})
        game = self.request("/api/games/chess", "POST", {"color": "WHITE"})[1]["game"]
        self.request(f"/api/games/chess/{game['id']}/resign", "POST", {})
        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/apps")
        self.assertEqual(payload["installed"], [])
        status, payload, _ = self.request("/api/games/chess/current")
        self.assertIsNone(payload["game"])
        self.assertEqual(payload["stats"]["total"], 0)


if __name__ == "__main__":
    unittest.main()

