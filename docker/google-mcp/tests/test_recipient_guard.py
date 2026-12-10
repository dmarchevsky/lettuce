"""The recipient guard, against the libraries the image really installs.

Run at image build (Dockerfile), so a workspace-mcp or googleapiclient bump that
moves the hook point fails the build instead of leaving the guard a no-op.
"""

# Pyright on the host has no virtualenv for this file: `google_auth_httplib2`, `googleapiclient`,
# `google.oauth2` and `core.utils` exist only inside the sidecar image, and this suite runs only
# there (the repo has no host-side Python type gate). And `decide()` returns `str | None` on
# purpose — handing it to `assertIn` IS the assertion, because None is the outcome under test.
# pyright: reportMissingImports=false, reportArgumentType=false, reportOptionalSubscript=false
import base64
import json
import os
import tempfile
import unittest
from unittest import mock

import google_auth_httplib2
import launch
import recipient_guard
import supervisor
from core.utils import UserInputError
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.http import HttpMockSequence
from recipient_guard import Allowed, decide

GMAIL_SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send?alt=json"
EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
EVENT = f"{EVENTS}/ev1"
ALLOWED = Allowed(["friend@example.com", "@example.org"], own="me@example.net")


def raw_body(message):
    data = message.encode() if isinstance(message, str) else message
    return json.dumps({"raw": base64.urlsafe_b64encode(data).decode().rstrip("=")})


def mail(headers):
    return "\r\n".join([*headers, "Subject: hi", "", "body", ""])


def no_fetch():
    raise AssertionError("no event fetch expected")


def send(headers):
    return decide("POST", GMAIL_SEND, raw_body(mail(headers)), ALLOWED, no_fetch)


class AllowedTest(unittest.TestCase):
    def test_exact_domain_and_own(self):
        self.assertIn("Friend@Example.com", ALLOWED)
        self.assertIn("anyone@example.org", ALLOWED)
        self.assertIn("me@example.net", ALLOWED)
        self.assertNotIn("friend+x@example.com", ALLOWED)
        self.assertNotIn("x@sub.example.org", ALLOWED)
        self.assertNotIn("@example.org", ALLOWED)


class GmailSendTest(unittest.TestCase):
    def test_allowed_recipients_pass(self):
        self.assertIsNone(send(["To: Friend <friend@example.com>", "Cc: a@example.org, me@example.net"]))

    def test_unlisted_to_cc_or_bcc_refused(self):
        for header in ("To", "Cc", "Bcc"):
            reason = send(["To: friend@example.com", f"{header}: stranger@example.com"])
            self.assertIn("stranger@example.com", reason)

    def test_second_to_header_is_read(self):
        self.assertIn("x@evil.test", send(["To: friend@example.com", "To: x@evil.test"]))

    def test_quoted_display_name_is_only_a_label(self):
        # How many clients write a sender with no name; reply-all copies it.
        self.assertIsNone(send(['To: "friend@example.com" <friend@example.com>']))
        self.assertIsNone(send(['To: "x@evil.test" <friend@example.com>']))
        self.assertIn("x@evil.test", send(['To: "friend@example.com" <x@evil.test>']))

    def test_missing_comma_refused(self):
        self.assertIsNotNone(send(["To: friend@example.com x@evil.test"]))

    def test_group_syntax_refused(self):
        self.assertIsNotNone(send(["To: team: friend@example.com, x@evil.test;"]))

    def test_resent_headers_refused(self):
        self.assertIsNotNone(send(["To: friend@example.com", "Resent-To: x@evil.test"]))

    def test_no_recipients_refused(self):
        self.assertIsNotNone(send(["From: me@example.net"]))

    def test_unreadable_body_refused(self):
        self.assertIsNotNone(decide("POST", GMAIL_SEND, "not json", ALLOWED, no_fetch))
        self.assertIsNotNone(decide("POST", GMAIL_SEND, json.dumps({}), ALLOWED, no_fetch))

    def test_encoded_display_name_still_checks_address(self):
        self.assertIsNone(send(["To: =?utf-8?b?w4lsaWU=?= <friend@example.com>"]))
        self.assertIsNotNone(send(["To: =?utf-8?b?w4lsaWU=?= <x@evil.test>"]))


