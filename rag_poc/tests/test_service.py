from __future__ import annotations

import http.client
import json
import threading
import unittest

from rag_poc.service import MAX_BODY_BYTES, ServiceRequestError, create_server, validate_service_search


class FakeBackend:
    def __init__(self) -> None:
        self.embedding_ready = True
        self.embedding_device = "cpu"
        self.embedding_reason = None
        self.calls: list[dict] = []

    def health(self) -> dict:
        return {
            "status": "ok",
            "ready": True,
            "generation_id": "gen-test",
            "embedding_ready": True,
        }

    def search(self, payload: dict) -> dict:
        self.calls.append(payload)
        return {
            "status": "no_evidence",
            "query": payload["query"],
            "results": [],
            "generation_id": "gen-test",
            "timing_ms": {"total_ms": 0.1},
        }


class ServiceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.backend = FakeBackend()
        self.server = create_server("127.0.0.1", 0, "secret-token", self.backend)  # type: ignore[arg-type]
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.02},
            daemon=True,
        )
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict]:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            return response.status, payload
        finally:
            connection.close()

    def test_search_requires_token_valid_json_and_bounded_body(self) -> None:
        status, _ = self._request("POST", "/search", b'{"query":"apple"}', {"Content-Type": "application/json"})
        self.assertEqual(status, 401)
        self.assertEqual(self.backend.calls, [])
        headers = {
            "Content-Type": "application/json",
            "X-Yaya-Knowledge-Token": "secret-token",
        }
        status, payload = self._request("POST", "/search", b'{"query":"  apple   pie  ","top_k":3}', headers)
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "no_evidence")
        self.assertEqual(self.backend.calls[-1]["query"], "apple pie")
        self.assertEqual(self.backend.calls[-1]["top_k"], 3)
        status, _ = self._request("POST", "/search", b"not-json", headers)
        self.assertEqual(status, 400)
        status, _ = self._request("POST", "/search", b'{"query":"apple"}', {"Content-Type": "text/plain", "X-Yaya-Knowledge-Token": "secret-token"})
        self.assertEqual(status, 415)
        status, _ = self._request("POST", "/search", b"{}", {**headers, "Content-Length": str(MAX_BODY_BYTES + 1)})
        self.assertEqual(status, 413)
        status, _ = self._request("POST", "/search", b'{"query":"apple","top_k":99}', headers)
        self.assertEqual(status, 400)

    def test_health_and_unknown_routes(self) -> None:
        status, payload = self._request("GET", "/health", headers={"X-Yaya-Knowledge-Token": "secret-token"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["generation_id"], "gen-test")
        status, _ = self._request("GET", "/health")
        self.assertEqual(status, 401)
        status, _ = self._request("GET", "/docs")
        self.assertEqual(status, 404)
        status, _ = self._request("POST", "/other", b"{}", {"Content-Type": "application/json", "X-Yaya-Knowledge-Token": "secret-token"})
        self.assertEqual(status, 404)

    def test_service_payload_validator_rejects_extra_fields(self) -> None:
        with self.assertRaises(ServiceRequestError):
            validate_service_search({"query": "apple", "secret": True})
        with self.assertRaises(ServiceRequestError):
            validate_service_search({"query": "apple", "top_k": True})
        with self.assertRaises(ValueError):
            create_server("0.0.0.0", 1, "token", self.backend)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            create_server("127.0.0.1", 1, "", self.backend)  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
