"""Wallet ledger tests: schema, zero state, conversions, hooks, and routes.

Run: python3 tests/test_wallet.py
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
import abay_service
import server
import wallet_service


class WalletTestCase(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server._login_attempts.clear()
        server.init_db()
        abay_service.configure(server.DATA)
        wallet_service.configure(server.DATA)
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
        self.user_id = payload["user"]["id"]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.DATA = self.original_data
        server._login_attempts.clear()
        self.temp.cleanup()

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        merged = {"content-type": "application/json"} if data else {}
        merged.update(headers or {})
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=merged)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_schema_has_required_columns(self):
        conn = server._auth_connection()
        try:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(wallet_transactions)")}
        finally:
            conn.close()
        self.assertTrue({
            "id", "user_id", "account_type", "direction", "amount", "balance_after",
            "category", "title", "subtitle", "reference_id", "created_at",
        }.issubset(columns))

    def test_zero_state_has_no_balances_or_entries(self):
        status, payload, _ = self.request("/api/wallet/summary")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["accounts"]["acash"]["balance"], 0)
        self.assertEqual(payload["accounts"]["tokens"]["balance"], 0)
        self.assertEqual(payload["totals"]["transactions"], 0)
        status, listing, _ = self.request("/api/wallet/transactions")
        self.assertEqual(status, 200, listing)
        self.assertEqual(listing["transactions"], [])

    def test_deposit_convert_and_topup_keep_both_accounts_in_sync(self):
        status, deposit, _ = self.request("/api/wallet/deposit", "POST", {"amount": 10.5})
        self.assertEqual(status, 200, deposit)
        self.assertEqual(deposit["balances"]["acash"], 10.5)
        self.assertEqual(deposit["transaction"]["category"], "deposit")

        status, conversion, _ = self.request("/api/wallet/convert", "POST", {"amount": 2.25})
        self.assertEqual(status, 200, conversion)
        self.assertEqual(conversion["balances"]["acash"], 8.25)
        self.assertEqual(conversion["tokens"], 58500)
        self.assertEqual(conversion["balances"]["tokens"], 58500)
        self.assertEqual(conversion["debit"]["category"], "token_conversion")
        self.assertEqual(conversion["credit"]["category"], "token_conversion")

        status, topup, _ = self.request("/api/wallet/topup", "POST", {"amount": 1000, "unit": "tokens"})
        self.assertEqual(status, 200, topup)
        self.assertEqual(topup["tokens"], 1000)
        # The stored allowance is AL-denominated at millli-AL precision, so a
        # 1,000-token grant lands on the nearest 26-token step.
        self.assertEqual(topup["balances"]["tokens"], 59488)

        status, transactions, _ = self.request("/api/wallet/transactions?account=tokens")
        self.assertEqual(status, 200, transactions)
        self.assertEqual(transactions["count"], 2)
        status, income, _ = self.request("/api/wallet/transactions?direction=income")
        self.assertEqual(status, 200, income)
        self.assertEqual(income["count"], 3)
        status, filtered, _ = self.request("/api/wallet/transactions?category=token_conversion")
        self.assertEqual(status, 200, filtered)
        self.assertEqual(filtered["count"], 2)

    def test_conversion_refuses_more_than_available(self):
        status, payload, _ = self.request("/api/wallet/convert", "POST", {"amount": 5})
        self.assertEqual(status, 400, payload)
        summary = wallet_service.summary(self.user_id)
        self.assertEqual(summary["accounts"]["acash"]["balance"], 0)

    def test_abay_delivery_credits_acash_and_writes_a_sale(self):
        listing = abay_service.create_listing(self.user_id, {
            "title": "Geom Gradient Pack", "category": "art_wallpapers",
            "priceAl": 25.5, "quantity": 2, "deliveryType": "manual",
        })
        self.assertTrue(listing["ok"])
        simulated = abay_service.simulate_buyer(self.user_id, force=True)
        self.assertEqual(simulated["order"]["status"], "awaiting_delivery")
        delivered = abay_service.deliver_order(
            self.user_id, simulated["order"]["id"], "Here is the pack.",
        )
        self.assertEqual(delivered["creditedAl"], 25.5)
        self.assertEqual(server.get_profile(self.user_id)["acash_balance"], 25.5)
        status, transactions, _ = self.request("/api/wallet/transactions?category=abay")
        self.assertEqual(status, 200, transactions)
        self.assertEqual(transactions["count"], 1)
        entry = transactions["transactions"][0]
        self.assertEqual(entry["accountType"], "acash")
        self.assertEqual(entry["direction"], "credit")
        self.assertEqual(entry["amount"], 25.5)
        self.assertIn("Geom Gradient Pack", entry["title"])
        self.assertEqual(entry["referenceId"], simulated["order"]["id"])

    def test_llm_usage_record_and_usage_breakdown(self):
        self.request("/api/wallet/deposit", "POST", {"amount": 1})
        status, payload, _ = self.request("/api/wallet/transactions", "POST", {
            "accountType": "tokens", "direction": "debit", "amount": 26000,
            "balanceAfter": 0, "category": "llm_usage", "title": "Heartbeat compute",
            "subtitle": "MiniMax-M2.7 · Heartbeat", "referenceId": "heartbeat",
            "adjust": True,
        })
        self.assertEqual(status, 200, payload)
        status, summary, _ = self.request("/api/wallet/summary?account=tokens")
        self.assertEqual(status, 200, summary)
        self.assertEqual(summary["heartbeatBurn"], 26000)
        self.assertEqual(summary["activeBurn"], 0)
        self.assertEqual(summary["usageByModel"]["MiniMax-M2.7"], 26000)
        self.assertEqual(summary["usageByEvent"]["Heartbeat"], 26000)
        self.assertEqual(summary["balance"], 0)

    def test_reset_returns_wallet_to_strict_zero(self):
        self.request("/api/wallet/deposit", "POST", {"amount": 12})
        self.assertEqual(wallet_service.summary(self.user_id)["totals"]["transactions"], 1)
        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        summary = wallet_service.summary(self.user_id)
        self.assertEqual(summary["accounts"]["acash"]["balance"], 0)
        self.assertEqual(summary["accounts"]["tokens"]["balance"], 0)
        self.assertEqual(summary["totals"]["transactions"], 0)
        self.assertEqual(wallet_service.transactions(self.user_id)["count"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)

