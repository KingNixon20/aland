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


if __name__ == "__main__":
    unittest.main()
