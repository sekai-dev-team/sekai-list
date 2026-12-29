from unittest import TestCase

from fastapi.testclient import TestClient

from app.main import app


class HealthTest(TestCase):
    def test_healthz(self) -> None:
        with TestClient(app) as client:
            response = client.get("/healthz")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
