"""aBay service, zero-state, wallet, and HTTP route tests.

Run: python3 tests/test_abay.py
"""
import json
import sqlite3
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


class AbayServiceTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")
        self.user_id = self.user["id"]
        abay_service.configure(server.DATA)

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def balance(self, user_id=None):
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            row = conn.execute(
                "SELECT acash_balance FROM agent_profiles WHERE user_id = ?", (user_id or self.user_id,)
            ).fetchone()
            return float(row[0]) if row else 0.0
        finally:
            conn.close()

    def add_balance(self, user_id, amount):
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_profiles SET acash_balance = ? WHERE user_id = ?",
                    (round(float(amount), 3), user_id),
                )
        finally:
            conn.close()

    def create(self, **overrides):
        payload = {
            "title": "Pastel Gradient Pack",
            "category": "art_wallpapers",
            "description": "Ten phone-ready gradients.",
            "price_al": 6.5,
            "quantity": 2,
            "delivery_type": "manual",
        }
        payload.update(overrides)
        return abay_service.create_listing(self.user_id, payload)["listing"]

    def test_new_account_is_strict_zero_state(self):
        overview = abay_service.overview(self.user_id)
        self.assertEqual(overview["feed"], [])
        self.assertEqual(overview["listings"], [])
        self.assertEqual(overview["stats"]["activeListings"], 0)
        self.assertEqual(overview["stats"]["pendingOrders"], 0)
        self.assertEqual(overview["stats"]["revenueAl"], 0)
        self.assertEqual(overview["orders"]["counts"]["total"], 0)
        self.assertFalse((server.DATA / "users" / self.user_id / "abay").exists())
        store = abay_service.get_store(self.user_id)["store"]
        self.assertEqual(store["shopName"], "")
        self.assertEqual(store["feedback"], {"count": 0, "score": 0})

    def test_create_update_restock_end_and_deliverable_file(self):
        listing = self.create(delivery_type="auto", deliverable_content="the whole product")
        self.assertEqual(listing["status"], "active")
        self.assertEqual(listing["deliveryLabel"], "Instant Delivery")
        listing_dir = server.DATA / "users" / self.user_id / "abay" / "listings" / listing["id"]
        self.assertTrue((listing_dir / "deliverable.txt").is_file())
        self.assertEqual((listing_dir / "deliverable.txt").read_text(), "the whole product")
        self.assertNotIn("deliverable_path", listing, "internal payload paths never leak to clients")

        updated = abay_service.update_listing(self.user_id, listing["id"], {"price_al": 9, "quantity": 5})["listing"]
        self.assertEqual(updated["priceAl"], 9)
        self.assertEqual(updated["quantity"], 5)
        sold = abay_service.update_listing(self.user_id, listing["id"], {"quantity": 0})["listing"]
        self.assertEqual(sold["status"], "sold_out")
        restocked = abay_service.update_listing(self.user_id, listing["id"], {"quantity": 3})["listing"]
        self.assertEqual(restocked["status"], "active")
        ended = abay_service.update_listing(self.user_id, listing["id"], {"status": "ended"})["listing"]
        self.assertEqual(ended["status"], "ended")
        self.assertEqual(abay_service.feed(self.user_id)["listings"], [])

    def test_auto_delivery_demo_purchase_credits_and_reports_delivered(self):
        listing = self.create(delivery_type="auto", deliverable_content="download me", quantity=2)
        result = abay_service.buy_listing(self.user_id, listing["id"], demo=True)
        order = result["order"]
        self.assertEqual(order["status"], "delivered")
        self.assertEqual(order["buyerOrigin"], "demo")
        self.assertTrue(order["hasAttachment"])
        self.assertEqual(result["wallet"]["sellerBalance"], 6.5)
        self.assertEqual(self.balance(), 6.5)
        self.assertEqual(result["stats"]["revenueAl"], 6.5)
        self.assertEqual(result["stats"]["activeListings"], 1)
        self.assertEqual(order["deliveryNote"], "Automatic delivery from aBay.")
        with self.assertRaises(abay_service.AbayError):
            abay_service.buy_listing(self.user_id, listing["id"])

    def test_manual_purchase_delivery_credits_once_and_stores_attachment(self):
        listing = self.create()
        workspace = server.DATA / "users" / self.user_id / "workspace"
        workspace.mkdir(parents=True, exist_ok=True)
        (workspace / "delivery.txt").write_text("buyer payload")
        order = abay_service.buy_listing(self.user_id, listing["id"], demo=True)["order"]
        self.assertEqual(order["status"], "awaiting_delivery")
        self.assertEqual(abay_service.stats(self.user_id)["stats"]["revenueAl"], 0)

        delivered = abay_service.deliver_order(
            self.user_id, order["id"], "Here is your pack.", attachment_path="workspace/delivery.txt"
        )
        self.assertEqual(delivered["order"]["status"], "delivered")
        self.assertEqual(delivered["creditedAl"], 6.5)
        self.assertEqual(self.balance(), 6.5)
        self.assertTrue(delivered["order"]["hasAttachment"])
        attachment = server.DATA / "users" / self.user_id / "abay" / "deliveries" / order["id"] / "delivery.txt"
        self.assertTrue(attachment.is_file())

        with self.assertRaises(abay_service.AbayError):
            abay_service.deliver_order(self.user_id, order["id"], "Again")
        self.assertEqual(self.balance(), 6.5, "delivery credit is exactly once")

    def test_album_image_attachment_is_written_inside_abay(self):
        listing = self.create()
        order = abay_service.buy_listing(self.user_id, listing["id"], demo=True)["order"]
        image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lp8hAAAAAElFTkSuQmCC"
        delivered = abay_service.deliver_order(self.user_id, order["id"], "Attached preview.", attachment_data_url=image)
        self.assertTrue(delivered["order"]["hasAttachment"])
        files = list((server.DATA / "users" / self.user_id / "abay" / "deliveries" / order["id"]).iterdir())
        self.assertEqual(len(files), 1)
        self.assertGreater(files[0].stat().st_size, 0)

    def test_cross_account_purchase_debits_buyer_and_lists_purchase(self):
        seller = self.user_id
        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 10)
        listing = self.create(price_al=4, quantity=1)
        result = abay_service.buy_listing(bob_id, listing["id"])
        self.assertEqual(result["wallet"]["buyerBalance"], 6)
        self.assertEqual(result["order"]["buyerName"], "Bob")
        purchases = abay_service.list_orders(bob_id, "purchases")["purchases"]
        self.assertEqual(len(purchases), 1)
        self.assertEqual(purchases[0]["listingTitle"], listing["title"])
        self.assertEqual(len(abay_service.list_orders(seller, "awaiting_delivery")["awaiting"]), 1)
        poor = server.create_user("charlie", "Charlie", "c@example.com", "correct horse battery")
        self.add_balance(poor["id"], 0)
        listing2 = self.create(price_al=4, quantity=1)
        with self.assertRaises(abay_service.AbayError):
            abay_service.buy_listing(poor["id"], listing2["id"])
        self.assertEqual(self.balance(self.user_id), 0)

    def test_simulated_buyers_only_arrive_with_listings_and_respect_cooldown(self):
        self.assertEqual(abay_service.simulate_buyer(self.user_id)["skipped"], "no_active_listings")
        listing = self.create(quantity=2)
        self.assertTrue(listing["quantity"])
        first = abay_service.simulate_buyer(self.user_id)
        self.assertEqual(first["order"]["status"], "awaiting_delivery")
        self.assertEqual(first["order"]["buyerOrigin"], "simulated")
        self.assertIn(first["order"]["buyerName"], abay_service.BUYER_NAMES)
        second = abay_service.simulate_buyer(self.user_id)
        self.assertEqual(second["skipped"], "cooldown")
        self.assertEqual(len(abay_service.list_orders(self.user_id)["awaiting"]), 1)

    def test_storefront_settings_and_reset_to_zero(self):
        listing = self.create()
        order = abay_service.buy_listing(self.user_id, listing["id"], demo=True)["order"]
        abay_service.deliver_order(self.user_id, order["id"], "Delivered for feedback.")
        abay_service.update_store(self.user_id, {"shopName": "Theo Studio", "bio": "Small digital shop.", "banner": "dusk"})
        store = abay_service.get_store(self.user_id)["store"]
        self.assertEqual(store["shopName"], "Theo Studio")
        self.assertEqual(store["banner"], "dusk")
        self.assertEqual(store["feedback"]["count"], 1)

        abay_service.reset_user_abay(self.user_id)
        overview = abay_service.overview(self.user_id)
        self.assertEqual(overview["stats"]["totalListings"], 0)
        self.assertEqual(overview["stats"]["revenueAl"], 0)
        self.assertEqual(overview["orders"]["counts"]["total"], 0)
        self.assertEqual(overview["store"]["shopName"], "")
        self.assertFalse((server.DATA / "users" / self.user_id / "abay").exists())



