"""Persistent wallet ledger for ALander's two accounts.

The wallet keeps two independent balances:

* ``acash``  — the agent's liquid in-world currency (``AL``), earned from aBay
  sales and top-ups and spent on aKea / aStore items or converted to tokens.
* ``tokens`` — the LLM compute allowance, measured in provider tokens. The
  stored ``agent_profiles.token_balance`` is denominated in AL; the ledger
  reports it in provider tokens at :data:`TOKENS_PER_AL`.

Every movement is written to the ``wallet_transactions`` table in ``aland.db``
so statements survive restarts. The module is intentionally independent of
``server.py`` (like ``abay_service.py``) so the ledger can be tested directly
and reused by other services such as aBay.
"""
from __future__ import annotations

import re
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

SAFE_USER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,80}$")

# 1 AL of compute allowance is worth 26,000 provider tokens.
TOKENS_PER_AL = 26000

ACCOUNT_TYPES = ("acash", "tokens")
DIRECTIONS = ("credit", "debit")
CATEGORIES = (
    "abay_sale",
    "akea_purchase",
    "astore_purchase",
    "token_conversion",
    "llm_usage",
    "deposit",
)
DEFAULT_CATEGORY = "deposit"

MAX_AMOUNT = 1_000_000_000.0
MAX_TITLE = 160
MAX_SUBTITLE = 240
MAX_REFERENCE = 120
MAX_QUERY = 120

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS wallet_transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_type TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    balance_after REAL NOT NULL DEFAULT 0,
    category TEXT NOT NULL DEFAULT 'deposit',
    title TEXT NOT NULL DEFAULT '',
    subtitle TEXT NOT NULL DEFAULT '',
    reference_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_user_account
    ON wallet_transactions (user_id, account_type, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_user_category
    ON wallet_transactions (user_id, category, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_reference
    ON wallet_transactions (user_id, reference_id);
"""

DATA_ROOT = None
LOCK = threading.RLock()


class WalletError(ValueError):
    """Raised when a wallet request cannot be completed."""


def configure(data_root):
    """Points the ledger at ALand's data directory and ensures the schema."""
    global DATA_ROOT
    root = Path(data_root).resolve()
    (root / "users").mkdir(parents=True, exist_ok=True)
    DATA_ROOT = root
    conn = _connection()
    conn.close()
    return root


def _root():
    if DATA_ROOT is None:
        raise WalletError("wallet storage is not configured")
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
        raise WalletError("invalid user id")
    return value


def _round_al(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if number != number or number in (float("inf"), float("-inf")):
        return 0.0
    return round(max(0.0, min(number, MAX_AMOUNT)), 3)


def _round_tokens(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0
    if number != number or number in (float("inf"), float("-inf")):
        return 0
    return int(round(max(0.0, min(number, MAX_AMOUNT))))


def _clean_text(value, limit):
    text = " ".join(str(value if value is not None else "").split())
    return text[:limit]


def _account(value):
    account = str(value or "acash").strip().lower()
    if account not in ACCOUNT_TYPES:
        raise WalletError("account must be acash or tokens")
    return account


def _direction(value):
    direction = str(value or "").strip().lower()
    if direction not in DIRECTIONS:
        raise WalletError("direction must be credit or debit")
    return direction


def _category(value):
    raw = str(value or "").strip().lower().replace(" ", "_").replace("-", "_")
    return raw if raw in CATEGORIES else DEFAULT_CATEGORY


def _profile_row(conn, user_id):
    return conn.execute(
        "SELECT acash_balance, token_balance, provider_tokens_used "
        "FROM agent_profiles WHERE user_id = ?",
        (user_id,),
    ).fetchone()


def _balances(conn, user_id):
    row = _profile_row(conn, user_id)
    acash = _round_al(row["acash_balance"] if row else 0)
    tokens_al = _round_al(row["token_balance"] if row else 0)
    return {
        "acash": acash,
        "tokensAl": tokens_al,
        "tokens": _round_tokens(tokens_al * TOKENS_PER_AL),
        "providerTokensUsed": _round_tokens(row["provider_tokens_used"] if row else 0),
    }


def _write_balances(conn, user_id, acash=None, tokens_al=None, provider_tokens_used=None):
    fields = []
    params = []
    if acash is not None:
        fields.append("acash_balance = ?")
        params.append(_round_al(acash))
    if tokens_al is not None:
        fields.append("token_balance = ?")
        params.append(_round_al(tokens_al))
    if provider_tokens_used is not None:
        fields.append("provider_tokens_used = ?")
        params.append(_round_tokens(provider_tokens_used))
    if not fields:
        return
    fields.append("updated_at = ?")
    params.append(_utc_now())
    params.append(user_id)
    conn.execute(
        "UPDATE agent_profiles SET %s WHERE user_id = ?" % ", ".join(fields),
        params,
    )


def _view(row):
    amount = float(row["amount"] or 0)
    balance = float(row["balance_after"] or 0)
    if row["account_type"] == "tokens":
        amount = int(round(amount))
        balance = int(round(balance))
    return {
        "id": row["id"],
        "accountType": row["account_type"],
        "direction": row["direction"],
        "amount": amount,
        "balanceAfter": balance,
        "category": row["category"],
        "title": row["title"],
        "subtitle": row["subtitle"],
        "referenceId": row["reference_id"],
        "createdAt": row["created_at"],
    }


def _insert(conn, user_id, account_type, direction, amount, balance_after,
            category, title, subtitle, reference_id, created_at=None):
    row_id = str(uuid.uuid4())
    at = created_at or _utc_now()
    conn.execute(
        """INSERT INTO wallet_transactions (
               id, user_id, account_type, direction, amount, balance_after,
               category, title, subtitle, reference_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (row_id, user_id, account_type, direction, float(amount),
         float(balance_after), category, title, subtitle, reference_id, at),
    )
    row = conn.execute(
        "SELECT * FROM wallet_transactions WHERE id = ?", (row_id,)
    ).fetchone()
    return _view(row)


def record(user_id, account_type, direction, amount, balance_after=None,
           category="deposit", title="", subtitle="", reference_id="",
           created_at=None, adjust=False):
    """Writes one ledger entry.

    ``amount`` is AL for the ``acash`` account and provider tokens for the
    ``tokens`` account. When ``balance_after`` is omitted the current stored
    balance is adjusted by the entry. Set ``adjust=True`` to also move the
    stored ``agent_profiles`` balance inside the same SQLite transaction.
    """
    user_id = _safe_user_id(user_id)
    account = _account(account_type)
    way = _direction(direction)
    value = _round_al(amount) if account == "acash" else _round_tokens(amount)
    if value <= 0:
        raise WalletError("amount must be greater than zero")
    category = _category(category)
    title = _clean_text(title, MAX_TITLE) or "Wallet activity"
    subtitle = _clean_text(subtitle, MAX_SUBTITLE)
    reference = _clean_text(reference_id, MAX_REFERENCE)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                balances = _balances(conn, user_id)
                if balance_after is None:
                    current = balances["acash"] if account == "acash" else balances["tokens"]
                    delta = value if way == "credit" else -value
                    after = max(0.0, current + delta)
                elif account == "acash":
                    after = _round_al(balance_after)
                else:
                    after = _round_tokens(balance_after)
                if adjust:
                    if account == "acash":
                        _write_balances(conn, user_id, acash=after)
                    else:
                        _write_balances(conn, user_id, tokens_al=after / TOKENS_PER_AL)
                transaction = _insert(
                    conn, user_id, account, way, value, after, category,
                    title, subtitle, reference, created_at,
                )
                balances = _balances(conn, user_id)
        finally:
            conn.close()
    return {"ok": True, "transaction": transaction, "balances": balances}


def deposit(user_id, amount, title="", subtitle="", reference_id=""):
    """Credits aCash (AL) and records a ``deposit`` entry."""
    user_id = _safe_user_id(user_id)
    value = _round_al(amount)
    if value <= 0:
        raise WalletError("deposit amount must be greater than zero")
    title = _clean_text(title, MAX_TITLE) or "Added aCash"
    subtitle = _clean_text(subtitle, MAX_SUBTITLE) or "Deposit into aCash"
    reference = _clean_text(reference_id, MAX_REFERENCE)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                balances = _balances(conn, user_id)
                after = _round_al(balances["acash"] + value)
                _write_balances(conn, user_id, acash=after)
                transaction = _insert(
                    conn, user_id, "acash", "credit", value, after,
                    "deposit", title, subtitle, reference,
                )
                balances = _balances(conn, user_id)
        finally:
            conn.close()
    return {
        "ok": True,
        "transaction": transaction,
        "balance": balances["acash"],
        "balances": balances,
    }



def convert(user_id, amount):
    """Moves aCash (AL) into the token allowance at the configured rate."""
    user_id = _safe_user_id(user_id)
    value = _round_al(amount)
    if value <= 0:
        raise WalletError("conversion amount must be greater than zero")
    reference = "conv-%s" % uuid.uuid4().hex[:16]
    token_amount = _round_tokens(value * TOKENS_PER_AL)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                balances = _balances(conn, user_id)
                if value > balances["acash"] + 1e-9:
                    raise WalletError("not enough aCash for that conversion")
                after_acash = _round_al(balances["acash"] - value)
                after_tokens_al = _round_al(balances["tokensAl"] + value)
                after_tokens = _round_tokens(after_tokens_al * TOKENS_PER_AL)
                _write_balances(conn, user_id, acash=after_acash, tokens_al=after_tokens_al)
                debit = _insert(
                    conn, user_id, "acash", "debit", value, after_acash,
                    "token_conversion", "Convert to Tokens",
                    "%s AL → %s tokens" % (_format_al(value), _format_tokens(token_amount)),
                    reference,
                )
                credit = _insert(
                    conn, user_id, "tokens", "credit", token_amount, after_tokens,
                    "token_conversion", "Token Conversion",
                    "From aCash at 1 AL = %s tokens" % _format_tokens(TOKENS_PER_AL),
                    reference,
                )
                balances = _balances(conn, user_id)
        finally:
            conn.close()
    return {
        "ok": True,
        "referenceId": reference,
        "amount": value,
        "tokens": token_amount,
        "debit": debit,
        "credit": credit,
        "balance": balances["acash"],
        "balances": balances,
    }


def top_up_tokens(user_id, amount, unit="al", title="", subtitle=""):
    """Adds provider-token allowance directly or using an AL equivalent."""
    user_id = _safe_user_id(user_id)
    kind = str(unit or "al").strip().lower()
    if kind in ("al", "acash"):
        al_amount = _round_al(amount)
        token_amount = _round_tokens(al_amount * TOKENS_PER_AL)
    elif kind in ("tokens", "token", "tok"):
        token_amount = _round_tokens(amount)
        al_amount = _round_al(token_amount / TOKENS_PER_AL)
    else:
        raise WalletError("unit must be al or tokens")
    if token_amount <= 0 or al_amount <= 0:
        raise WalletError("top-up amount must be greater than zero")
    title = _clean_text(title, MAX_TITLE) or "Token top-up"
    subtitle = _clean_text(subtitle, MAX_SUBTITLE) or (
        "+%s provider tokens" % _format_tokens(token_amount)
    )
    with LOCK:
        conn = _connection()
        try:
            with conn:
                balances = _balances(conn, user_id)
                after_tokens_al = _round_al(balances["tokensAl"] + al_amount)
                after_tokens = _round_tokens(after_tokens_al * TOKENS_PER_AL)
                _write_balances(conn, user_id, tokens_al=after_tokens_al)
                transaction = _insert(
                    conn, user_id, "tokens", "credit", token_amount, after_tokens,
                    "deposit", title, subtitle, "",
                )
                balances = _balances(conn, user_id)
        finally:
            conn.close()
    return {
        "ok": True,
        "transaction": transaction,
        "tokens": token_amount,
        "balance": balances["tokens"],
        "balances": balances,
    }


def reset_user_wallet(user_id):
    """Deletes every ledger entry for one account (strict zero state)."""
    user_id = _safe_user_id(user_id)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                removed = conn.execute(
                    "DELETE FROM wallet_transactions WHERE user_id = ?", (user_id,)
                ).rowcount
        finally:
            conn.close()
    return {"ok": True, "removed": int(removed or 0)}


def _format_al(value):
    number = _round_al(value)
    text = ("%.3f" % number).rstrip("0").rstrip(".")
    return text or "0"


def _format_tokens(value):
    return "{:,}".format(_round_tokens(value))


def _usage_parts(row):
    """Derives model and event labels from an llm_usage row."""
    subtitle = str(row["subtitle"] or "")
    reference = str(row["reference_id"] or "")
    model = "Provider"
    event = "Chat"
    if " · " in subtitle:
        left, right = subtitle.split(" · ", 1)
        model = left.strip() or model
        event = right.strip() or event
    elif subtitle:
        model = subtitle.strip()
    blob = ("%s %s" % (row["title"] or "", subtitle)).lower()
    if not reference and "heartbeat" in blob:
        event = "Heartbeat"
    elif reference and reference.lower() in ("heartbeat", "background", "deep-sleep", "deep_sleep"):
        event = "Heartbeat"
    elif reference and reference.lower() in ("desire", "maintenance"):
        event = reference.title()
    return {"model": model, "event": event}



def _account_totals(rows, account, cutoff=None):
    earned = 0.0
    spent = 0.0
    count = 0
    by_category = {}
    by_model = {}
    by_event = {}
    heartbeat = 0
    active = 0
    for row in rows:
        if row["account_type"] != account:
            continue
        if cutoff is not None and str(row["created_at"] or "") < cutoff:
            continue
        amount = float(row["amount"] or 0)
        count += 1
        if row["direction"] == "credit":
            earned += amount
        else:
            spent += amount
        category = row["category"] or DEFAULT_CATEGORY
        bucket = by_category.setdefault(category, {"credits": 0.0, "debits": 0.0, "count": 0})
        bucket["credits" if row["direction"] == "credit" else "debits"] += amount
        bucket["count"] += 1
        if category == "llm_usage" and row["direction"] == "debit":
            detail = _usage_parts(row)
            by_model[detail["model"]] = by_model.get(detail["model"], 0) + int(round(amount))
            by_event[detail["event"]] = by_event.get(detail["event"], 0) + int(round(amount))
            if detail["event"].lower() in ("heartbeat", "background", "deep sleep", "deep-sleep"):
                heartbeat += int(round(amount))
            else:
                active += int(round(amount))
    return {
        "earned": earned,
        "spent": spent,
        "count": count,
        "byCategory": by_category,
        "byModel": by_model,
        "byEvent": by_event,
        "heartbeatBurn": heartbeat,
        "activeBurn": active,
    }


def summary(user_id, account="all", days=30):
    """Returns balances, inflow/outflow totals, and token burn breakdowns."""
    user_id = _safe_user_id(user_id)
    selected = str(account or "all").strip().lower()
    if selected not in ("all",) + ACCOUNT_TYPES:
        raise WalletError("account must be all, acash, or tokens")
    try:
        window_days = int(days)
    except (TypeError, ValueError):
        window_days = 30
    window_days = max(0, min(window_days, 3650))
    cutoff = None
    if window_days:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=window_days)).strftime(
            "%Y-%m-%dT%H:%M:%S.%f"
        )[:-3] + "Z"
    conn = _connection()
    try:
        balances = _balances(conn, user_id)
        rows = conn.execute(
            "SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
    finally:
        conn.close()
    acash_all = _account_totals(rows, "acash")
    acash_window = _account_totals(rows, "acash", cutoff)
    tokens_all = _account_totals(rows, "tokens")
    tokens_window = _account_totals(rows, "tokens", cutoff)
    top_income = max(
        ((name, data["credits"]) for name, data in acash_all["byCategory"].items()),
        key=lambda item: item[1], default=None,
    )
    top_expense = max(
        ((name, data["debits"]) for name, data in acash_all["byCategory"].items()),
        key=lambda item: item[1], default=None,
    )
    accounts = {
        "acash": {
            "balance": balances["acash"],
            "currency": "AL",
            "earned": round(acash_all["earned"], 3),
            "spent": round(acash_all["spent"], 3),
            "net": round(acash_all["earned"] - acash_all["spent"], 3),
            "earned30": round(acash_window["earned"], 3),
            "spent30": round(acash_window["spent"], 3),
            "net30": round(acash_window["earned"] - acash_window["spent"], 3),
            "transactions": acash_all["count"],
            "transactions30": acash_window["count"],
            "byCategory": acash_all["byCategory"],
            "topIncome": top_income[0] if top_income else "",
            "topExpense": top_expense[0] if top_expense else "",
        },
        "tokens": {
            "balance": balances["tokens"],
            "balanceAl": balances["tokensAl"],
            "currency": "tok",
            "earned": tokens_all["earned"],
            "spent": tokens_all["spent"],
            "earned30": tokens_window["earned"],
            "spent30": tokens_window["spent"],
            "transactions": tokens_all["count"],
            "transactions30": tokens_window["count"],
            "providerTokensUsed": balances["providerTokensUsed"],
            "heartbeatBurn": tokens_all["heartbeatBurn"],
            "activeBurn": tokens_all["activeBurn"],
            "heartbeatBurn30": tokens_window["heartbeatBurn"],
            "activeBurn30": tokens_window["activeBurn"],
            "usageByModel": tokens_all["byModel"],
            "usageByEvent": tokens_all["byEvent"],
            "byCategory": tokens_all["byCategory"],
            "conversionRate": TOKENS_PER_AL,
        },
    }
    result = {
        "ok": True,
        "account": selected,
        "conversionRate": TOKENS_PER_AL,
        "days": window_days,
        "accounts": accounts,
        "acash": accounts["acash"],
        "tokens": accounts["tokens"],
        "acashBalance": accounts["acash"]["balance"],
        "tokenBalance": accounts["tokens"]["balance"],
        "providerTokensUsed": accounts["tokens"]["providerTokensUsed"],
        "transactionCount": acash_all["count"] + tokens_all["count"],
        "totals": {
            "transactions": acash_all["count"] + tokens_all["count"],
            "earnedAl": accounts["acash"]["earned"],
            "spentAl": accounts["acash"]["spent"],
        },
    }
    if selected in ACCOUNT_TYPES:
        # Convenience mirrors so a single-account client can read the payload
        # without digging into ``accounts``.
        result.update(accounts[selected])
    return result



def transactions(user_id, account="all", category="all", direction="all",
                 query="", limit=200):
    """Lists ledger rows newest-first with account/category/text filtering."""
    user_id = _safe_user_id(user_id)
    selected = str(account or "all").strip().lower()
    if selected not in ("all",) + ACCOUNT_TYPES:
        raise WalletError("account must be all, acash, or tokens")
    category_value = str(category or "all").strip().lower()
    if category_value in ("", "all"):
        category_value = "all"
    else:
        aliases = {
            "abay": "abay_sale", "abay_sale": "abay_sale", "sale": "abay_sale",
            "akea": "akea_purchase", "akea_purchase": "akea_purchase",
            "astore": "astore_purchase", "astore_purchase": "astore_purchase",
            "compute": "llm_usage", "usage": "llm_usage", "llm": "llm_usage",
            "llm_usage": "llm_usage", "tokens": "token_conversion",
            "conversion": "token_conversion", "token_conversion": "token_conversion",
            "deposit": "deposit", "topup": "deposit", "top-up": "deposit",
        }
        category_value = aliases.get(
            category_value.replace(" ", "_").replace("-", "_"), category_value
        )
        if category_value not in CATEGORIES:
            raise WalletError("unknown category filter")
    direction_value = str(direction or "all").strip().lower()
    if direction_value in ("income", "credits", "credit"):
        direction_value = "credit"
    elif direction_value in ("expense", "expenses", "debits", "debit"):
        direction_value = "debit"
    elif direction_value in ("", "all"):
        direction_value = "all"
    else:
        raise WalletError("direction must be all, credit, or debit")
    text = _clean_text(query, MAX_QUERY)
    try:
        count = int(limit)
    except (TypeError, ValueError):
        count = 200
    count = max(1, min(count, 1000))
    sql = "SELECT * FROM wallet_transactions WHERE user_id = ?"
    params = [user_id]
    if selected != "all":
        sql += " AND account_type = ?"
        params.append(selected)
    if category_value != "all":
        sql += " AND category = ?"
        params.append(category_value)
    if direction_value != "all":
        sql += " AND direction = ?"
        params.append(direction_value)
    if text:
        like = "%" + text + "%"
        sql += " AND (title LIKE ? OR subtitle LIKE ? OR reference_id LIKE ?)"
        params.extend([like, like, like])
    sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?"
    params.append(count)
    conn = _connection()
    try:
        rows = conn.execute(sql, params).fetchall()
    finally:
        conn.close()
    entries = [_view(row) for row in rows]
    return {
        "ok": True,
        "transactions": entries,
        "entries": entries,
        "count": len(entries),
    }


def backfill_user_wallet(user_id):
    """Seeds opening entries from stored balances when the ledger is empty.

    A brand-new account (or one that was reset to zero) has zero balances, so
    this writes nothing and the wallet stays at strict zero state.
    """
    user_id = _safe_user_id(user_id)
    with LOCK:
        conn = _connection()
        try:
            with conn:
                existing = conn.execute(
                    "SELECT COUNT(*) FROM wallet_transactions WHERE user_id = ?",
                    (user_id,),
                ).fetchone()[0]
                if existing:
                    return {"ok": True, "created": 0, "existing": int(existing)}
                balances = _balances(conn, user_id)
                created = 0
                if balances["acash"] > 0:
                    _insert(
                        conn, user_id, "acash", "credit", balances["acash"],
                        balances["acash"], "deposit", "Opening aCash balance",
                        "Imported from the existing account balance", "",
                    )
                    created += 1
                if balances["tokens"] > 0:
                    _insert(
                        conn, user_id, "tokens", "credit", balances["tokens"],
                        balances["tokens"], "deposit", "Opening token balance",
                        "Imported from the existing compute allowance", "",
                    )
                    created += 1
        finally:
            conn.close()
    return {"ok": True, "created": created, "existing": 0}

