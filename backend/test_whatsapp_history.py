import base64
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch

with patch("zoneinfo.ZoneInfo", return_value=timezone.utc):
    import api_whatsapp


class WhatsappHistoryTests(unittest.IsolatedAsyncioTestCase):
    @patch("api_whatsapp.requests.post")
    async def test_fetches_a_paginated_evolution_message_window(self, post):
        response = Mock()
        response.ok = True
        response.json.return_value = {
            "messages": {
                "pages": 3,
                "records": [{"key": {"id": "message-1"}}],
            }
        }
        post.return_value = response
        since = datetime(2026, 11, 1, tzinfo=timezone.utc)
        through = datetime(2026, 11, 2, tzinfo=timezone.utc)

        records, pages = await api_whatsapp._fetch_evolution_message_page(
            "http://evolution:8080",
            "secret",
            "support",
            since,
            through,
            page=2,
            page_size=100,
        )

        self.assertEqual(records, [{"key": {"id": "message-1"}}])
        self.assertEqual(pages, 3)
        self.assertEqual(post.call_args.args[0], "http://evolution:8080/chat/findMessages/support")
        self.assertEqual(post.call_args.kwargs["headers"]["apikey"], "secret")
        self.assertEqual(post.call_args.kwargs["json"]["page"], 2)
        self.assertEqual(post.call_args.kwargs["json"]["offset"], 100)
        self.assertEqual(
            post.call_args.kwargs["json"]["where"]["messageTimestamp"],
            {"gte": since.isoformat(), "lte": through.isoformat()},
        )

    def test_parses_evolution_epoch_timestamps_as_utc(self):
        self.assertEqual(
            api_whatsapp._whatsapp_message_datetime("1793577600"),
            datetime(2026, 11, 2, tzinfo=timezone.utc),
        )

    def test_media_download_fallback_runs_when_primary_times_out(self):
        image_bytes = b"\xff\xd8\xfftest-image"
        fallback_response = Mock(ok=True, content=b'{"base64":"image"}')
        fallback_response.json.return_value = {"base64": base64.b64encode(image_bytes).decode("ascii")}

        with tempfile.TemporaryDirectory() as media_dir:
            with (
                patch.object(api_whatsapp, "_BASE_DIR", media_dir),
                patch.object(api_whatsapp, "get_evolution_api_endpoints", return_value=("http://evolution:8080", "token", "support")),
                patch(
                    "api_whatsapp.requests.post",
                    side_effect=[api_whatsapp.requests.Timeout("media endpoint timed out"), fallback_response],
                ) as post,
            ):
                saved_message = api_whatsapp._save_incoming_media(
                    {"imageMessage": {"mimetype": "image/jpeg", "fileName": "photo.jpg"}},
                    {"id": "message-123"},
                    "support",
                    "image",
                )

        media = json.loads(saved_message)
        self.assertEqual(media["type"], "image")
        self.assertEqual(media["url"], "/uploads/whatsapp_media/message-123.jpg")
        self.assertEqual(post.call_count, 2)
        self.assertIn("/chat/downloadMediaMessage/support", post.call_args.args[0])
        self.assertEqual(
            (Path(media_dir) / "public_html" / "uploads" / "whatsapp_media" / "message-123.jpg").read_bytes(),
            image_bytes,
        )


if __name__ == "__main__":
    unittest.main()
