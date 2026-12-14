"""Agent email configuration, cache, and parsing tests.

Run: python3 tests/test_email.py
"""
import sys
import tempfile
import unittest
from email.message import EmailMessage
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class AgentEmailStoreTests(unittest.TestCase):
    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("alice", "Alice", "alice@example.com", "correct horse battery")
        self.user_id = self.user["id"]

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def _connect(self):
        server.save_agent_email_config(self.user_id, {
            "emailAddress": "alander@example.com",
            "displayName": "ALander",
            "imapHost": "imap.example.com",
            "imapPort": 993,
            "smtpHost": "smtp.example.com",
            "smtpPort": 587,
            "password": "app-password",
        })

    def _parsed(self, **overrides):
        parsed = {
            "message_uid": "42",
            "rfc_message_id": "<abc@example.com>",
            "folder": "inbox",
            "from_addr": "friend@example.com",
            "from_name": "A Friend",
            "to_addrs_json": '["ALander <alander@example.com>"]',
            "subject": "A quiet hello",
            "snippet": "Just checking in.",
            "body_text": "Just checking in. Tea later?",
            "timestamp": "2026-11-27T02:53:00.000Z",
        }
        parsed.update(overrides)
        return parsed

    def test_starts_at_strict_zero_state(self):
        cfg = server.get_agent_email_config(self.user_id)
        self.assertFalse(cfg["configured"])
        self.assertFalse(cfg["enabled"])
        self.assertEqual(cfg["emailAddress"], "")
        self.assertEqual(server.list_agent_email_messages(self.user_id), [])
        self.assertEqual(server.list_agent_email_messages(self.user_id, folder="sent"), [])
        self.assertEqual(server.list_agent_email_messages(self.user_id, folder="drafts"), [])

    def test_config_is_stored_and_password_is_never_returned(self):
        self._connect()
        cfg = server.get_agent_email_config(self.user_id)
        self.assertTrue(cfg["configured"])
        self.assertTrue(cfg["enabled"])
        self.assertTrue(cfg["hasPassword"])
        self.assertEqual(cfg["emailAddress"], "alander@example.com")
        self.assertEqual(cfg["username"], "alander@example.com")
        self.assertEqual(cfg["imapHost"], "imap.example.com")
        self.assertNotIn("password", cfg)
        self.assertNotIn("password_or_app_password", cfg)
        self.assertNotIn("app-password", str(cfg))

        server.save_agent_email_config(self.user_id, {
            "emailAddress": "alander@example.com",
            "displayName": "ALander",
            "imapHost": "imap.example.com",
            "smtpHost": "smtp.example.com",
            "password": "",
        })
        self.assertTrue(server.get_agent_email_config(self.user_id)["configured"])

    def test_config_validation_rejects_bad_hosts_and_missing_password(self):
        with self.assertRaises(ValueError):
            server.save_agent_email_config(self.user_id, {
                "emailAddress": "alander@example.com",
                "imapHost": "imap.example.com",
                "smtpHost": "smtp.example.com",
            })
        with self.assertRaises(ValueError):
            server.save_agent_email_config(self.user_id, {
                "emailAddress": "not-an-email",
                "imapHost": "imap.example.com",
                "smtpHost": "smtp.example.com",
                "password": "x",
            })
        with self.assertRaises(ValueError):
            server.save_agent_email_config(self.user_id, {
                "emailAddress": "alander@example.com",
                "imapHost": "https://imap.example.com/path",
                "smtpHost": "smtp.example.com",
                "password": "x",
            })


    def test_imap_login_uses_configured_username(self):
        server.save_agent_email_config(self.user_id, {
            "emailAddress": "theo@yahoo.com",
            "username": "theo@yahoo.com",
            "imapHost": "imap.mail.yahoo.com",
            "imapPort": 993,
            "smtpHost": "smtp.mail.yahoo.com",
            "smtpPort": 587,
            "password": "yahoo-app-password",
        })
        row = server._email_config_row(self.user_id)
        self.assertEqual(server._email_username(row), "theo@yahoo.com")
        fake = mock.Mock()
        with mock.patch.object(server.imaplib, "IMAP4_SSL", return_value=fake) as constructor:
            self.assertIs(server._imap_connect(row), fake)
        constructor.assert_called_once()
        fake.login.assert_called_once_with("theo@yahoo.com", "yahoo-app-password")

    def test_auth_failures_get_actionable_provider_hints(self):
        self.assertEqual(server._normalize_email_password("  abcd efgh ijkl mnop  "), "abcdefghijklmnop")
        self.assertEqual(server._normalize_email_password("  nine-char  "), "nine-char")
        message = server._email_error_message(
            "IMAP connection failed",
            Exception("[AUTHENTICATIONFAILED] LOGIN Invalid credentials"),
            "theo@yahoo.com",
        )
        self.assertIn("AUTHENTICATIONFAILED", message)
        self.assertIn("Yahoo rejected the login", message)
        self.assertIn("16-character app password", message)
        gmail = server._email_error_message("IMAP connection failed", Exception("Invalid credentials"), "a@gmail.com")
        self.assertIn("Google app password", gmail)

    def test_cached_messages_list_search_and_read(self):
        self._connect()
        row_id = server._store_email_row(self.user_id, self._parsed())
        server._store_email_row(self.user_id, self._parsed(
            message_uid="43", rfc_message_id="<sent@example.com>", folder="sent",
            from_addr="alander@example.com",
            from_name="ALander", subject="Re: a quiet hello", snippet="Tea sounds good.",
            body_text="Tea sounds good. See you at four.", timestamp="2026-11-27T03:00:00.000Z",
        ))
        server._store_email_row(self.user_id, self._parsed(
            message_uid="44", rfc_message_id="<starred@example.com>", subject="Starred note",
            body_text="Starred body text only searchable here.",
        ), is_starred=True)

        inbox = server.list_agent_email_messages(self.user_id, "inbox")
        self.assertEqual(len(inbox), 2)
        self.assertTrue(all(item["folder"] == "inbox" for item in inbox))
        self.assertNotIn("bodyText", inbox[0])
        self.assertEqual(server.list_agent_email_messages(self.user_id, "sent")[0]["subject"], "Re: a quiet hello")
        self.assertEqual(len(server.list_agent_email_messages(self.user_id, "all")), 3)
        self.assertEqual(len(server.list_agent_email_messages(self.user_id, "starred")), 1)
        self.assertEqual(len(server.list_agent_email_messages(self.user_id, "inbox", query="searchable here")), 1)
        message = server.get_agent_email_message(self.user_id, row_id)
        self.assertEqual(message["bodyText"], "Just checking in. Tea later?")
        self.assertEqual(message["to"], ["ALander <alander@example.com>"])
        with self.assertRaises(ValueError):
            server.get_agent_email_message(self.user_id, "missing")

    def test_disconnect_and_reset_clear_the_mailbox(self):
        self._connect()
        server._store_email_row(self.user_id, self._parsed())
        server.clear_agent_email_config(self.user_id)
        self.assertFalse(server.get_agent_email_config(self.user_id)["configured"])
        self.assertEqual(server.list_agent_email_messages(self.user_id), [])

        self._connect()
        server._store_email_row(self.user_id, self._parsed())
        server.reset_user_account(self.user_id)
        self.assertFalse(server.get_agent_email_config(self.user_id)["configured"])
        self.assertEqual(server.list_agent_email_messages(self.user_id), [])

    def test_send_requires_a_connected_mailbox(self):
        with self.assertRaises(ValueError):
            server.send_agent_email(self.user_id, "friend@example.com", "Hi", "Hello")

    def test_sync_reads_uid_flags_and_message_body(self):
        self._connect()
        message = EmailMessage()
        message["From"] = "A Friend <friend@example.com>"
        message["To"] = "ALander <alander@example.com>"
        message["Subject"] = "Hello from IMAP"
        message["Date"] = "Fri, 27 Nov 2026 02:53:00 +0000"
        message.set_content("Synced body text")
        raw = message.as_bytes()

        class FakeMail:
            current = ""

            def list(self):
                return ("OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren) "/" "[Gmail]/Sent Mail"'])

            def select(self, name, readonly=True):
                self.current = name
                return ("OK", [b"1"])

            def uid(self, command, *args):
                if self.current != "INBOX":
                    return ("OK", [])
                if command == "SEARCH":
                    return ("OK", [b"7"])
                if command == "FETCH":
                    return ("OK", [(b"7 (UID 7 FLAGS (\\Seen \\Flagged))", raw)])
                return ("OK", [])

            def logout(self):
                pass

        with mock.patch.object(server, "_imap_connect", return_value=FakeMail()):
            result = server.sync_agent_email(self.user_id)
        self.assertTrue(result["ok"])
        self.assertEqual(result["folders"]["inbox"], 1)
        inbox = server.list_agent_email_messages(self.user_id, "inbox")
        self.assertEqual(len(inbox), 1)
        self.assertEqual(inbox[0]["messageId"], "7")
        self.assertEqual(inbox[0]["subject"], "Hello from IMAP")
        self.assertTrue(inbox[0]["isRead"])
        self.assertTrue(inbox[0]["isStarred"])
        self.assertEqual(server.get_agent_email_message(self.user_id, inbox[0]["id"])["bodyText"], "Synced body text")
        self.assertEqual(len(server.list_agent_email_messages(self.user_id, "starred")), 1)

    def test_send_records_sent_and_sets_reply_headers(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            result = server.send_agent_email(
                self.user_id, "friend@example.com", "Re: A quiet hello",
                "Tea sounds good.", reply_to_message_id=incoming,
            )
        self.assertTrue(result["ok"])
        self.assertEqual(result["to"], "friend@example.com")
        self.assertEqual(len(sent_messages), 1)
        outgoing = sent_messages[0]
        self.assertEqual(outgoing["To"], "friend@example.com")
        self.assertIn("<abc@example.com>", outgoing["In-Reply-To"])
        sent = server.list_agent_email_messages(self.user_id, "sent")
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["subject"], "Re: A quiet hello")
        self.assertEqual(server.get_agent_email_message(self.user_id, sent[0]["id"])["bodyText"], "Tea sounds good.")
        # Answering a message clears it from the unread feed so the next
        # heartbeat does not offer the same mail again.
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])

    def test_send_is_rate_limited_per_recipient_for_thirty_minutes(self):
        self._connect()
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            first = server.send_agent_email(self.user_id, "friend@example.com", "Hi", "Hello")
            self.assertTrue(first["ok"])
            with self.assertRaises(ValueError) as ctx:
                server.send_agent_email(self.user_id, "Friend@Example.com", "Hi again", "Hello again")
        self.assertIn("30 minutes", str(ctx.exception))
        self.assertEqual(len(sent_messages), 1)

        # A different address is still allowed immediately.
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            other = server.send_agent_email(self.user_id, "other@example.com", "Hi", "Hello")
        self.assertTrue(other["ok"])
        self.assertEqual(len(sent_messages), 2)

    def test_send_never_replies_twice_to_the_same_message(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            first = server.send_agent_email(
                self.user_id, "friend@example.com", "Re: A quiet hello",
                "Tea sounds good.", reply_to_message_id=incoming,
            )
            self.assertTrue(first["ok"])
            # Same address again is blocked by the 30-minute cooldown…
            with self.assertRaises(ValueError) as ctx:
                server.send_agent_email(
                    self.user_id, "friend@example.com", "Re: A quiet hello",
                    "Tea sounds good again.", reply_to_message_id=incoming,
                )
        message = str(ctx.exception)
        self.assertTrue(
            "already replied" in message or "30 minutes" in message or "already marked read" in message,
            message,
        )
        self.assertEqual(len(sent_messages), 1)

        # …and even after the cooldown, the same message is never re-answered.
        # Put it back to unread first so only the reply-dedupe gate can fire.
        server.set_agent_email_read_state(self.user_id, incoming, False)
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_email_sends SET sent_at = ? WHERE user_id = ?",
                    ("2020-01-01T00:00:00+00:00", self.user_id),
                )
        finally:
            conn.close()
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            with self.assertRaises(ValueError) as ctx:
                server.send_agent_email(
                    self.user_id, "friend@example.com", "Re: A quiet hello",
                    "One more time.", reply_to_message_id=incoming,
                )
        self.assertIn("already replied", str(ctx.exception))
        self.assertEqual(len(sent_messages), 1)

    def test_new_send_marks_that_senders_unread_mail_handled(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        self.assertFalse(server.get_agent_email_message(self.user_id, incoming)["isRead"])
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            result = server.send_agent_email(self.user_id, "friend@example.com", "Follow-up", "Ping")
        self.assertTrue(result["ok"])
        # A non-reply send still clears that sender's unread thread so the
        # heartbeat does not keep offering the same already-answered mail.
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])
        self.assertEqual(server.list_agent_email_messages(self.user_id, "inbox", unread_only=True), [])

    def test_send_allowed_again_after_the_cooldown_window(self):
        self._connect()
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            first = server.send_agent_email(self.user_id, "friend@example.com", "Hi", "Hello")
            self.assertTrue(first["ok"])
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    "UPDATE agent_email_sends SET sent_at = ? WHERE user_id = ?",
                    ("2020-01-01T00:00:00+00:00", self.user_id),
                )
        finally:
            conn.close()
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            second = server.send_agent_email(self.user_id, "friend@example.com", "Hi later", "Hello again")
        self.assertTrue(second["ok"])
        self.assertEqual(len(sent_messages), 2)

    def test_answered_thread_stays_out_of_unread_after_resync(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            server.send_agent_email(
                self.user_id, "friend@example.com", "Re: A quiet hello",
                "Tea sounds good.", reply_to_message_id=incoming,
            )
        self.assertEqual(server.list_agent_email_messages(self.user_id, "inbox", unread_only=True), [])

        # A later IMAP sync reporting the same message as unseen must not
        # put an already-answered thread back on the heartbeat feed.
        server._store_email_row(self.user_id, self._parsed(), is_read=False)
        self.assertEqual(server.list_agent_email_messages(self.user_id, "inbox", unread_only=True), [])
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])

    def test_read_state_can_be_marked_read_and_unread(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        self.assertFalse(server.get_agent_email_message(self.user_id, incoming)["isRead"])

        marked = server.set_agent_email_read_state(self.user_id, incoming, True)
        self.assertTrue(marked["isRead"])
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])

        marked = server.set_agent_email_read_state(self.user_id, incoming, False)
        self.assertFalse(marked["isRead"])
        self.assertFalse(server.get_agent_email_message(self.user_id, incoming)["isRead"])

        with self.assertRaises(ValueError):
            server.set_agent_email_read_state(self.user_id, "missing-id", True)

    def test_agent_cannot_reply_to_an_already_read_message(self):
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        server.set_agent_email_read_state(self.user_id, incoming, True)
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            with self.assertRaises(ValueError) as ctx:
                server.send_agent_email(
                    self.user_id, "friend@example.com", "Re: A quiet hello",
                    "One more try.", reply_to_message_id=incoming,
                )
        self.assertIn("already marked read", str(ctx.exception))
        self.assertEqual(sent_messages, [])

        # Marking it unread re-opens it for exactly one reply.
        server.set_agent_email_read_state(self.user_id, incoming, False)
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            result = server.send_agent_email(
                self.user_id, "friend@example.com", "Re: A quiet hello",
                "Tea sounds good.", reply_to_message_id=incoming,
            )
        self.assertTrue(result["ok"])
        self.assertEqual(len(sent_messages), 1)
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])

    def test_free_form_send_cannot_answer_a_thread_that_is_already_read(self):
        """Even without reply_to_message_id, a send to someone whose only
        inbound mail is read is a reply — and replies are unread-only."""
        self._connect()
        incoming = server._store_email_row(self.user_id, self._parsed())
        server.set_agent_email_read_state(self.user_id, incoming, True)
        sent_messages = []

        class FakeSMTP:
            def send_message(self, message):
                sent_messages.append(message)

            def quit(self):
                pass

        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            with self.assertRaises(ValueError) as ctx:
                server.send_agent_email(
                    self.user_id, "friend@example.com", "Re: A quiet hello",
                    "Sneaking a reply past the flag.",
                )
        self.assertIn("already marked read", str(ctx.exception))
        self.assertEqual(sent_messages, [])

        # First-contact mail (no inbound at all) is not a reply and stays allowed.
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            result = server.send_agent_email(
                self.user_id, "stranger@example.com", "Hello", "Nice to meet you",
            )
        self.assertTrue(result["ok"])
        self.assertEqual(len(sent_messages), 1)

        # Marking the thread unread re-opens exactly one free-form answer.
        server.set_agent_email_read_state(self.user_id, incoming, False)
        with mock.patch.object(server, "_smtp_connect", return_value=FakeSMTP()):
            result = server.send_agent_email(
                self.user_id, "friend@example.com", "Re: A quiet hello",
                "Tea sounds good.",
            )
        self.assertTrue(result["ok"])
        self.assertEqual(len(sent_messages), 2)
        self.assertTrue(server.get_agent_email_message(self.user_id, incoming)["isRead"])

    def test_parser_decodes_headers_and_html_bodies(self):
        message = EmailMessage()
        message["From"] = "A Friend <friend@example.com>"
        message["To"] = "ALander <alander@example.com>"
        message["Subject"] = "=?utf-8?q?Caf=C3=A9_plans?="
        message["Date"] = "Fri, 27 Nov 2026 02:53:00 +0000"
        message.set_content("Plain version")
        message.add_alternative("<p>Hello <strong>there</strong></p><p>Second line</p>", subtype="html")
        parsed = server._parse_email_message(message.as_bytes(), "inbox", "99")
        self.assertEqual(parsed["from_addr"], "friend@example.com")
        self.assertEqual(parsed["from_name"], "A Friend")
        self.assertEqual(parsed["subject"], "Café plans")
        self.assertEqual(parsed["body_text"], "Plain version")
        self.assertEqual(parsed["timestamp"], "2026-11-27T02:53:00.000Z")

        html_only = EmailMessage()
        html_only["From"] = "friend@example.com"
        html_only["Subject"] = "HTML only"
        html_only["Date"] = "Fri, 27 Nov 2026 02:53:00 +0000"
        html_only.set_content("<p>Hello <strong>there</strong></p><p>Second line</p>", subtype="html")
        text = server._parse_email_message(html_only.as_bytes(), "inbox", "100")["body_text"]
        self.assertIn("Hello there", text)
        self.assertIn("Second line", text)
        self.assertNotIn("<", text)