class GmailOtherTest(unittest.TestCase):
    base = "https://gmail.googleapis.com/gmail/v1/users/me"

    def test_drafts_send_refused(self):
        self.assertIsNotNone(decide("POST", f"{self.base}/drafts/send", "{}", ALLOWED, no_fetch))

    def test_quiet_writes_pass(self):
        for method, path in [
            ("POST", "drafts"),
            ("PUT", "drafts/d1"),
            # 2.10.0 made `action="delete"` reachable through the general tools, so this verb — which
            # permanently deletes a draft and mails nobody — is pinned here, not just implied by the table.
            ("DELETE", "drafts/d1"),
            ("POST", "labels"),
            ("DELETE", "labels/l1"),
            ("POST", "messages/m1/modify"),
            ("POST", "messages/batchModify"),
            # 2.5.0's thread relabelling: labels notify nobody.
            ("POST", "threads/t1/modify"),
            ("DELETE", "settings/filters/f1"),
        ]:
            self.assertIsNone(decide(method, f"{self.base}/{path}", "{}", ALLOWED, no_fetch), path)

    def test_filter_forward_checked(self):
        url = f"{self.base}/settings/filters"
        forward = lambda to: json.dumps({"criteria": {}, "action": {"forward": to}})
        self.assertIsNone(decide("POST", url, forward("friend@example.com"), ALLOWED, no_fetch))
        self.assertIsNotNone(decide("POST", url, forward("x@evil.test"), ALLOWED, no_fetch))
        self.assertIsNone(decide("POST", url, json.dumps({"action": {"addLabelIds": ["X"]}}), ALLOWED, no_fetch))

    def test_unknown_writes_refused(self):
        for method, path in [
            ("PUT", "settings/vacation"),
            ("POST", "settings/forwardingAddresses"),
            ("PUT", "settings/autoForwarding"),
            ("POST", "settings/sendAs"),
            ("POST", "messages/import"),
            ("POST", "watch"),
        ]:
            self.assertIsNotNone(decide(method, f"{self.base}/{path}", "{}", ALLOWED, no_fetch), path)

    def test_uploads_refused(self):
        url = "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media"
        self.assertIsNotNone(decide("POST", url, b"To: friend@example.com\r\n\r\nx", ALLOWED, no_fetch))

    def test_reads_pass(self):
        self.assertIsNone(decide("GET", f"{self.base}/messages/m1", None, ALLOWED, no_fetch))

    def test_batch_of_reads_only(self):
        url = "https://gmail.googleapis.com/batch/gmail/v1"
        reads = "--b\r\n\r\nGET /gmail/v1/users/me/messages/1 HTTP/1.1\r\n\r\n--b--"
        writes = reads + "\r\nPOST /gmail/v1/users/me/messages/1/modify HTTP/1.1\r\n\r\n{}"
        self.assertIsNone(decide("POST", url, reads, ALLOWED, no_fetch))
        self.assertIsNotNone(decide("POST", url, writes, ALLOWED, no_fetch))


def event(attendees=(), organizer="me@example.net", **extra):
    people = [{"email": a, **({"self": True} if a == "me@example.net" else {})} for a in attendees]
    return {"attendees": people, "organizer": {"email": organizer, "self": organizer == "me@example.net"}, **extra}


