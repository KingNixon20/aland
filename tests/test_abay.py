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
from unittest import mock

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
        self.assertEqual(store["feedback"]["count"], 0)
        self.assertEqual(store["feedback"]["score"], 0)
        self.assertEqual(store["feedback"]["reviews"], 0)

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

    def test_delivered_payload_is_exposed_to_buyer_and_seller(self):
        listing = self.create(delivery_type="auto", deliverable_content="download me", quantity=2)
        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 10)
        result = abay_service.buy_listing(bob_id, listing["id"])
        order = result["order"]
        self.assertEqual(order["status"], "delivered")
        payload = order["payload"]
        self.assertEqual(payload["name"], "deliverable.txt")
        self.assertEqual(payload["mime"], "text/plain")
        self.assertEqual(payload["text"], "download me")
        self.assertEqual(payload["url"], "/api/abay/orders/%s/payload" % order["id"])

        buyer_payload = abay_service.order_payload(bob_id, order["id"])
        self.assertEqual(buyer_payload["path"].read_text(encoding="utf-8"), "download me")
        self.assertEqual(buyer_payload["name"], "deliverable.txt")
        seller_payload = abay_service.order_payload(self.user_id, order["id"])
        self.assertEqual(seller_payload["path"], buyer_payload["path"])

        stranger = server.create_user("charlie", "Charlie", "c@example.com", "correct horse battery")
        with self.assertRaises(abay_service.AbayError):
            abay_service.order_payload(stranger["id"], order["id"])

        purchases = abay_service.list_orders(bob_id, "purchases")["purchases"]
        self.assertEqual(purchases[0]["payload"]["text"], "download me")

    def test_delivered_webapp_zip_opens_the_hosted_url(self):
        workspace = server.DATA / "users" / self.user_id / "workspace"
        workspace.mkdir(parents=True, exist_ok=True)
        (workspace / "my-app.zip").write_bytes(b"PK\x03\x04test")
        listing = self.create(
            title="My App", delivery_type="auto", quantity=1,
            deliverable_path="workspace/my-app.zip",
        )
        now = "2026-11-29T00:00:00.000Z"
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            with conn:
                conn.execute(
                    "INSERT INTO agent_webapps (id, user_id, slug, title, description, status, "
                    "public_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    ("webapp-my-app", self.user_id, "my-app", "My App", "", "published",
                     "/apps/%s/my-app/" % self.user_id, now, now),
                )
        finally:
            conn.close()

        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 10)
        order = abay_service.buy_listing(bob_id, listing["id"])["order"]
        payload = order["payload"]
        self.assertEqual(payload["name"], "my-app.zip")
        self.assertEqual(payload["webappSlug"], "my-app")
        self.assertEqual(payload["webappUrl"], "/apps/%s/my-app/" % self.user_id)
        self.assertEqual(payload["url"], "/api/abay/orders/%s/payload" % order["id"])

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

    def test_simulated_delivery_leaves_a_fake_buyer_review(self):
        listing = self.create(quantity=2)
        order = abay_service.simulate_buyer(self.user_id)["order"]
        self.assertIsNone(order.get("review"))
        delivered = abay_service.deliver_order(self.user_id, order["id"], "Sent the pack.")
        review = delivered["order"]["review"]
        self.assertIsNotNone(review)
        self.assertIn(review["rating"], (4, 5))
        self.assertTrue(review["comment"])
        persona = next(buyer for buyer in abay_service.FAKE_BUYERS if buyer["name"] == order["buyerName"])
        self.assertIn(review["comment"], persona["reviews"])
        self.assertEqual(review["reviewerName"], order["buyerName"])

        reviews = abay_service.list_reviews(self.user_id, listing["id"])
        self.assertEqual(reviews["count"], 1)
        self.assertEqual(reviews["rating"]["average"], review["rating"])
        overview = abay_service.overview(self.user_id)
        self.assertEqual(overview["rating"]["count"], 1)
        self.assertEqual(overview["reviews"][0]["id"], review["id"])
        self.assertEqual(len(overview["fakeBuyers"]), len(abay_service.FAKE_BUYERS))

    def test_maybe_simulate_buyer_uses_chance_and_stock(self):
        self.assertEqual(abay_service.maybe_simulate_buyer(self.user_id)["skipped"], "no_active_listings")
        listing = self.create(quantity=2)
        with mock.patch.object(abay_service.secrets, "randbelow", return_value=999):
            skipped = abay_service.maybe_simulate_buyer(self.user_id)
        self.assertEqual(skipped["skipped"], "chance")
        with mock.patch.object(abay_service.secrets, "randbelow", return_value=0):
            bought = abay_service.maybe_simulate_buyer(self.user_id)
        self.assertIsNotNone(bought["order"])
        self.assertIn(bought["fakeBuyer"]["name"], abay_service.BUYER_NAMES)
        self.assertEqual(bought["order"]["listingId"], listing["id"])

    def test_buyers_can_leave_one_review_and_rating_updates_the_listing(self):
        listing = self.create(quantity=2)
        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 20)
        bought = abay_service.buy_listing(bob_id, listing["id"], note="Please add the source file.")
        order_id = bought["order"]["id"]
        self.assertEqual(bought["order"]["buyerNote"], "Please add the source file.")
        with self.assertRaises(abay_service.AbayError):
            abay_service.leave_review(bob_id, order_id, 5, "Too early")
        abay_service.deliver_order(self.user_id, order_id, "Attached the source file.")
        result = abay_service.leave_review(bob_id, order_id, 4, "Great pack, clean files.")
        self.assertEqual(result["review"]["rating"], 4)
        self.assertEqual(result["rating"]["count"], 1)
        self.assertEqual(result["rating"]["average"], 4.0)
        self.assertEqual(result["review"]["reviewerName"], "Bob")
        with self.assertRaises(abay_service.AbayError):
            abay_service.leave_review(bob_id, order_id, 5, "Again")
        with self.assertRaises(abay_service.AbayError):
            abay_service.leave_review(self.user_id, order_id, 5, "Seller cannot review")
        with self.assertRaises(abay_service.AbayError):
            abay_service.leave_review(bob_id, order_id, 9, "Bad rating")
        feed = abay_service.feed(self.user_id)["listings"]
        viewed = next(item for item in feed if item["id"] == listing["id"])
        self.assertEqual(viewed["rating"]["count"], 1)
        self.assertEqual(viewed["reviews"][0]["comment"], "Great pack, clean files.")

    def test_buyer_cannot_purchase_the_same_listing_twice(self):
        listing = self.create(quantity=5)
        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 30)
        first = abay_service.buy_listing(bob_id, listing["id"])
        self.assertEqual(first["order"]["buyerName"], "Bob")
        with self.assertRaises(abay_service.AbayError) as ctx:
            abay_service.buy_listing(bob_id, listing["id"])
        self.assertIn("already bought", str(ctx.exception))
        # Balance was debited only once.
        self.assertEqual(self.balance(bob_id), 30 - 6.5)
        # A different buyer can still purchase it.
        carol = server.create_user("carol", "Carol", "carol@example.com", "correct horse battery")
        carol_id = carol["id"]
        self.add_balance(carol_id, 10)
        carol_order = abay_service.buy_listing(carol_id, listing["id"])
        self.assertEqual(carol_order["order"]["buyerName"], "Carol")

    def test_reviewer_cannot_review_the_same_product_twice_across_orders(self):
        # Two separate orders for the same listing (e.g. bought before the
        # one-purchase rule existed, or via demo/simulated paths). The
        # per-order guard passes but the per-listing guard must block.
        listing = self.create(quantity=5)
        bob = server.create_user("bobby", "Bob", "bob@example.com", "correct horse battery")
        bob_id = bob["id"]
        self.add_balance(bob_id, 30)
        # Simulate two existing orders directly to bypass the buy guard.
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            with conn:
                for i in range(2):
                    conn.execute(
                        "INSERT INTO abay_orders (id, user_id, seller_user_id, buyer_user_id, "
                        "buyer_name, buyer_origin, listing_id, listing_title, amount_al, quantity, "
                        "status, delivery_type, buyer_note, delivery_note, attachment_path, "
                        "attachment_name, created_at, delivered_at) "
                        "VALUES (?, ?, ?, ?, 'Bob', 'account', ?, ?, 6.5, 1, 'delivered', "
                        "'manual', '', '', '', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                        (f"order-dup-{i}", self.user_id, self.user_id, bob_id,
                         listing["id"], listing["title"]),
                    )
        finally:
            conn.close()
        # Review the first order — allowed.
        result = abay_service.leave_review(bob_id, "order-dup-0", 4, "Solid work.")
        self.assertEqual(result["review"]["rating"], 4)
        # Review the second order for the same listing — blocked.
        with self.assertRaises(abay_service.AbayError) as ctx:
            abay_service.leave_review(bob_id, "order-dup-1", 5, "Trying again.")
        self.assertIn("already reviewed", str(ctx.exception))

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

    def test_http_buy_note_and_agent_review_flow(self):
        status, payload, _ = self.request("/api/abay/listings", "POST", {
            "title": "Agent Toolkit", "category": "code_tools", "description": "Helpers for agents.",
            "price_al": 3, "quantity": 2, "delivery_type": "manual",
        })
        self.assertEqual(status, 201, payload)
        listing = payload["listing"]

        bob_jar = CookieJar()
        bob = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(bob_jar))
        status, payload, _ = self._request_with(bob, "/api/auth/signup", "POST", {
            "displayName": "Bob", "username": "bobby", "email": "bob@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        bob_id = payload["user"]["id"]
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_profiles SET acash_balance = 10 WHERE user_id = ?", (bob_id,)
                )
        finally:
            conn.close()

        status, payload, _ = self._request_with(
            bob, "/api/abay/listings/%s/buy" % listing["id"], "POST",
            {"buyer_note": "Please include a README."},
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["order"]["buyerNote"], "Please include a README.")
        order = payload["order"]

        status, payload, _ = self.request(
            "/api/abay/orders/%s/deliver" % order["id"], "POST",
            {"deliveryNote": "README included."},
        )
        self.assertEqual(status, 200, payload)

        status, payload, _ = self._request_with(
            bob, "/api/abay/orders/%s/review" % order["id"], "POST",
            {"rating": 5, "comment": "Exactly what I needed."},
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["review"]["rating"], 5)
        self.assertEqual(payload["rating"]["average"], 5.0)

        status, payload, _ = self.request("/api/abay/reviews?listingId=%s" % listing["id"])
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["reviews"][0]["reviewerName"], "Bob")
        self.assertEqual(payload["reviews"][0]["comment"], "Exactly what I needed.")

        status, payload, _ = self._request_with(
            bob, "/api/abay/orders/%s/review" % order["id"], "POST",
            {"rating": 4, "comment": "Again"},
        )
        self.assertEqual(status, 400, payload)

    def test_http_delivered_payload_download_is_owner_only(self):
        status, payload, _ = self.request("/api/abay/listings", "POST", {
            "title": "Payload Pack", "category": "code_tools", "description": "A delivered file.",
            "price_al": 2, "quantity": 1, "delivery_type": "auto",
            "deliverable_content": "the actual payload",
        })
        self.assertEqual(status, 201, payload)
        listing = payload["listing"]

        bob = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        status, payload, _ = self._request_with(bob, "/api/auth/signup", "POST", {
            "displayName": "Bob", "username": "bobby", "email": "bob@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        bob_id = payload["user"]["id"]
        conn = sqlite3.connect(str(server.DATA / "aland.db"))
        try:
            with conn:
                conn.execute("UPDATE agent_profiles SET acash_balance = 5 WHERE user_id = ?", (bob_id,))
        finally:
            conn.close()
        status, payload, _ = self._request_with(
            bob, "/api/abay/listings/%s/buy" % listing["id"], "POST", {},
        )
        self.assertEqual(status, 200, payload)
        order = payload["order"]
        self.assertEqual(order["payload"]["text"], "the actual payload")

        status, body, headers = self._request_raw(
            bob, "/api/abay/orders/%s/payload" % order["id"]
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, b"the actual payload")
        self.assertIn("text/plain", headers.get("Content-Type", ""))
        self.assertIn("inline", headers.get("Content-Disposition", ""))

        status, body, headers = self._request_raw(
            bob, "/api/abay/orders/%s/payload?download=1" % order["id"]
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, b"the actual payload")
        self.assertIn("attachment", headers.get("Content-Disposition", ""))

        status, body, _headers = self._request_raw(
            self.opener, "/api/abay/orders/%s/payload" % order["id"]
        )
        self.assertEqual(status, 200)
        self.assertEqual(body, b"the actual payload")

        stranger = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        status, payload, _ = self._request_with(stranger, "/api/auth/signup", "POST", {
            "displayName": "Eve", "username": "eve", "email": "eve@example.com",
            "password": "correct horse battery",
        })
        self.assertEqual(status, 201, payload)
        status, _body, _headers = self._request_raw(
            stranger, "/api/abay/orders/%s/payload" % order["id"]
        )
        self.assertEqual(status, 404)

    def _request_with(self, opener, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"content-type": "application/json"} if data else {}
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with opener.open(request, timeout=10) as response:
                return response.status, json.loads(response.read() or b"{}"), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}"), dict(error.headers)

    def _request_raw(self, opener, path, method="GET"):
        request = urllib.request.Request(self.base + path, method=method)
        try:
            with opener.open(request, timeout=10) as response:
                return response.status, response.read(), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, error.read(), dict(error.headers)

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