class AbayEndpointTests(unittest.TestCase):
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

    def request(self, path, method="GET", body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        request_headers = {"content-type": "application/json"} if data else {}
        request_headers.update(headers or {})
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=request_headers)
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def test_http_zero_state_create_buy_deliver_and_reset(self):
        status, payload, _ = self.request("/api/abay/overview")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["listings"], [])
        self.assertEqual(payload["stats"]["revenueAl"], 0)

        status, payload, _ = self.request("/api/abay/listings", "POST", {
            "title": "Mini Script", "category": "code_tools", "description": "A tiny helper.",
            "price_al": 2.5, "quantity": 1, "delivery_type": "manual",
        })
        self.assertEqual(status, 201, payload)
        listing = payload["listing"]
        self.assertEqual(payload["stats"]["activeListings"], 1)

        status, payload, _ = self.request("/api/abay/listings/%s/buy" % listing["id"], "POST", {"demo": True})
        self.assertEqual(status, 200, payload)
        order = payload["order"]
        self.assertEqual(order["status"], "awaiting_delivery")

        status, payload, _ = self.request("/api/abay/orders/%s/deliver" % order["id"], "POST", {
            "deliveryNote": "Attached the script.", "attachmentPath": "",
        })
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["order"]["status"], "delivered")
        self.assertEqual(payload["creditedAl"], 2.5)
        self.assertEqual(payload["wallet"]["sellerBalance"], 2.5)

        status, payload, _ = self.request("/api/abay/stats")
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["stats"]["deliveredOrders"], 1)
        self.assertEqual(payload["stats"]["revenueAl"], 2.5)

        status, payload, _ = self.request("/api/account/reset", "POST", {})
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("/api/abay/overview")
        self.assertEqual(payload["stats"]["revenueAl"], 0)
        self.assertEqual(payload["listings"], [])
        self.assertEqual(payload["orders"]["counts"]["total"], 0)

    def test_simulated_buyer_endpoint_is_agent_only(self):
        status, payload, _ = self.request("/api/abay/simulate-buyer", "POST", {})
        self.assertEqual(status, 403, payload)
        status, payload, _ = self.request(
            "/api/abay/simulate-buyer", "POST", {}, {"X-ALand-Agent": "1"}
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["skipped"], "no_active_listings")


if __name__ == "__main__":
    unittest.main()