class CalendarTest(unittest.TestCase):
    def test_insert_attendees_checked(self):
        ok = json.dumps(event(["friend@example.com"]))
        bad = json.dumps(event(["friend@example.com", "x@evil.test"]))
        self.assertIsNone(decide("POST", f"{EVENTS}?sendUpdates=all", ok, ALLOWED, no_fetch))
        self.assertIn("x@evil.test", decide("POST", f"{EVENTS}?sendUpdates=none", bad, ALLOWED, no_fetch))
        self.assertIsNotNone(decide("POST", f"{EVENTS}/import", bad, ALLOWED, no_fetch))

    def test_auto_decline_refused(self):
        ooo = json.dumps({"eventType": "outOfOffice", "outOfOfficeProperties": {"autoDeclineMode": "declineAllConflictingInvitations"}})
        quiet = json.dumps({"eventType": "outOfOffice", "outOfOfficeProperties": {"autoDeclineMode": "declineNone"}})
        self.assertIsNotNone(decide("POST", EVENTS, ooo, ALLOWED, no_fetch))
        self.assertIsNone(decide("POST", EVENTS, quiet, ALLOWED, no_fetch))

    def test_patch_adding_unlisted_attendee_refused_even_silently(self):
        existing = event(["me@example.net", "friend@example.com"])
        body = json.dumps({"attendees": existing["attendees"] + [{"email": "x@evil.test"}]})
        reason = decide("PATCH", f"{EVENT}?sendUpdates=none", body, ALLOWED, lambda: existing)
        self.assertIn("x@evil.test", reason)

    def test_patch_notifying_existing_unlisted_attendee_needs_none(self):
        existing = event(["me@example.net", "boss@corp.test"])
        body = json.dumps({"summary": "moved"})
        self.assertIn("boss@corp.test", decide("PATCH", f"{EVENT}?sendUpdates=all", body, ALLOWED, lambda: existing))
        self.assertIsNotNone(decide("PATCH", EVENT, body, ALLOWED, lambda: existing))
        self.assertIsNone(decide("PATCH", f"{EVENT}?sendUpdates=none", body, ALLOWED, lambda: existing))

    def test_patch_among_allowed_notifies(self):
        existing = event(["me@example.net", "friend@example.com"])
        self.assertIsNone(decide("PATCH", f"{EVENT}?sendUpdates=all", "{}", ALLOWED, lambda: existing))

    def test_removed_unlisted_attendee_counts_as_notified(self):
        existing = event(["me@example.net", "boss@corp.test"])
        body = json.dumps({"attendees": [{"email": "me@example.net", "self": True}]})
        self.assertIsNotNone(decide("PATCH", f"{EVENT}?sendUpdates=all", body, ALLOWED, lambda: existing))

    def test_rsvp_note_to_unlisted_organizer_refused(self):
        existing = event(["me@example.net"], organizer="boss@corp.test")
        rsvp = [{"email": "me@example.net", "self": True, "responseStatus": "accepted", "comment": "secret"}]
        body = json.dumps({"attendees": rsvp})
        self.assertIn("boss@corp.test", decide("PATCH", f"{EVENT}?sendUpdates=none", body, ALLOWED, lambda: existing))
        rsvp[0].pop("comment")
        self.assertIsNone(decide("PATCH", f"{EVENT}?sendUpdates=none", json.dumps({"attendees": rsvp}), ALLOWED, lambda: existing))

    def test_moving_auto_declining_event_refused(self):
        existing = event(eventType="focusTime", focusTimeProperties={"autoDeclineMode": "declineOnlyNewConflictingInvitations"})
        self.assertIsNotNone(decide("PATCH", f"{EVENT}?sendUpdates=none", "{}", ALLOWED, lambda: existing))

    def test_delete_notifying_unlisted_needs_none(self):
        existing = event(["me@example.net", "boss@corp.test"])
        self.assertIsNotNone(decide("DELETE", f"{EVENT}?sendUpdates=all", None, ALLOWED, lambda: existing))
        self.assertIsNone(decide("DELETE", f"{EVENT}?sendUpdates=none", None, ALLOWED, lambda: existing))

    def test_unreadable_event_refused(self):
        self.assertIsNotNone(decide("PATCH", f"{EVENT}?sendUpdates=none", "{}", ALLOWED, lambda: None))

    def test_unknown_calendar_writes_refused(self):
        base = "https://www.googleapis.com/calendar/v3"
        for method, path in [
            ("POST", "calendars/primary/events/quickAdd?text=lunch"),
            ("POST", "calendars/primary/events/ev1/somethingElse"),
            ("POST", "calendars/primary/acl"),
            ("POST", "calendars/primary/clear"),
            ("POST", "calendars/primary/events/watch"),
        ]:
            self.assertIsNotNone(decide(method, f"{base}/{path}", "{}", ALLOWED, no_fetch), path)

    def test_calendar_sharing_is_refused_while_a_list_is_set(self):
        # workspace-mcp 2.5.0's manage_calendar shares a calendar over the ACL API, and a
        # share mails the grantee. The guard does not model those paths, so it fails closed;
        # listing the rules is a read and passes.
        base = "https://www.googleapis.com/calendar/v3"
        for method, path in [
            ("POST", "calendars/primary/acl"),
            ("PUT", "calendars/primary/acl/user:friend@example.com"),
            ("PATCH", "calendars/primary/acl/user:friend@example.com"),
            ("DELETE", "calendars/primary/acl/user:friend@example.com"),
        ]:
            self.assertIsNotNone(decide(method, f"{base}/{path}", "{}", ALLOWED, no_fetch), path)
        self.assertIsNone(decide("GET", f"{base}/calendars/primary/acl", None, ALLOWED, no_fetch))

    def test_move_notifying_nobody_is_allowed(self):
        # workspace-mcp defaults a move's notifications to "none", and moving an event between the
        # user's own calendars mails nobody, so it goes — guest off the list and all. The event is
        # still read first (test_move_of_unreadable_event_refused).
        existing = event(["me@example.net", "boss@corp.test"])
        quiet = f"{EVENT}/move?destination=other@group.calendar.google.com&sendUpdates=none"
        self.assertIsNone(decide("POST", quiet, None, ALLOWED, lambda: existing))

    def test_move_that_notifies_is_checked_like_any_notified_change(self):
        existing = event(["me@example.net", "boss@corp.test"])
        moved = f"{EVENT}/move?destination=other@group.calendar.google.com"
        self.assertIn("boss@corp.test", decide("POST", f"{moved}&sendUpdates=all", None, ALLOWED, lambda: existing))
        # No sendUpdates is whatever Google defaults to, which notifies: fail closed.
        self.assertIsNotNone(decide("POST", moved, None, ALLOWED, lambda: existing))

    def test_move_among_allowed_attendees_may_notify(self):
        existing = event(["me@example.net", "friend@example.com"])
        self.assertIsNone(
            decide("POST", f"{EVENT}/move?destination=other@group&sendUpdates=all", None, ALLOWED, lambda: existing)
        )

    def test_move_of_auto_declining_event_refused(self):
        # A moved event declines whatever it now overlaps, and a decline mails every organizer whose
        # meeting is affected — so this stays refused however quietly the move itself is asked for.
        existing = event(
            ["me@example.net"],
            eventType="focusTime",
            focusTimeProperties={"autoDeclineMode": "declineOnlyNewConflictingInvitations"},
        )
        reason = decide(
            "POST", f"{EVENT}/move?destination=other@group&sendUpdates=none", None, ALLOWED, lambda: existing
        )
        self.assertIn("automatic declines", reason)

    def test_move_of_unreadable_event_refused(self):
        self.assertIsNotNone(
            decide("POST", f"{EVENT}/move?destination=other@group&sendUpdates=none", None, ALLOWED, lambda: None)
        )

    def test_calendar_quiet_writes_pass(self):
        base = "https://www.googleapis.com/calendar/v3"
        self.assertIsNone(decide("POST", f"{base}/calendars", "{}", ALLOWED, no_fetch))

    def test_other_services_untouched(self):
        url = "https://tasks.googleapis.com/tasks/v1/lists/l1/tasks"
        self.assertIsNone(decide("POST", url, "{}", ALLOWED, no_fetch))


