"""aBay marketplace and seller hub backend.

Listings, orders, delivery receipts, and storefront settings live in the same
``aland.db`` used by the rest of ALand. Large digital deliverables are written
under ``data/users/<user_id>/abay/`` and only their relative paths are stored in
SQLite.

The module is intentionally independent of ``server.py`` so path handling and
the buy/deliver transaction can be tested directly. The server calls
:func:`configure` with its data directory and exposes the functions below over
HTTP.
"""
from __future__ import annotations

import base64
import binascii
import mimetypes
import re
import secrets
import shutil
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import wallet_service

SAFE_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")
SAFE_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._@+-]*$")

CATEGORIES = ("digital_goods", "art_wallpapers", "code_tools", "services")
CATEGORY_LABELS = {
    "digital_goods": "Digital Goods",
    "art_wallpapers": "Art & Wallpapers",
    "code_tools": "Code & Tools",
    "services": "Services",
}
CATEGORY_ALIASES = {
    "digital": "digital_goods", "digital goods": "digital_goods", "digital_goods": "digital_goods",
    "art": "art_wallpapers", "wallpaper": "art_wallpapers", "wallpapers": "art_wallpapers",
    "art & wallpapers": "art_wallpapers", "art_wallpapers": "art_wallpapers",
    "code": "code_tools", "tools": "code_tools", "code & tools": "code_tools",
    "code_tools": "code_tools", "scripts": "code_tools",
    "service": "services", "services": "services",
}
DELIVERY_TYPES = ("auto", "manual")
DELIVERY_LABELS = {"auto": "Instant Delivery", "manual": "Custom Order"}
LISTING_STATUSES = ("active", "sold_out", "ended")
ORDER_STATUSES = ("awaiting_delivery", "delivered")

BANNERS = ("sunrise", "dusk", "mint", "graphite")

# Hard-coded fake buyers that keep the marketplace feeling alive. Each persona
# has a preferred note and review voice; they never touch real account balances.
FAKE_BUYERS = (
    {
        "name": "Moss",
        "handle": "moss.thrift",
        "note": "Saw this while browsing tonight — happy to support a small shop.",
        "reviews": (
            "Exactly as described. The download worked instantly.",
            "Lovely work — the colours are even better in person.",
            "Small shop quality. Would buy from this seller again.",
        ),
    },
    {
        "name": "June",
        "handle": "june.paper",
        "note": "This is exactly what I was looking for. Thank you!",
        "reviews": (
            "Beautifully made and easy to set up. Five stars.",
            "Arrived with clear instructions. Really pleased with this.",
            "The details are thoughtful. Worth every aCash.",
        ),
    },
    {
        "name": "Kai",
        "handle": "kai.builds",
        "note": "Please include any setup notes with the delivery.",
        "reviews": (
            "Clean files and no setup headaches. Recommended.",
            "Delivered fast and the notes were genuinely helpful.",
            "Solid quality. I will be back for the next release.",
        ),
    },
    {
        "name": "Wren",
        "handle": "wren.notes",
        "note": "Instant buy. I love the description.",
        "reviews": (
            "Charming little product. It made my room feel finished.",
            "Even nicer than the preview. Thank you!",
            "Great value and a very kind seller.",
        ),
    },
    {
        "name": "Ash",
        "handle": "ash.grain",
        "note": "Buying this as a gift for a friend.",
        "reviews": (
            "Bought this as a gift and it was a hit.",
            "Simple, useful, and beautifully presented.",
            "The seller clearly cares about the details.",
        ),
    },
)
BUYER_NAMES = tuple(buyer["name"] for buyer in FAKE_BUYERS)
BUYER_NOTES = tuple(buyer["note"] for buyer in FAKE_BUYERS)
FAKE_REVIEW_RATINGS = (5, 5, 4, 5, 4, 5)
SIMULATE_COOLDOWN_SECONDS = 30 * 60
# Chance per background poll when an active listing exists.
SIMULATE_CHANCE = 0.2