class AgentMailProviderTests(unittest.TestCase):
    """AgentMail API provider: config, API key, sync, and send."""

    def setUp(self):
        self.original_data = server.DATA
        self.temp = tempfile.TemporaryDirectory()
        server.DATA = Path(self.temp.name)
        server.init_db()
        self.user = server.create_user("bob", "Bob", "bob@example.com", "correct horse battery")
        self.user_id = self.user["id"]

    def tearDown(self):
        server.DATA = self.original_data
        self.temp.cleanup()

    def test_provider_presets_fill_imap_hosts(self):
        cfg = server.save_agent_email_config(self.user_id, {
            "provider": "google",
            "emailAddress": "alander@gmail.com",
            "password": "app-password",
        })
        self.assertEqual(cfg["provider"], "google")
        self.assertEqual(cfg["imapHost"], "imap.gmail.com")
        self.assertEqual(cfg["smtpHost"], "smtp.gmail.com")
        self.assertTrue(cfg["configured"])

    def test_agentmail_requires_api_key(self):
        with self.assertRaises(ValueError):
            server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "emailAddress": "alander@agentmail.to",
            })

    def test_agentmail_saves_with_only_email_and_api_key(self):
        """No IMAP/SMTP fields are required or validated for AgentMail."""
        fake_inbox = {"inbox_id": "inbox_123", "email": "alander@agentmail.to"}
        with mock.patch.object(server, "agentmail_ensure_inbox", return_value=fake_inbox) as ensure:
            cfg = server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "agentmailEmail": "alander@agentmail.to",
                "apiKey": "am_test_key_123",
                # Deliberately send junk IMAP values — they must be ignored.
                "imapHost": "not a host!!",
                "smtpHost": "",
                "imapPort": "abc",
            })
        ensure.assert_called_once()
        self.assertEqual(cfg["provider"], "agentmail")
        self.assertEqual(cfg["emailAddress"], "alander@agentmail.to")
        self.assertEqual(cfg["imapHost"], "")
        self.assertEqual(cfg["smtpHost"], "")
        self.assertTrue(cfg["hasApiKey"])

    def test_agentmail_key_implies_provider_even_without_provider_field(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            cfg = server.save_agent_email_config(self.user_id, {
                "emailAddress": "alander@agentmail.to",
                "apiKey": "am_key_from_key_field",
            })
        self.assertEqual(cfg["provider"], "agentmail")
        self.assertTrue(cfg["configured"])

    def test_agentmail_key_in_password_field_and_agentmail_domain(self):
        """Legacy clients / pasted keys must never reach IMAP host validation."""
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            cfg = server.save_agent_email_config(self.user_id, {
                "provider": "imap",
                "emailAddress": "alander@agentmail.to",
                "password": "am_pasted_key_123",
                "imapHost": "",
                "smtpHost": "",
            })
        self.assertEqual(cfg["provider"], "agentmail")
        self.assertTrue(cfg["hasApiKey"])
        self.assertEqual(cfg["imapHost"], "")

    def test_agentmail_ignores_junk_imap_headers_from_legacy_clients(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            cfg = server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "emailAddress": "alander@agentmail.to",
                "apiKey": "am_ok",
                "imapHost": "IMAP header",
                "smtpHost": "IMAP header",
            })
        self.assertEqual(cfg["provider"], "agentmail")
        self.assertEqual(cfg["imapHost"], "")

    def test_agentmail_saves_api_key_and_creates_inbox(self):
        fake_inbox = {"inbox_id": "inbox_123", "email": "alander@agentmail.to"}
        with mock.patch.object(server, "agentmail_ensure_inbox", return_value=fake_inbox) as ensure:
            cfg = server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "am_test_key_123",
                "displayName": "ALander",
            })
        ensure.assert_called_once()
        self.assertEqual(cfg["provider"], "agentmail")
        self.assertTrue(cfg["configured"])
        self.assertTrue(cfg["hasApiKey"])
        self.assertFalse(cfg["hasPassword"])
        self.assertEqual(cfg["inboxId"], "inbox_123")
        self.assertEqual(cfg["emailAddress"], "alander@agentmail.to")
        self.assertNotIn("apiKey", cfg)
        self.assertNotIn("am_test_key_123", str(cfg))

    def test_agentmail_blank_api_key_keeps_saved_key(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "am_saved_key",
            })
            cfg = server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "",
            })
        self.assertTrue(cfg["hasApiKey"])
        self.assertEqual(cfg["inboxId"], "inbox_123")

    def test_agentmail_test_connection_uses_the_api(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "am_test_key",
            })
            result = server.test_agent_email_connection(self.user_id)
        self.assertTrue(result["ok"])
        self.assertEqual(result["provider"], "agentmail")
        self.assertEqual(result["inboxId"], "inbox_123")

    def test_agentmail_sync_caches_listed_messages(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "am_test_key",
            })
        items = [{
            "message_id": "msg_1",
            "labels": ["inbox", "unread"],
            "timestamp": "2026-11-27T02:53:00Z",
            "from": "A Friend <friend@example.com>",
            "to": ["alander@agentmail.to"],
            "subject": "Hello from AgentMail",
            "preview": "Just checking in.",
            "extracted_text": "Just checking in. Tea later?",
        }]
        with mock.patch.object(server, "agentmail_list_messages", return_value=items):
            result = server.sync_agent_email(self.user_id)
        self.assertTrue(result["ok"])
        self.assertEqual(result["provider"], "agentmail")
        self.assertEqual(result["folders"]["inbox"], 1)
        inbox = server.list_agent_email_messages(self.user_id, "inbox")
        self.assertEqual(len(inbox), 1)
        self.assertEqual(inbox[0]["subject"], "Hello from AgentMail")
        self.assertFalse(inbox[0]["isRead"])
        self.assertEqual(
            server.get_agent_email_message(self.user_id, inbox[0]["id"])["bodyText"],
            "Just checking in. Tea later?",
        )

    def test_agentmail_send_posts_to_the_api_and_stores_sent(self):
        with mock.patch.object(server, "agentmail_ensure_inbox",
                               return_value={"inbox_id": "inbox_123", "email": "alander@agentmail.to"}):
            server.save_agent_email_config(self.user_id, {
                "provider": "agentmail",
                "apiKey": "am_test_key",
            })
        with mock.patch.object(server, "agentmail_send_message",
                               return_value={"message_id": "msg_sent"}) as send:
            result = server.send_agent_email(self.user_id, "friend@example.com", "Hi", "Hello there")
        send.assert_called_once()
        self.assertTrue(result["ok"])
        self.assertEqual(result["provider"], "agentmail")
        sent = server.list_agent_email_messages(self.user_id, "sent")
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["subject"], "Hi")
        self.assertEqual(
            server.get_agent_email_message(self.user_id, sent[0]["id"])["bodyText"],
            "Hello there",
        )

    def test_agentmail_http_client_sends_bearer_auth(self):
        captured = {}

        class FakeConn:
            def __init__(self, *args, **kwargs):
                pass
            def request(self, method, path, body=None, headers=None):
                captured["method"] = method
                captured["path"] = path
                captured["headers"] = dict(headers or {})
            def getresponse(self):
                class Resp:
                    status = 200
                    def read(self):
                        return b'{"inbox_id": "inbox_abc"}'
                    def getheader(self, name):
                        return None
                return Resp()
            def close(self):
                pass

        with mock.patch.object(server.http, "client") as fake_client:
            fake_client.HTTPSConnection = FakeConn
            fake_client.HTTPException = Exception
            data = server._agentmail_request("GET", "/inboxes/inbox_abc", "am_secret")
        self.assertEqual(data.get("inbox_id"), "inbox_abc")
        self.assertEqual(captured["method"], "GET")
        self.assertEqual(captured["path"], "/v0/inboxes/inbox_abc")
        self.assertEqual(captured["headers"].get("Authorization"), "Bearer am_secret")

    def test_agentmail_ensure_inbox_prefers_auth_me_scope(self):
        calls = []

        def fake_request(method, path, api_key, payload=None, base=None):
            calls.append((method, path))
            if path == "/auth/me":
                return {"scope_type": "inbox", "inbox_id": "inbox_from_key", "organization_id": "org1"}
            if path == "/inboxes/inbox_from_key":
                return {"inbox_id": "inbox_from_key", "email": "bot@agentmail.to"}
            raise AssertionError("unexpected call %s %s" % (method, path))

        with mock.patch.object(server, "_agentmail_request", side_effect=fake_request):
            inbox = server.agentmail_ensure_inbox("am_key", "", "ALander", "c1")
        self.assertEqual(inbox["inbox_id"], "inbox_from_key")
        self.assertNotIn(("POST", "/inboxes"), calls)

    def test_agentmail_ensure_inbox_reuses_listed_inbox_before_create(self):
        calls = []

        def fake_request(method, path, api_key, payload=None, base=None):
            calls.append((method, path))
            if path == "/auth/me":
                return {"scope_type": "organization", "organization_id": "org1"}
            if path.startswith("/inboxes?limit="):
                return {"count": 1, "inboxes": [{"inbox_id": "existing", "email": "x@agentmail.to"}]}
            raise AssertionError("unexpected call %s %s" % (method, path))

        with mock.patch.object(server, "_agentmail_request", side_effect=fake_request):
            inbox = server.agentmail_ensure_inbox("am_key", "", "ALander", "c1")
        self.assertEqual(inbox["inbox_id"], "existing")
        self.assertNotIn(("POST", "/inboxes"), calls)

    def test_agentmail_key_is_normalized_before_send(self):
        self.assertEqual(server._normalize_agentmail_key('  "am_abc"  '), "am_abc")
        self.assertEqual(server._normalize_agentmail_key("Bearer am_abc"), "am_abc")
        self.assertEqual(server._normalize_agentmail_key("'am_abc'"), "am_abc")
        # Shell-style paste + line-wrapped space in the middle of the key.
        pasted = "AGENTMAIL_API_KEY=am_us_inbox_ee7702453b9a4b174b a6e5f26bff28b38a5ec0ceeb88ccd4857ec98284075e5a"
        self.assertEqual(
            server._normalize_agentmail_key(pasted),
            "am_us_inbox_ee7702453b9a4b174ba6e5f26bff28b38a5ec0ceeb88ccd4857ec98284075e5a",
        )
        self.assertEqual(server._agentmail_bases_for_key("am_us_inbox_x"), [server.AGENTMAIL_API_BASE])
        self.assertEqual(server._agentmail_bases_for_key("am_eu_x"), [server.AGENTMAIL_API_BASE_EU])

    def test_agentmail_reads_key_from_password_column_as_fallback(self):
        conn = server._auth_connection()
        try:
            with conn:
                conn.execute(
                    """INSERT INTO agent_email_configs
                           (user_id, email_address, username, display_name, provider, api_key,
                            inbox_id, password_or_app_password, enabled, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)""",
                    (self.user_id, "a@agentmail.to", "a@agentmail.to", "ALander", "agentmail",
                     "", "inbox_1", "am_from_password_col", server._utc_now()),
                )
        finally:
            conn.close()
        row = server._email_config_row(self.user_id)
        self.assertEqual(server._agentmail_key_from_row(row), "am_from_password_col")


if __name__ == "__main__":
    unittest.main()