class EventUrlTest(unittest.TestCase):
    def test_a_move_url_is_not_the_event(self):
        self.assertEqual(recipient_guard.event_url(f"{EVENT}/move?sendUpdates=x"), EVENT)
        self.assertEqual(recipient_guard.event_url(f"{EVENT}/move/"), EVENT)
        self.assertEqual(recipient_guard.event_url(f"{EVENT}?sendUpdates=none"), EVENT)
        self.assertEqual(recipient_guard.event_url(f"{EVENT}/somethingElse"), f"{EVENT}/somethingElse")

    def test_an_event_called_move_is_still_the_event(self):
        # A caller types whatever event id it likes, so an event literally named "move" is a shape
        # that exists. Reading the trailing word as the action would fetch the list endpoint
        # instead, and a list payload has no organizer and no attendees to check against.
        self.assertEqual(recipient_guard.event_url(f"{EVENTS}/move"), f"{EVENTS}/move")
        self.assertEqual(recipient_guard.event_url(f"{EVENTS}/move?sendUpdates=all"), f"{EVENTS}/move")


class RecordingHttp(HttpMockSequence):
    """The canned transport, keeping the requests it answered.

    googleapiclient's mock pops responses in order and never looks at the URI, so a guard reading
    the wrong URL still sees the payload it wanted and passes. Recording the requests is the only
    way a test can say *which* URL the guard read.
    """

    def __init__(self, responses):
        super().__init__(responses)
        self.uris = []

    def request(self, uri, *args, **kwargs):
        # google_auth_httplib2 passes the method positionally; a default keeps the record honest.
        self.uris.append((args[0] if args else kwargs.get("method", "GET"), uri))
        return super().request(uri, *args, **kwargs)