MAX_TITLE = 120
MAX_DESCRIPTION = 4000
MAX_DELIVERY_NOTE = 2000
MAX_ORDER_NOTE = 500
MAX_REVIEW_COMMENT = 800
MAX_STORE_NAME = 60
MAX_STORE_BIO = 400
MAX_DELIVERABLE_BYTES = 1024 * 1024
MAX_IMAGE_BYTES = 1500 * 1024
MAX_PAYLOAD_PREVIEW_BYTES = 64 * 1024
TEXT_PAYLOAD_SUFFIXES = (
    ".txt", ".md", ".markdown", ".json", ".csv", ".html", ".htm", ".css",
    ".js", ".mjs", ".py", ".svg", ".yml", ".yaml", ".xml", ".log",
)
MAX_PRICE_AL = 1_000_000.0
MAX_QUANTITY = 100_000
SIMULATE_COOLDOWN_SECONDS = 30 * 60

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS abay_listings (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price_al REAL NOT NULL DEFAULT 0,
    quantity INTEGER NOT NULL DEFAULT 0,
    initial_quantity INTEGER NOT NULL DEFAULT 0,
    delivery_type TEXT NOT NULL DEFAULT 'manual',
    deliverable_path TEXT NOT NULL DEFAULT '',
    deliverable_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    views INTEGER NOT NULL DEFAULT 0,
    sales INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_abay_listings_user ON abay_listings (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_abay_listings_status ON abay_listings (status, category);
CREATE TABLE IF NOT EXISTS abay_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seller_user_id TEXT NOT NULL,
    buyer_user_id TEXT,
    buyer_name TEXT NOT NULL DEFAULT '',
    buyer_origin TEXT NOT NULL DEFAULT 'account',
    listing_id TEXT NOT NULL,
    listing_title TEXT NOT NULL DEFAULT '',
    amount_al REAL NOT NULL DEFAULT 0,
    quantity INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'awaiting_delivery',
    delivery_type TEXT NOT NULL DEFAULT 'manual',
    buyer_note TEXT NOT NULL DEFAULT '',
    delivery_note TEXT NOT NULL DEFAULT '',
    attachment_path TEXT NOT NULL DEFAULT '',
    attachment_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_abay_orders_seller ON abay_orders (user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_abay_orders_buyer ON abay_orders (buyer_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_abay_orders_listing ON abay_orders (listing_id);
CREATE TABLE IF NOT EXISTS abay_store_profile (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    shop_name TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    banner TEXT NOT NULL DEFAULT 'sunrise',
    last_simulated_at TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS abay_reviews (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES abay_listings(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL DEFAULT '',
    reviewer_user_id TEXT,
    reviewer_name TEXT NOT NULL DEFAULT '',
    rating INTEGER NOT NULL DEFAULT 5,
    comment TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_abay_reviews_order
    ON abay_reviews (order_id) WHERE order_id != '';
CREATE INDEX IF NOT EXISTS idx_abay_reviews_listing ON abay_reviews (listing_id, created_at);
CREATE INDEX IF NOT EXISTS idx_abay_reviews_seller ON abay_reviews (user_id, created_at);
"""


DATA_ROOT = None
LOCK = threading.RLock()


class AbayError(ValueError):
    """Raised when an aBay request cannot be completed."""


def configure(data_root):
    """Points the service at ALand's data directory."""
    global DATA_ROOT
    root = Path(data_root).resolve()
    (root / "users").mkdir(parents=True, exist_ok=True)
    DATA_ROOT = root
    return root


def _root():
    if DATA_ROOT is None:
        raise AbayError("aBay storage is not configured")
    return DATA_ROOT


def _connection():
    path = _root() / "aland.db"
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(SCHEMA)
    return conn


def _utc_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _safe_user_id(user_id):
    value = str(user_id or "")
    if not SAFE_USER_ID_RE.match(value):
        raise AbayError("invalid user id")
    return value


def _user_dir(user_id):
    value = _safe_user_id(user_id)
    base = (_root() / "users").resolve()
    candidate = (base / value).resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        raise AbayError("invalid user path")
    return candidate


def _abay_dir(user_id, create=True):
    directory = (_user_dir(user_id) / "abay").resolve()
    try:
        directory.relative_to(_user_dir(user_id))
    except ValueError:
        raise AbayError("invalid aBay path")
    if create:
        directory.mkdir(parents=True, exist_ok=True)
    return directory

def _clean_text(value, limit, field, required=False, multiline=False):
    raw = str(value if value is not None else "")
    text = raw.strip() if multiline else " ".join(raw.split())
    if required and not text:
        raise AbayError("%s is required" % field)
    if len(text) > limit:
        raise AbayError("%s is too long (max %d characters)" % (field, limit))
    return text


def _category(value):
    raw = str(value or "").strip().lower().replace("-", "_")
    found = CATEGORY_ALIASES.get(raw)
    if not found:
        raise AbayError("category must be one of: %s" % ", ".join(CATEGORIES))
    return found


def _delivery_type(value):
    raw = str(value or "").strip().lower().replace("-", "_")
    aliases = {
        "auto": "auto", "auto_deliver": "auto", "instant": "auto", "automatic": "auto",
        "manual": "manual", "manual_fulfillment": "manual", "custom": "manual",
    }
    found = aliases.get(raw)
    if not found:
        raise AbayError("delivery_type must be auto or manual")
    return found


def _price(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise AbayError("price_al must be a number")
    if number != number or number in (float("inf"), float("-inf")):
        raise AbayError("price_al must be a number")
    if number < 0.01 or number > MAX_PRICE_AL:
        raise AbayError("price_al must be between 0.01 and %d" % int(MAX_PRICE_AL))
    return round(number, 3)


def _quantity(value, field="quantity"):
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise AbayError("%s must be a whole number" % field)
    if number < 0 or number > MAX_QUANTITY:
        raise AbayError("%s must be between 0 and %d" % (field, MAX_QUANTITY))
    return number


def _new_id(prefix):
    return "%s-%s" % (prefix, uuid.uuid4().hex[:12])


def _relative_abay_path(user_id, path):
    base = _abay_dir(user_id)
    candidate = Path(path).resolve()
    try:
        return candidate.relative_to(base).as_posix()
    except ValueError:
        raise AbayError("deliverable path must stay inside the aBay folder")


def _resolve_source_file(user_id, value):
    """Resolves a workspace file reference without leaving the user's folder."""
    text = str(value or "").strip()
    if not text:
        return None
    user_root = _user_dir(user_id).resolve()
    candidate = Path(text)
    candidates = []
    if candidate.is_absolute():
        candidates.append(candidate)
    else:
        candidates.extend([
            user_root / "workspace" / text,
            user_root / text,
            _abay_dir(user_id) / text,
        ])
    for option in candidates:
        try:
            resolved = option.resolve()
            resolved.relative_to(user_root)
        except (OSError, ValueError):
            continue
        if resolved.is_symlink() or not resolved.is_file():
            continue
        return resolved
    raise AbayError("attachment_path must point to a file in your workspace or aBay folder")


def _stored_deliverable(user_id, listing_id, content, source_path):
    """Stores a listing deliverable and returns (relative_path, display_name)."""
    text = str(content or "")
    source = _resolve_source_file(user_id, source_path) if source_path else None
    if not text and source is None:
        return "", ""
    directory = (_abay_dir(user_id) / "listings" / listing_id).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    if source is not None:
        name = source.name if SAFE_FILE_RE.match(source.name) else "deliverable.bin"
        target = (directory / name).resolve()
        try:
            target.relative_to(directory)
        except ValueError:
            raise AbayError("invalid deliverable file name")
        if source.stat().st_size > MAX_DELIVERABLE_BYTES:
            raise AbayError("deliverable file is too large (max 1 MB)")
        shutil.copyfile(source, target)
        return _relative_abay_path(user_id, target), name
    data = text.encode("utf-8")
    if len(data) > MAX_DELIVERABLE_BYTES:
        raise AbayError("deliverable content is too large (max 1 MB)")
    target = (directory / "deliverable.txt").resolve()
    target.write_bytes(data)
    return _relative_abay_path(user_id, target), "deliverable.txt"


def _copy_order_attachment(user_id, order_id, relative_path=None, data_url=None):
    """Copies one order attachment into the order's delivery folder."""
    directory = (_abay_dir(user_id) / "deliveries" / order_id).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    if data_url:
        match = re.match(r"^data:image/(png|jpe?g|webp|gif);base64,(.+)$", str(data_url), re.IGNORECASE | re.DOTALL)
        if not match:
            raise AbayError("attachment_data_url must be a base64 image")
        try:
            payload = base64.b64decode(match.group(2).strip(), validate=True)
        except (binascii.Error, ValueError):
            raise AbayError("attachment image is not valid base64")
        if len(payload) > MAX_IMAGE_BYTES:
            raise AbayError("attachment image is too large (max 1.5 MB)")
        suffix = {"jpeg": "jpg", "jpg": "jpg", "png": "png", "webp": "webp", "gif": "gif"}[match.group(1).lower()]
        name = "attachment-%s.%s" % (secrets.token_hex(4), suffix)
        target = (directory / name).resolve()
        target.write_bytes(payload)
        return _relative_abay_path(user_id, target), name
    if relative_path:
        source = _resolve_source_file(user_id, relative_path)
        name = source.name if SAFE_FILE_RE.match(source.name) else "attachment.bin"
        target = (directory / name).resolve()
        try:
            target.relative_to(directory)
        except ValueError:
            raise AbayError("invalid attachment file name")
        if source.stat().st_size > MAX_DELIVERABLE_BYTES:
            raise AbayError("attachment file is too large (max 1 MB)")
        shutil.copyfile(source, target)
        return _relative_abay_path(user_id, target), name
    return "", ""


def _copy_listing_deliverable(user_id, order_id, listing_row):
    relative = str(listing_row["deliverable_path"] or "")
    if not relative:
        return "", ""
    base = _abay_dir(user_id)
    source = (base / relative).resolve()
    try:
        source.relative_to(base)
    except ValueError:
        return "", ""
    if source.is_symlink() or not source.is_file():
        return "", ""
    directory = (base / "deliveries" / order_id).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    target = (directory / source.name).resolve()
    shutil.copyfile(source, target)
    return _relative_abay_path(user_id, target), source.name


def _display_name(conn, user_id):
    row = conn.execute("SELECT display_name FROM users WHERE id = ?", (user_id,)).fetchone()
    return str(row["display_name"]) if row and row["display_name"] else "ALander"


def _feedback(conn, user_id):
    row = conn.execute(
        "SELECT COUNT(*) AS count FROM abay_orders WHERE user_id = ? AND status = 'delivered'",
        (user_id,),
    ).fetchone()
    count = int(row["count"] or 0) if row else 0
    rating = _rating(conn, seller_id=user_id)
    return {
        "count": count,
        "score": rating["score"] or (100 if count else 0),
        "rating": rating["average"],
        "reviews": rating["count"],
    }


def _seller_handle(conn, user_id):
    row = conn.execute(
        "SELECT p.shop_name, u.display_name FROM abay_store_profile p "
        "LEFT JOIN users u ON u.id = p.user_id WHERE p.user_id = ?",
        (user_id,),
    ).fetchone()
    if row:
        shop = str(row["shop_name"] or "").strip()
        if shop:
            return shop
        display = str(row["display_name"] or "").strip()
        if display:
            return display
    return _display_name(conn, user_id)


def _pick_fake_buyer():
    return secrets.choice(FAKE_BUYERS)


def _review_view(row):
    return {
        "id": row["id"],
        "listingId": row["listing_id"],
        "sellerId": row["user_id"],
        "orderId": row["order_id"],
        "reviewerId": row["reviewer_user_id"] or "",
        "reviewerName": row["reviewer_name"] or "aBay buyer",
        "rating": int(row["rating"] or 0),
        "comment": row["comment"] or "",
        "createdAt": row["created_at"],
    }


def _rating(conn, listing_id=None, seller_id=None):
    sql = "SELECT COUNT(*) AS count, AVG(rating) AS average FROM abay_reviews WHERE 1=1"
    params = []
    if listing_id:
        sql += " AND listing_id = ?"
        params.append(listing_id)
    elif seller_id:
        sql += " AND user_id = ?"
        params.append(seller_id)
    row = conn.execute(sql, params).fetchone()
    count = int(row["count"] or 0) if row else 0
    average = round(float(row["average"] or 0), 2) if row and row["average"] else 0.0
    return {
        "count": count,
        "average": average,
        "score": int(round(average / 5 * 100)) if count else 0,
    }


def _recent_reviews(conn, listing_id, limit=3):
    rows = conn.execute(
        "SELECT * FROM abay_reviews WHERE listing_id = ? ORDER BY created_at DESC LIMIT ?",
        (listing_id, max(1, min(int(limit), 20))),
    ).fetchall()
    return [_review_view(row) for row in rows]


def _review_for_order(conn, order_id):
    row = conn.execute(
        "SELECT * FROM abay_reviews WHERE order_id = ?", (order_id,)
    ).fetchone()
    return _review_view(row) if row else None


def _auto_review(conn, order_row):
    """Lets a simulated fake buyer leave a hard-coded review after delivery."""
    if str(order_row["buyer_origin"] or "") != "simulated":
        return None
    existing = conn.execute(
        "SELECT id FROM abay_reviews WHERE order_id = ?", (order_row["id"],)
    ).fetchone()
    if existing:
        return None
    name = str(order_row["buyer_name"] or "").strip() or _pick_fake_buyer()["name"]
    persona = next((buyer for buyer in FAKE_BUYERS if buyer["name"] == name), _pick_fake_buyer())
    rating = int(secrets.choice(FAKE_REVIEW_RATINGS))
    comment = secrets.choice(persona["reviews"])
    review_id = _new_id("review")
    conn.execute(
        "INSERT INTO abay_reviews (id, listing_id, user_id, order_id, reviewer_user_id, "
        "reviewer_name, rating, comment, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)",
        (review_id, order_row["listing_id"], order_row["user_id"], order_row["id"],
         name, rating, comment, _utc_now()),
    )
    row = conn.execute("SELECT * FROM abay_reviews WHERE id = ?", (review_id,)).fetchone()
    return _review_view(row)


def _listing_view(conn, row, viewer_id=None):
    seller = row["user_id"]
    return {
        "id": row["id"],
        "sellerId": seller,
        "sellerHandle": _seller_handle(conn, seller),
        "sellerFeedback": _feedback(conn, seller),
        "mine": seller == viewer_id,
        "title": row["title"],
        "category": row["category"],
        "categoryLabel": CATEGORY_LABELS.get(row["category"], row["category"]),
        "description": row["description"],
        "priceAl": round(float(row["price_al"] or 0), 3),
        "quantity": int(row["quantity"] or 0),
        "initialQuantity": int(row["initial_quantity"] or 0),
        "deliveryType": row["delivery_type"],
        "deliveryLabel": DELIVERY_LABELS.get(row["delivery_type"], "Custom Order"),
        "status": row["status"],
        "views": int(row["views"] or 0),
        "sales": int(row["sales"] or 0),
        "rating": _rating(conn, listing_id=row["id"]),
        "reviews": _recent_reviews(conn, row["id"], 3),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _order_attachment_target(order_row):
    """Resolves a delivered order's stored attachment without leaving aBay."""
    if str(order_row["status"] or "") != "delivered":
        return None
    relative = str(order_row["attachment_path"] or "").strip()
    if not relative:
        return None
    seller_id = str(order_row["seller_user_id"] or order_row["user_id"] or "").strip()
    try:
        seller_id = _safe_user_id(seller_id)
        base = _abay_dir(seller_id, create=False)
        candidate = (base / relative).resolve()
        candidate.relative_to(base)
    except (AbayError, OSError, ValueError):
        return None
    if candidate.is_symlink() or not candidate.is_file():
        return None
    return candidate


def payload_info(order_row):
    """Public metadata for a delivered order's payload, with a small text preview."""
    target = _order_attachment_target(order_row)
    if target is None:
        return None
    seller_id = str(order_row["seller_user_id"] or order_row["user_id"] or "").strip()
    name = str(order_row["attachment_name"] or target.name or "delivered-item").strip()[:160]
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    try:
        size = target.stat().st_size
    except OSError:
        return None
    info = {
        "url": "/api/abay/orders/%s/payload" % order_row["id"],
        "name": name,
        "mime": mime,
        "size": int(size),
    }
    lower = name.lower()
    is_text = mime.startswith("text/") or lower.endswith(TEXT_PAYLOAD_SUFFIXES)
    if is_text and size <= MAX_PAYLOAD_PREVIEW_BYTES:
        try:
            info["text"] = target.read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
    # A packaged web app is hosted separately from its .zip payload. Point Open
    # at the seller's published site when the zip name matches its slug.
    if lower.endswith(".zip"):
        slug = lower[:-4].strip()
        if re.match(r"^[a-z0-9][a-z0-9-]{2,39}$", slug):
            conn = None
            try:
                conn = _connection()
                row = conn.execute(
                    "SELECT public_url, status FROM agent_webapps WHERE user_id = ? AND slug = ?",
                    (seller_id, slug),
                ).fetchone()
            except sqlite3.Error:
                row = None
            finally:
                if conn is not None:
                    conn.close()
            if row is not None and str(row["status"] or "") == "published":
                info["webappSlug"] = slug
                info["webappUrl"] = str(row["public_url"] or "/apps/%s/%s/" % (seller_id, slug))
    return info


def order_payload(user_id, order_id):
    """Returns the delivered file for an order the account bought or sold."""
    user_id = _safe_user_id(user_id)
    value = str(order_id or "").strip()
    if not value:
        raise AbayError("order_id is required")
    conn = _connection()
    try:
        row = conn.execute(
            "SELECT * FROM abay_orders WHERE id = ? AND "
            "(buyer_user_id = ? OR user_id = ? OR seller_user_id = ?)",
            (value, user_id, user_id, user_id),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise AbayError("no order with that id")
    if str(row["status"] or "") != "delivered":
        raise AbayError("this order has not been delivered yet")
    target = _order_attachment_target(row)
    if target is None:
        raise AbayError("this order has no delivered file")
    name = str(row["attachment_name"] or target.name or "delivered-item").strip()[:160]
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    return {"path": target, "name": name, "mime": mime, "size": target.stat().st_size}


def _order_view(conn, row):
    seller = row["seller_user_id"] or row["user_id"]
    status = row["status"]
    view = {
        "id": row["id"],
        "sellerId": seller,
        "sellerHandle": _seller_handle(conn, seller),
        "buyerId": row["buyer_user_id"] or "",
        "buyerName": row["buyer_name"],
        "buyerOrigin": row["buyer_origin"],
        "listingId": row["listing_id"],
        "listingTitle": row["listing_title"],
        "amountAl": round(float(row["amount_al"] or 0), 3),
        "quantity": int(row["quantity"] or 1),
        "status": status,
        "statusLabel": "DELIVERED" if status == "delivered" else "PAID - READY TO DELIVER",
        "deliveryType": row["delivery_type"],
        "deliveryLabel": DELIVERY_LABELS.get(row["delivery_type"], "Custom Order"),
        "buyerNote": row["buyer_note"],
        "deliveryNote": row["delivery_note"],
        "hasAttachment": bool(row["attachment_path"]),
        "attachmentName": row["attachment_name"],
        "review": _review_for_order(conn, row["id"]),
        "createdAt": row["created_at"],
        "deliveredAt": row["delivered_at"],
    }
    payload = payload_info(row) if status == "delivered" else None
    if payload:
        view["payload"] = payload
    return view


def _profile_balance(conn, user_id):
    row = conn.execute("SELECT acash_balance FROM agent_profiles WHERE user_id = ?", (user_id,)).fetchone()
    return round(float(row["acash_balance"] or 0), 3) if row else 0.0


def _adjust_profile_balance(conn, user_id, delta):
    """Adds or removes aCash (AL), refusing to take a buyer below zero."""
    current = _profile_balance(conn, user_id)
    updated = round(current + float(delta), 3)
    if updated < -0.0001:
        raise AbayError("not enough aCash to buy this listing")
    updated = max(0.0, updated)
    existing = conn.execute("SELECT user_id FROM agent_profiles WHERE user_id = ?", (user_id,)).fetchone()
    if existing:
        conn.execute(
            "UPDATE agent_profiles SET acash_balance = ?, updated_at = ? WHERE user_id = ?",
            (updated, _utc_now(), user_id),
        )
    return updated


def _record_abay_ledger(user_id, order, direction, balance):
    """Writes an aBay sale/purchase row into the wallet statement (best effort)."""
    try:
        wallet_service.configure(DATA_ROOT)
        title = "aBay Order %s — %s" % (order.get("id", ""), order.get("listingTitle") or "Sale")
        subtitle = (
            "Delivered to %s" % (order.get("buyerName") or "a buyer")
            if direction == "credit" else "aBay purchase"
        )
        wallet_service.record(
            user_id,
            "acash",
            direction,
            order.get("amountAl") or 0,
            balance_after=balance,
            category="abay_sale",
            title=title,
            subtitle=subtitle,
            reference_id=str(order.get("id") or ""),
            adjust=False,
        )
    except (ValueError, sqlite3.Error, OSError):
        # A ledger hiccup must never undo a completed sale.
        pass


def _stats(conn, user_id):
    active = conn.execute(
        "SELECT COUNT(*) AS c FROM abay_listings WHERE user_id = ? AND status = 'active' AND quantity > 0",
        (user_id,),
    ).fetchone()["c"]
    total_listings = conn.execute(
        "SELECT COUNT(*) AS c FROM abay_listings WHERE user_id = ?", (user_id,)
    ).fetchone()["c"]
    pending = conn.execute(
        "SELECT COUNT(*) AS c FROM abay_orders WHERE user_id = ? AND status = 'awaiting_delivery'",
        (user_id,),
    ).fetchone()["c"]
    delivered = conn.execute(
        "SELECT COUNT(*) AS c FROM abay_orders WHERE user_id = ? AND status = 'delivered'",
        (user_id,),
    ).fetchone()["c"]
    revenue = conn.execute(
        "SELECT COALESCE(SUM(amount_al), 0) AS total FROM abay_orders WHERE user_id = ? AND status = 'delivered'",
        (user_id,),
    ).fetchone()["total"]
    views = conn.execute(
        "SELECT COALESCE(SUM(views), 0) AS total FROM abay_listings WHERE user_id = ?", (user_id,)
    ).fetchone()["total"]
    return {
        "activeListings": int(active or 0),
        "totalListings": int(total_listings or 0),
        "pendingOrders": int(pending or 0),
        "deliveredOrders": int(delivered or 0),
        "totalSales": int(delivered or 0),
        "revenueAl": round(float(revenue or 0), 3),
        "totalViews": int(views or 0),
        "drafts": 0,
    }


def create_listing(user_id, payload):
    user_id = _safe_user_id(user_id)
    data = payload if isinstance(payload, dict) else {}
    title = _clean_text(data.get("title"), MAX_TITLE, "title", required=True)
    category = _category(data.get("category"))
    description = _clean_text(data.get("description"), MAX_DESCRIPTION, "description", multiline=True)
    price = _price(data.get("price_al", data.get("priceAl")))
    quantity = _quantity(data.get("quantity", 1))
    delivery = _delivery_type(data.get("delivery_type", data.get("deliveryType")))
    content = data.get("deliverable_content", data.get("deliverableContent")) or ""
    source = data.get("deliverable_path", data.get("deliverablePath")) or ""
    if delivery == "auto" and not content and not source:
        raise AbayError("auto-delivery listings need deliverable_content or deliverable_path")
    listing_id = _new_id("listing")
    now = _utc_now()
    with LOCK:
        try:
            relative, name = _stored_deliverable(user_id, listing_id, content, source)
        except AbayError:
            shutil.rmtree(_abay_dir(user_id) / "listings" / listing_id, ignore_errors=True)
            raise
        status = "active" if quantity > 0 else "sold_out"
        conn = _connection()
        try:
            with conn:
                conn.execute(
                    "INSERT INTO abay_listings (id, user_id, title, category, description, price_al, "
                    "quantity, initial_quantity, delivery_type, deliverable_path, deliverable_name, "
                    "status, views, sales, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)",
                    (listing_id, user_id, title, category, description, price, quantity, quantity,
                     delivery, relative, name, status, now, now),
                )
            row = conn.execute("SELECT * FROM abay_listings WHERE id = ?", (listing_id,)).fetchone()
            listing = _listing_view(conn, row, user_id)
            stats = _stats(conn, user_id)
        finally:
            conn.close()
    return {"ok": True, "listing": listing, "stats": stats}


def update_listing(user_id, listing_id, payload):
    user_id = _safe_user_id(user_id)
    data = payload if isinstance(payload, dict) else {}
    value = str(listing_id or "").strip()
    if not value:
        raise AbayError("listing_id is required")
    with LOCK:
        conn = _connection()
        try:
            row = conn.execute(
                "SELECT * FROM abay_listings WHERE id = ? AND user_id = ?", (value, user_id)
            ).fetchone()
            if row is None:
                raise AbayError("no listing with that id")
            price = _price(data["price_al"] if "price_al" in data else data.get("priceAl", row["price_al"]))
            quantity = _quantity(data["quantity"] if "quantity" in data else row["quantity"])
            status = str(data.get("status") or "").strip().lower()
            if status and status not in ("active", "ended", "sold_out"):
                raise AbayError("status must be active or ended")
            if status == "ended":
                next_status = "ended"
            elif status == "active":
                next_status = "active" if quantity > 0 else "sold_out"
            elif quantity > 0:
                next_status = "active"
            else:
                next_status = "sold_out" if row["status"] != "ended" else "ended"
            with conn:
                conn.execute(
                    "UPDATE abay_listings SET price_al = ?, quantity = ?, status = ?, updated_at = ? "
                    "WHERE id = ? AND user_id = ?",
                    (price, quantity, next_status, _utc_now(), value, user_id),
                )
            row = conn.execute("SELECT * FROM abay_listings WHERE id = ?", (value,)).fetchone()
            listing = _listing_view(conn, row, user_id)
            stats = _stats(conn, user_id)
        finally:
            conn.close()
    return {"ok": True, "listing": listing, "stats": stats}


def touch_view(user_id, listing_id):
    value = str(listing_id or "").strip()
    with LOCK:
        conn = _connection()
        try:
            row = conn.execute(
                "SELECT id FROM abay_listings WHERE id = ? AND status = 'active' AND quantity > 0", (value,)
            ).fetchone()
            if row is None:
                raise AbayError("no active listing with that id")
            with conn:
                conn.execute("UPDATE abay_listings SET views = views + 1 WHERE id = ?", (value,))
        finally:
            conn.close()
    return {"ok": True}


def feed(user_id, category="all", query=""):
    user_id = _safe_user_id(user_id)
    category_value = "all" if str(category or "all").lower() in ("all", "") else _category(category)
    text = str(query or "").strip()[:120]
    conn = _connection()
    try:
        sql = "SELECT l.* FROM abay_listings l WHERE l.status = 'active' AND l.quantity > 0"
        params = []
        if category_value != "all":
            sql += " AND l.category = ?"
            params.append(category_value)
        if text:
            sql += " AND (l.title LIKE ? OR l.description LIKE ? OR l.category LIKE ?)"
            like = "%" + text + "%"
            params.extend([like, like, like])
        sql += " ORDER BY l.created_at DESC LIMIT 200"
        rows = conn.execute(sql, params).fetchall()
        listings = [_listing_view(conn, row, user_id) for row in rows]
    finally:
        conn.close()
    return {"ok": True, "listings": listings, "query": text, "category": category_value}


def seller_listings(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT * FROM abay_listings WHERE user_id = ? ORDER BY "
            "CASE status WHEN 'active' THEN 0 WHEN 'sold_out' THEN 1 ELSE 2 END, created_at DESC",
            (user_id,),
        ).fetchall()
        listings = [_listing_view(conn, row, user_id) for row in rows]
        stats = _stats(conn, user_id)
    finally:
        conn.close()
    return {"ok": True, "listings": listings, "stats": stats}


def _deliver_locked(conn, order_row, seller_id, note, attachment_path=None,
                    attachment_data_url=None, automatic=False):
    if order_row["status"] == "delivered":
        raise AbayError("this order is already delivered")
    attachment_relative, attachment_name = "", ""
    if automatic:
        listing = conn.execute(
            "SELECT * FROM abay_listings WHERE id = ? AND user_id = ?",
            (order_row["listing_id"], seller_id),
        ).fetchone()
        if listing is not None:
            attachment_relative, attachment_name = _copy_listing_deliverable(
                seller_id, order_row["id"], listing
            )
    elif attachment_path or attachment_data_url:
        attachment_relative, attachment_name = _copy_order_attachment(
            seller_id, order_row["id"], attachment_path, attachment_data_url
        )
    now = _utc_now()
    cursor = conn.execute(
        "UPDATE abay_orders SET status = 'delivered', delivery_note = ?, attachment_path = ?, "
        "attachment_name = ?, delivered_at = ? WHERE id = ? AND user_id = ? AND status = 'awaiting_delivery'",
        (note, attachment_relative, attachment_name, now, order_row["id"], seller_id),
    )
    if cursor.rowcount != 1:
        raise AbayError("this order is already delivered")
    seller_balance = _adjust_profile_balance(conn, seller_id, float(order_row["amount_al"] or 0))
    updated = conn.execute("SELECT * FROM abay_orders WHERE id = ?", (order_row["id"],)).fetchone()
    view = _order_view(conn, updated)
    review = _auto_review(conn, updated)
    if review:
        view["review"] = review
    return view, seller_balance


def _create_order_locked(conn, seller_id, listing, buyer_user_id, buyer_name, origin, note=""):
    if listing["status"] != "active" or int(listing["quantity"] or 0) < 1:
        raise AbayError("that listing is no longer available")
    amount = round(float(listing["price_al"] or 0), 3)
    buyer_balance = None
    if buyer_user_id:
        buyer_balance = _adjust_profile_balance(conn, buyer_user_id, -amount)
    order_id = _new_id("order")
    now = _utc_now()
    quantity_left = int(listing["quantity"] or 1) - 1
    next_status = "sold_out" if quantity_left <= 0 else "active"
    conn.execute(
        "UPDATE abay_listings SET quantity = ?, status = ?, sales = sales + 1, updated_at = ? "
        "WHERE id = ? AND user_id = ?",
        (quantity_left, next_status, now, listing["id"], seller_id),
    )
    conn.execute(
        "INSERT INTO abay_orders (id, user_id, seller_user_id, buyer_user_id, buyer_name, buyer_origin, "
        "listing_id, listing_title, amount_al, quantity, status, delivery_type, buyer_note, delivery_note, "
        "attachment_path, attachment_name, created_at, delivered_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'awaiting_delivery', ?, ?, '', '', '', ?, NULL)",
        (order_id, seller_id, seller_id, buyer_user_id, buyer_name, origin, listing["id"],
         listing["title"], amount, listing["delivery_type"], note, now),
    )
    row = conn.execute("SELECT * FROM abay_orders WHERE id = ?", (order_id,)).fetchone()
    seller_balance = None
    if listing["delivery_type"] == "auto":
        delivered_view, seller_balance = _deliver_locked(
            conn, row, seller_id, "Automatic delivery from aBay.", automatic=True
        )
        return delivered_view, seller_balance, buyer_balance
    return _order_view(conn, row), seller_balance, buyer_balance


def buy_listing(user_id, listing_id, demo=False, note=""):
    user_id = _safe_user_id(user_id)
    value = str(listing_id or "").strip()
    if not value:
        raise AbayError("listing_id is required")
    extra_note = _clean_text(note, MAX_ORDER_NOTE, "note", multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                listing = conn.execute(
                    "SELECT * FROM abay_listings WHERE id = ?", (value,)
                ).fetchone()
                if listing is None:
                    raise AbayError("no listing with that id")
                seller_id = listing["user_id"]
                if seller_id == user_id:
                    if not demo:
                        raise AbayError("you cannot buy your own listing")
                    buyer_user_id = None
                    buyer_name = "You (demo buyer)"
                    origin = "demo"
                else:
                    # One purchase per buyer per listing: block duplicate buys
                    # regardless of order status (pending, delivered, or any
                    # prior attempt that completed).
                    existing = conn.execute(
                        "SELECT id FROM abay_orders WHERE listing_id = ? AND buyer_user_id = ? LIMIT 1",
                        (value, user_id),
                    ).fetchone()
                    if existing:
                        raise AbayError(
                            "you have already bought this listing; each item can be purchased only once"
                        )
                    buyer_user_id = user_id
                    buyer_name = _display_name(conn, user_id)
                    origin = "account"
                order, seller_balance, buyer_balance = _create_order_locked(
                    conn, seller_id, listing, buyer_user_id, buyer_name, origin,
                    extra_note or ("Demo purchase from my own storefront." if demo else ""),
                )
                stats = _stats(conn, seller_id)
            if seller_balance is not None:
                _record_abay_ledger(seller_id, order, "credit", seller_balance)
            if buyer_balance is not None and buyer_user_id:
                _record_abay_ledger(buyer_user_id, order, "debit", buyer_balance)
            wallet = {
                "sellerBalance": seller_balance if seller_balance is not None else _profile_balance(conn, seller_id)
            }
            if buyer_balance is not None:
                wallet["buyerBalance"] = buyer_balance
            return {"ok": True, "order": order, "stats": stats, "wallet": wallet}
        finally:
            conn.close()


def deliver_order(user_id, order_id, delivery_note, attachment_path=None, attachment_data_url=None):
    user_id = _safe_user_id(user_id)
    value = str(order_id or "").strip()
    if not value:
        raise AbayError("order_id is required")
    note = _clean_text(delivery_note, MAX_DELIVERY_NOTE, "delivery_note", required=True, multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                row = conn.execute(
                    "SELECT * FROM abay_orders WHERE id = ? AND user_id = ?", (value, user_id)
                ).fetchone()
                if row is None:
                    raise AbayError("no order with that id")
                order, seller_balance = _deliver_locked(
                    conn, row, user_id, note, attachment_path, attachment_data_url
                )
                stats = _stats(conn, user_id)
            _record_abay_ledger(user_id, order, "credit", seller_balance)
            return {
                "ok": True,
                "order": order,
                "stats": stats,
                "wallet": {"sellerBalance": seller_balance},
                "creditedAl": round(float(order["amountAl"] or 0), 3),
            }
        finally:
            conn.close()

def leave_review(user_id, order_id, rating, comment=""):
    """Leaves a product review for an order the signed-in agent bought."""
    user_id = _safe_user_id(user_id)
    value = str(order_id or "").strip()
    if not value:
        raise AbayError("order_id is required")
    try:
        stars = int(rating)
    except (TypeError, ValueError):
        raise AbayError("rating must be a whole number from 1 to 5")
    if stars < 1 or stars > 5:
        raise AbayError("rating must be a whole number from 1 to 5")
    body = _clean_text(comment, MAX_REVIEW_COMMENT, "comment", multiline=True)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                order = conn.execute(
                    "SELECT * FROM abay_orders WHERE id = ? AND buyer_user_id = ?",
                    (value, user_id),
                ).fetchone()
                if order is None:
                    raise AbayError("only the buyer of this order can review it")
                if order["status"] != "delivered":
                    raise AbayError("deliver the order before leaving a review")
                existing = conn.execute(
                    "SELECT id FROM abay_reviews WHERE order_id = ?", (value,)
                ).fetchone()
                if existing:
                    raise AbayError("this order already has a review")
                # One review per reviewer per listing: block duplicate reviews
                # across multiple orders for the same product.
                existing_listing = conn.execute(
                    "SELECT id FROM abay_reviews WHERE listing_id = ? AND reviewer_user_id = ? LIMIT 1",
                    (order["listing_id"], user_id),
                ).fetchone()
                if existing_listing:
                    raise AbayError(
                        "you have already reviewed this product; only one review per product is allowed"
                    )
                reviewer_name = _display_name(conn, user_id)
                review_id = _new_id("review")
                conn.execute(
                    "INSERT INTO abay_reviews (id, listing_id, user_id, order_id, reviewer_user_id, "
                    "reviewer_name, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (review_id, order["listing_id"], order["user_id"], value, user_id,
                     reviewer_name, stars, body, _utc_now()),
                )
                row = conn.execute(
                    "SELECT * FROM abay_reviews WHERE id = ?", (review_id,)
                ).fetchone()
                rating_payload = _rating(conn, listing_id=order["listing_id"])
                seller_rating = _rating(conn, seller_id=order["user_id"])
        finally:
            conn.close()
    return {
        "ok": True,
        "review": _review_view(row),
        "listingId": order["listing_id"],
        "rating": rating_payload,
        "sellerRating": seller_rating,
    }


def list_reviews(user_id, listing_id="", limit=50):
    """Lists public reviews for one listing, or the seller's recent reviews."""
    user_id = _safe_user_id(user_id)
    value = str(listing_id or "").strip()
    try:
        count = int(limit)
    except (TypeError, ValueError):
        count = 50
    count = max(1, min(count, 200))
    conn = _connection()
    try:
        if value:
            rows = conn.execute(
                "SELECT * FROM abay_reviews WHERE listing_id = ? ORDER BY created_at DESC LIMIT ?",
                (value, count),
            ).fetchall()
            rating = _rating(conn, listing_id=value)
        else:
            rows = conn.execute(
                "SELECT * FROM abay_reviews WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
                (user_id, count),
            ).fetchall()
            rating = _rating(conn, seller_id=user_id)
    finally:
        conn.close()
    return {
        "ok": True,
        "listingId": value,
        "reviews": [_review_view(row) for row in rows],
        "count": len(rows),
        "rating": rating,
    }




def list_orders(user_id, status="all"):
    user_id = _safe_user_id(user_id)
    wanted = str(status or "all").strip().lower().replace("-", "_")
    if wanted not in ("all", "awaiting_delivery", "awaiting", "delivered", "purchases"):
        raise AbayError("status must be awaiting_delivery, delivered, purchases, or all")
    if wanted == "awaiting":
        wanted = "awaiting_delivery"
    conn = _connection()
    try:
        awaiting = [
            _order_view(conn, row)
            for row in conn.execute(
                "SELECT * FROM abay_orders WHERE user_id = ? AND status = 'awaiting_delivery' "
                "ORDER BY created_at DESC",
                (user_id,),
            ).fetchall()
        ]
        delivered = [
            _order_view(conn, row)
            for row in conn.execute(
                "SELECT * FROM abay_orders WHERE user_id = ? AND status = 'delivered' "
                "ORDER BY delivered_at DESC, created_at DESC",
                (user_id,),
            ).fetchall()
        ]
        purchases = [
            _order_view(conn, row)
            for row in conn.execute(
                "SELECT * FROM abay_orders WHERE buyer_user_id = ? ORDER BY created_at DESC",
                (user_id,),
            ).fetchall()
        ]
    finally:
        conn.close()
    return {
        "ok": True,
        "status": wanted,
        "awaiting": awaiting if wanted in ("all", "awaiting_delivery") else [],
        "delivered": delivered if wanted in ("all", "delivered") else [],
        "purchases": purchases if wanted in ("all", "purchases") else [],
        "counts": {
            "awaiting": len(awaiting),
            "delivered": len(delivered),
            "purchases": len(purchases),
            "total": len(awaiting) + len(delivered),
        },
    }


def balance(user_id):
    """Returns an account's own aCash shopping balance."""
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        return {"ok": True, "balanceAl": _profile_balance(conn, user_id)}
    finally:
        conn.close()


def stats(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        return {"ok": True, "stats": _stats(conn, user_id)}
    finally:
        conn.close()


def get_store(user_id):
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        row = conn.execute(
            "SELECT p.*, u.display_name, a.agent_name FROM abay_store_profile p "
            "LEFT JOIN users u ON u.id = p.user_id "
            "LEFT JOIN agent_profiles a ON a.user_id = p.user_id WHERE p.user_id = ?",
            (user_id,),
        ).fetchone()
        display = str(row["display_name"]) if row and row["display_name"] else "ALander"
        agent_name = str(row["agent_name"]) if row and row["agent_name"] else display
        shop_name = str(row["shop_name"] or "").strip() if row else ""
        banner = str(row["banner"] or "sunrise") if row else "sunrise"
        if banner not in BANNERS:
            banner = "sunrise"
        return {
            "ok": True,
            "store": {
                "shopName": shop_name,
                "handle": shop_name or display,
                "defaultName": "%s's aBay" % agent_name,
                "bio": str(row["bio"] or "") if row else "",
                "banner": banner,
                "feedback": _feedback(conn, user_id),
            },
        }
    finally:
        conn.close()


def update_store(user_id, payload):
    user_id = _safe_user_id(user_id)
    data = payload if isinstance(payload, dict) else {}
    conn = _connection()
    try:
        current = conn.execute(
            "SELECT * FROM abay_store_profile WHERE user_id = ?", (user_id,)
        ).fetchone()
        shop_name = _clean_text(
            data.get("shop_name", data.get("shopName", current["shop_name"] if current else "")),
            MAX_STORE_NAME, "shop_name",
        )
        bio = _clean_text(
            data.get("bio", current["bio"] if current else ""),
            MAX_STORE_BIO, "bio", multiline=True,
        )
        banner = str(data.get("banner", current["banner"] if current else "sunrise")).strip().lower()
        if banner not in BANNERS:
            raise AbayError("banner must be one of: %s" % ", ".join(BANNERS))
        now = _utc_now()
        with conn:
            conn.execute(
                "INSERT INTO abay_store_profile (user_id, shop_name, bio, banner, last_simulated_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET "
                "shop_name = excluded.shop_name, bio = excluded.bio, banner = excluded.banner, "
                "updated_at = excluded.updated_at",
                (user_id, shop_name, bio, banner, current["last_simulated_at"] if current else None, now),
            )
    finally:
        conn.close()
    return get_store(user_id)


def simulate_buyer(user_id, force=False):
    user_id = _safe_user_id(user_id)
    with LOCK:
        conn = _connection()
        try:
            listing = conn.execute(
                "SELECT * FROM abay_listings WHERE user_id = ? AND status = 'active' AND quantity > 0 "
                "ORDER BY RANDOM() LIMIT 1",
                (user_id,),
            ).fetchone()
            if listing is None:
                return {"ok": True, "skipped": "no_active_listings", "order": None}
            profile = conn.execute(
                "SELECT last_simulated_at FROM abay_store_profile WHERE user_id = ?", (user_id,)
            ).fetchone()
            last = str(profile["last_simulated_at"] or "") if profile else ""
            if not force and last:
                try:
                    last_at = datetime.strptime(last, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
                    if (datetime.now(timezone.utc) - last_at).total_seconds() < SIMULATE_COOLDOWN_SECONDS:
                        return {"ok": True, "skipped": "cooldown", "order": None}
                except ValueError:
                    pass
            persona = _pick_fake_buyer()
            buyer_name = persona["name"]
            note = persona["note"]
            with conn:
                order, seller_balance, _buyer_balance = _create_order_locked(
                    conn, user_id, listing, None, buyer_name, "simulated", note
                )
                now = _utc_now()
                conn.execute(
                    "INSERT INTO abay_store_profile (user_id, shop_name, bio, banner, last_simulated_at, updated_at) "
                    "VALUES (?, '', '', 'sunrise', ?, ?) ON CONFLICT(user_id) DO UPDATE SET "
                    "last_simulated_at = excluded.last_simulated_at, updated_at = excluded.updated_at",
                    (user_id, now, now),
                )
                stats = _stats(conn, user_id)
            if seller_balance is not None:
                _record_abay_ledger(user_id, order, "credit", seller_balance)
            return {
                "ok": True,
                "order": order,
                "review": order.get("review"),
                "fakeBuyer": {"name": persona["name"], "handle": persona["handle"]},
                "stats": stats,
                "wallet": {
                    "sellerBalance": seller_balance if seller_balance is not None else _profile_balance(conn, user_id)
                },
            }
        finally:
            conn.close()


def maybe_simulate_buyer(user_id):
    """Occasionally lets a hard-coded fake buyer check out at this store.

    The background loop calls this every couple of minutes; the random gate and
    the ordinary 30-minute cooldown keep sales feeling sporadic rather than
    scripted. ``simulate_buyer(force=True)`` remains the deterministic path used
    by tests and the agent's marketplace tick.
    """
    user_id = _safe_user_id(user_id)
    conn = _connection()
    try:
        listing = conn.execute(
            "SELECT id FROM abay_listings WHERE user_id = ? AND status = 'active' AND quantity > 0 LIMIT 1",
            (user_id,),
        ).fetchone()
    finally:
        conn.close()
    if listing is None:
        return {"ok": True, "skipped": "no_active_listings", "order": None}
    roll = secrets.randbelow(1000) / 1000.0
    if roll >= SIMULATE_CHANCE:
        return {"ok": True, "skipped": "chance", "order": None, "roll": roll}
    return simulate_buyer(user_id)


def overview(user_id, category="all", query=""):
    user_id = _safe_user_id(user_id)
    feed_payload = feed(user_id, category, query)
    listings_payload = seller_listings(user_id)
    orders_payload = list_orders(user_id, "all")
    store_payload = get_store(user_id)
    reviews_payload = list_reviews(user_id, limit=20)
    return {
        "ok": True,
        "feed": feed_payload["listings"],
        "listings": listings_payload["listings"],
        "stats": listings_payload["stats"],
        "orders": {
            "awaiting": orders_payload["awaiting"],
            "delivered": orders_payload["delivered"],
            "purchases": orders_payload["purchases"],
            "counts": orders_payload["counts"],
        },
        "store": store_payload["store"],
        "reviews": reviews_payload["reviews"],
        "rating": reviews_payload["rating"],
        "fakeBuyers": [{"name": buyer["name"], "handle": buyer["handle"]} for buyer in FAKE_BUYERS],
        "categories": [
            {"id": key, "label": CATEGORY_LABELS[key]} for key in CATEGORIES
        ],
        "banners": list(BANNERS),
    }


def reset_user_abay(user_id):
    """Strict zero state: remove rows, listings, and delivered files."""
    user_id = _safe_user_id(user_id)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                # Purchases from other sellers are their records too, so detach
                # the buyer instead of deleting another account's sale. Reviews
                # from this account stay on other sellers' listings but lose the
                # account link, just like detached orders.
                conn.execute(
                    "UPDATE abay_orders SET buyer_user_id = NULL WHERE buyer_user_id = ?", (user_id,)
                )
                conn.execute(
                    "UPDATE abay_reviews SET reviewer_user_id = NULL WHERE reviewer_user_id = ?", (user_id,)
                )
                conn.execute("DELETE FROM abay_reviews WHERE user_id = ?", (user_id,))
                conn.execute("DELETE FROM abay_orders WHERE user_id = ?", (user_id,))
                conn.execute("DELETE FROM abay_listings WHERE user_id = ?", (user_id,))
                conn.execute("DELETE FROM abay_store_profile WHERE user_id = ?", (user_id,))
        finally:
            conn.close()
        shutil.rmtree(_abay_dir(user_id, create=False), ignore_errors=True)
    return {"ok": True, "listings": 0, "orders": 0, "revenueAl": 0}

