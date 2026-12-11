import os
import unittest
from unittest.mock import Mock, patch

from deploy.catalog_fixture import ADMIN, CatalogClient, FixtureError, fixture_titles, local_service, percentile, seed_catalog


class CatalogFixtureTests(unittest.TestCase):
    def test_curated_titles_are_the_first_four_of_the_500_title_fixture(self):
        full = list(fixture_titles(500))
        self.assertEqual(list(fixture_titles(4)), full[:4])
        self.assertEqual(len({title["slug"] for title, _ in full}), 500)
        for title, aliases in full:
            self.assertEqual((title["contentType"], title["status"]), ("MOVIE", "PUBLISHED"))
            self.assertIn("ja-Latn", {alias["locale"] for alias in aliases})
            self.assertTrue(any(ord(letter) > 127 for letter in title["title"]))

    def test_missing_aliases_resume_without_replacing_other_catalog_data(self):
        (body, aliases), *_ = fixture_titles(4)
        existing = dict(body, id="fixture-id", episodeCount=1)
        unrelated = {"id": "extra", "name": "Extra", "locale": None, "kind": "OTHER"}
        client = Mock()
        client.request.side_effect = [
            {"items": [existing], "page": {"totalPages": 1}},
            [unrelated, aliases[0]],
            [],
        ]

        self.assertEqual(seed_catalog(client, 1),
                         {"requested_titles": 1, "created_titles": 0, "updated_alias_sets": 1})
        client.request.assert_called_with("PUT", f"{ADMIN}/fixture-id/aliases", {
            "aliases": [{key: unrelated[key] for key in ("name", "locale", "kind")}, *aliases],
        })

    def test_rerun_never_writes_an_existing_complete_title(self):
        (body, aliases), *_ = fixture_titles(4)
        client = Mock()
        client.request.side_effect = [
            {"items": [dict(body, id="fixture-id", episodeCount=1)], "page": {"totalPages": 1}},
            aliases,
        ]
        self.assertEqual(seed_catalog(client, 1)["updated_alias_sets"], 0)
        self.assertEqual([call.args[0] for call in client.request.call_args_list], ["GET", "GET"])

    def test_conflicting_slug_fails_without_writing(self):
        (body, _), *_ = fixture_titles(4)
        client = Mock()
        client.request.return_value = {
            "items": [dict(body, title="A developer's title")], "page": {"totalPages": 1},
        }
        with self.assertRaisesRegex(FixtureError, "Fixture slug conflict"):
            seed_catalog(client, 1)
        client.request.assert_called_once()

    def test_client_only_accepts_loopback_origins(self):
        for url in ("https://localhost:8080", "http://remote.example.test", "http://127.0.0.1/path",
                    "http://127.0.0.1@remote.example.test", "http://localhost?q=fixture"):
            with self.subTest(url=url), self.assertRaises(FixtureError):
                CatalogClient(url)
        self.assertEqual(CatalogClient("http://127.0.0.1:18087").port, 18087)

    def test_nearest_rank_percentiles(self):
        samples = list(range(100, 0, -1))
        self.assertEqual([percentile(samples, p) for p in (50, 95, 99)], [50, 95, 99])

    def test_explicit_remote_context_takes_precedence_over_a_local_host(self):
        with patch.dict(os.environ, {"DOCKER_CONTEXT": "remote", "DOCKER_HOST": "unix:///var/run/docker.sock"},
                        clear=True), patch("deploy.catalog_fixture.docker", return_value="ssh://fixture.test") as docker:
            with self.assertRaisesRegex(FixtureError, "local Docker daemon"):
                local_service("vod-sr4-test", "backend")
        self.assertEqual(docker.call_count, 1)

    def test_refuses_a_service_from_a_production_overlay(self):
        with patch.dict(os.environ, {"DOCKER_HOST": "unix:///var/run/docker.sock"}, clear=True), patch(
            "deploy.catalog_fixture.docker",
            side_effect=["fixture-id", "/repo/deploy/docker-compose.yml,/repo/deploy/docker-compose.prod.yml"],
        ):
            with self.assertRaisesRegex(FixtureError, "development Compose file alone"):
                local_service("vod-sr4-test", "backend")


if __name__ == "__main__":
    unittest.main()