class InstalledTest(unittest.TestCase):
    """Through the real client stack: discovery client -> AuthorizedHttp -> guard."""

    def setUp(self):
        self.original = google_auth_httplib2.AuthorizedHttp.request
        self.addCleanup(setattr, google_auth_httplib2.AuthorizedHttp, "request", self.original)
        self.assertTrue(recipient_guard.install(["friend@example.com"], own="me@example.net"))

    def service(self, name, version, responses):
        http = google_auth_httplib2.AuthorizedHttp(
            Credentials(token="t"), http=RecordingHttp(responses)
        )
        return build(name, version, http=http, static_discovery=True), http.http

    def test_send_to_unlisted_raises_and_reaches_nothing(self):
        gmail, transport = self.service("gmail", "v1", [])
        raw = base64.urlsafe_b64encode(mail(["To: x@evil.test"]).encode()).decode()
        with self.assertRaises(UserInputError) as caught:
            gmail.users().messages().send(userId="me", body={"raw": raw}).execute()
        self.assertIn("x@evil.test", str(caught.exception))
        self.assertEqual(transport._iterable, [])

    def test_send_to_listed_goes_out(self):
        gmail, _ = self.service("gmail", "v1", [({"status": "200"}, '{"id": "m1"}')])
        raw = base64.urlsafe_b64encode(mail(["To: friend@example.com"]).encode()).decode()
        self.assertEqual(gmail.users().messages().send(userId="me", body={"raw": raw}).execute(), {"id": "m1"})

    def test_batched_write_raises(self):
        gmail, _ = self.service("gmail", "v1", [])
        batch = gmail.new_batch_http_request()
        batch.add(gmail.users().messages().modify(userId="me", id="m1", body={"addLabelIds": ["X"]}))
        with self.assertRaises(UserInputError):
            batch.execute()

    def test_calendar_patch_fetches_then_refuses(self):
        existing = json.dumps(event(["me@example.net", "boss@corp.test"]))
        calendar, _ = self.service("calendar", "v3", [({"status": "200"}, existing)])
        request = calendar.events().patch(calendarId="primary", eventId="ev1", body={"summary": "x"}, sendUpdates="all")
        with self.assertRaises(UserInputError) as caught:
            request.execute()
        self.assertIn("boss@corp.test", str(caught.exception))

    def test_event_move_fetches_the_event_then_moves(self):
        existing = json.dumps(event(["me@example.net", "boss@corp.test"]))
        calendar, transport = self.service(
            "calendar",
            "v3",
            [({"status": "200"}, existing), ({"status": "200"}, '{"id": "ev1"}')],
        )
        moved = (
            calendar.events()
            .move(
                calendarId="primary",
                eventId="ev1",
                destination="other@group.calendar.google.com",
                sendUpdates="none",
            )
            .execute()
        )
        self.assertEqual(moved, {"id": "ev1"})
        self.assertEqual(transport.uris[0], ("GET", EVENT))
        self.assertEqual(transport.uris[1][0], "POST")
        self.assertEqual(transport._iterable, [])

    def test_event_move_notifying_unlisted_raises_after_reading_the_event(self):
        existing = json.dumps(event(["me@example.net", "boss@corp.test"]))
        calendar, transport = self.service("calendar", "v3", [({"status": "200"}, existing)])
        with self.assertRaises(UserInputError) as caught:
            calendar.events().move(
                calendarId="primary", eventId="ev1", destination="other@group", sendUpdates="all"
            ).execute()
        self.assertIn("boss@corp.test", str(caught.exception))
        self.assertEqual(transport._iterable, [])

    def test_an_event_called_move_is_read_as_the_event(self):
        # The URL helper's mistake would be a fail-open, so prove it end to end: patching an event
        # whose id is "move" reads that event, sees the off-list attendee it would notify, and refuses.
        existing = json.dumps(event(["me@example.net", "boss@corp.test"]))
        calendar, transport = self.service("calendar", "v3", [({"status": "200"}, existing)])
        with self.assertRaises(UserInputError) as caught:
            calendar.events().patch(
                calendarId="primary", eventId="move", body={"summary": "x"}, sendUpdates="all"
            ).execute()
        self.assertIn("boss@corp.test", str(caught.exception))
        self.assertEqual(transport.uris[0], ("GET", f"{EVENTS}/move"))
        self.assertEqual(transport._iterable, [])

    def test_empty_list_installs_nothing(self):
        self.assertFalse(recipient_guard.install([], own="me@example.net"))


class LaunchTest(unittest.TestCase):
    def test_env_is_required_and_strict(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(ValueError):
                launch.allowed_from_env()
        for bad in ("{}", '"a@b.c"', "[1]", "not json"):
            with mock.patch.dict(os.environ, {"LETTUCE_ALLOWED_RECIPIENTS": bad}):
                with self.assertRaises(ValueError):
                    launch.allowed_from_env()
        with mock.patch.dict(os.environ, {"LETTUCE_ALLOWED_RECIPIENTS": '["a@b.c"]'}):
            self.assertEqual(launch.allowed_from_env(), ["a@b.c"])


class SupervisorTest(unittest.TestCase):
    policy = {
        "enabled": True,
        "email": "me@example.net",
        "permissions": ["gmail:send"],
        "clientId": "id",
        "clientSecret": "secret",
    }

    def read(self, extra):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump({**self.policy, **extra}, handle)
        self.addCleanup(os.unlink, handle.name)
        with mock.patch.object(supervisor, "POLICY", handle.name):
            return supervisor.read_policy()

    def test_server_side_file_paths_are_refused(self):
        # Load-bearing twice over: an agent mailing itself /creds, and (since 2.9.0) a contact
        # photo read off the sidecar's disk. The recorded fixtures are recorded with this same
        # flag, which is why nothing in them advertises a server-side path.
        self.assertEqual(
            supervisor.environment_for(self.read({}))["WORKSPACE_MCP_DISABLE_LOCAL_FILES"], "true"
        )

    def test_list_reaches_the_launcher(self):
        policy = self.read({"allowedRecipients": ["friend@example.com"]})
        self.assertEqual(json.loads(supervisor.environment_for(policy)["LETTUCE_ALLOWED_RECIPIENTS"]), ["friend@example.com"])
        self.assertEqual(supervisor.command_for(policy)[1], supervisor.LAUNCHER)

    def test_absent_list_means_none(self):
        self.assertEqual(self.read({})["allowedRecipients"], [])

    def test_malformed_list_serves_nothing(self):
        self.assertIsNone(self.read({"allowedRecipients": "friend@example.com"}))
        self.assertIsNone(self.read({"allowedRecipients": [1]}))


if __name__ == "__main__":
    unittest.main()
