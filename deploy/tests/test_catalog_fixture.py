from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from io import StringIO
import json
import os
import unittest
from unittest.mock import Mock, patch

from deploy.catalog_fixture import (
    ADMIN_GENRES_PATH, ADMIN_TITLES_PATH, CURATED, CatalogClient, FixtureError, fixture_titles, local_service, main,
    measure, percentile, seed_catalog,
)


class CatalogFixtureTests(unittest.TestCase):
    def test_curated_titles_are_the_first_four_of_the_500_title_fixture(self):
        full = list(fixture_titles(500))
        self.assertEqual(list(fixture_titles(4)), full[:4])
        self.assertEqual(len({title["slug"] for title, _, _ in full}), 500)
        genres = {entry.genre for entry in CURATED}
        for title, aliases, genre in full:
            self.assertEqual((title["contentType"], title["status"]), ("TV_SEASON", "PUBLISHED"))
            self.assertIn("ja-Latn", {alias["locale"] for alias in aliases})
            self.assertTrue(any(ord(letter) > 127 for letter in title["title"]))
            self.assertNotIn("genres", title)
            self.assertIn(genre, genres)

    def test_new_and_interrupted_seasons_get_one_private_episode(self):
        (body, aliases, genre), *_ = fixture_titles(4)
        shell = dict(body, id="season", episodeCount=0, status="DRAFT", version="0")
        for existing in ([], [shell]):
            client = Mock()
            client.request.side_effect = [
                {"items": existing, "page": {"totalPages": 1}},
                *([] if existing else [[], {"id": "new-genre"}, shell]),
                {"page": {"totalElements": 0}, "orderVersion": "9007199254740993"},
                {"status": "DRAFT"},
                {"titleId": "season", "titleStatus": "DRAFT", "titleVersion": "0", "orderVersion": "9007199254740994",
                 "type": "TV_SEASON", "episodes": [], "reasons": [], "publicationSnapshot": "a"*64},
                {"id": "season", "status": "PUBLISHED"}, aliases,
            ]
            self.assertEqual(seed_catalog(client, 1)["created_titles"], int(not existing))
            if not existing:
                client.request.assert_any_call("POST", ADMIN_GENRES_PATH, {"name": genre}, expected=201)
                client.request.assert_any_call("POST", ADMIN_TITLES_PATH, dict(body, status="DRAFT", genreIds=["new-genre"]),
                                               expected=201)
            client.request.assert_any_call("POST", f"{ADMIN_TITLES_PATH}/season/episodes",
                                           {"name": "Fixture", "status": "DRAFT",
                                            "expectedOrderVersion": "9007199254740993"}, expected=201)

    def test_existing_genre_is_reused_by_id_without_an_implicit_create(self):
        (body, aliases, genre), *_ = fixture_titles(4)
        client = Mock()
        client.request.side_effect = [
            {"items": [], "page": {"totalPages": 1}},
            [{"id": "existing-genre", "name": genre}],
            dict(body, id="fixture-id", episodeCount=1, version="1", status="DRAFT"),
            {"titleId": "fixture-id", "titleStatus": "DRAFT", "titleVersion": "1", "orderVersion": "2",
             "type": "TV_SEASON", "episodes": [], "reasons": [], "publicationSnapshot": "e"*64},
            {"id": "fixture-id", "status": "PUBLISHED"}, aliases,
        ]
        self.assertEqual(seed_catalog(client, 1)["created_titles"], 1)
        client.request.assert_any_call("POST", ADMIN_TITLES_PATH, dict(body, status="DRAFT", genreIds=["existing-genre"]),
                                       expected=201)
        self.assertEqual([call.args[0] for call in client.request.call_args_list], ["GET", "GET", "POST", "GET", "POST", "GET"])

    def test_concurrent_append_stops_seed_before_a_duplicate_episode(self):
        (body, _, _), *_ = fixture_titles(4)
        client = Mock()
        client.request.side_effect = [
            {"items": [dict(body, id="fixture-id", episodeCount=0)], "page": {"totalPages": 1}},
            {"page": {"totalElements": 1}, "orderVersion": "1"},
        ]
        with self.assertRaisesRegex(FixtureError, "changed during seed"):
            seed_catalog(client, 1)
        self.assertEqual([call.args[0] for call in client.request.call_args_list], ["GET", "GET"])

    def test_legacy_movie_is_preserved(self):
        (body, aliases, _), *_ = fixture_titles(4)
        movie = dict(body, contentType="MOVIE", id="movie", episodeCount=1)
        client = Mock()
        client.request.side_effect = [{"items": [movie], "page": {"totalPages": 1}}, aliases]
        seed_catalog(client, 1)
        self.assertEqual([call.args[0] for call in client.request.call_args_list], ["GET", "GET"])

    def test_missing_aliases_resume_without_replacing_other_catalog_data(self):
        (body, aliases, _), *_ = fixture_titles(4)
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
        client.request.assert_called_with("PUT", f"{ADMIN_TITLES_PATH}/fixture-id/aliases", {
            "aliases": [{key: unrelated[key] for key in ("name", "locale", "kind")}, *aliases],
        })

    def test_rerun_never_writes_an_existing_complete_title(self):
        (body, aliases, _), *_ = fixture_titles(4)
        client = Mock()
        client.request.side_effect = [
            {"items": [dict(body, id="fixture-id", episodeCount=1)], "page": {"totalPages": 1}},
            aliases,
        ]
        self.assertEqual(seed_catalog(client, 1)["updated_alias_sets"], 0)
        self.assertEqual([call.args[0] for call in client.request.call_args_list], ["GET", "GET"])

    def test_conflicting_slug_fails_without_writing(self):
        (body, _, _), *_ = fixture_titles(4)
        client = Mock()
        client.request.return_value = {
            "items": [dict(body, title="A developer's title")], "page": {"totalPages": 1},
        }
        with self.assertRaisesRegex(FixtureError, "Fixture slug conflict"):
            seed_catalog(client, 1)
        client.request.assert_called_once()

    def test_client_only_accepts_loopback_origins(self):
        for url in ("https://localhost:8080", "http://remote.example.test", "http://127.0.0.1/path",
                    "http://fixture@127.0.0.1", "http://@localhost", "http://localhost?q=fixture"):
            with self.subTest(url=url), self.assertRaises(FixtureError):
                CatalogClient(url)
        self.assertEqual(CatalogClient("http://127.0.0.1:18087").port, 18087)

    def test_localhost_connects_to_ipv4_and_keeps_the_auth_origin(self):
        client = CatalogClient("http://localhost:18087")
        with patch("deploy.catalog_fixture.HTTPConnection") as connect:
            response = connect.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b"{}"
            client.request("POST", "/api/v1/auth/login", {})
        connect.assert_called_once_with("127.0.0.1", 18087, timeout=10)
        self.assertEqual(connect.return_value.request.call_args.kwargs["headers"]["Origin"],
                         "http://localhost:18087")

    def test_refuses_a_matching_title_without_the_movie_episode(self):
        (body, _, _), *_ = fixture_titles(4)
        client = Mock()
        client.request.return_value = {
            "items": [dict(body, contentType="MOVIE", episodeCount=0)], "page": {"totalPages": 1},
        }
        with self.assertRaisesRegex(FixtureError, "must have the one episode"):
            seed_catalog(client, 1)
        client.request.assert_called_once()

    def test_measure_rejects_regular_project_before_inspecting_or_restarting_it(self):
        client = Mock()
        with patch("deploy.catalog_fixture.docker") as docker:
            with self.assertRaisesRegex(FixtureError, "disposable vod-sr4"):
                measure(client, "vod-platform", "", "", 1, 1)
        docker.assert_not_called()
        client.request.assert_not_called()

    def test_measure_rejects_an_edge_binding_from_another_stack_before_restart(self):
        client = Mock(port=18087)
        with patch("deploy.catalog_fixture.local_service", return_value="nginx") as service, patch(
            "deploy.catalog_fixture.docker", return_value="127.0.0.1:18088",
        ) as docker:
            with self.assertRaisesRegex(FixtureError, "selected project's loopback edge"):
                measure(client, "vod-sr4-test", "", "", 1, 1)
        service.assert_called_once_with("vod-sr4-test", "nginx")
        docker.assert_called_once_with("port", "nginx", "80/tcp")
        client.request.assert_not_called()

    def test_measure_prints_ordered_samples_and_uses_max_for_small_sample_sizes(self):
        client = Mock(port=18087, origin="http://localhost:18087", last_ms=12.345)
        with patch("deploy.catalog_fixture.local_service", side_effect=["nginx", "backend"]), patch(
            "deploy.catalog_fixture.docker", return_value="127.0.0.1:18087",
        ), patch("deploy.catalog_fixture.wait_for_backend"), patch(
            "deploy.catalog_fixture.probe",
        ), redirect_stdout(StringIO()) as output:
            measure(client, "vod-sr4-test", "", "", 2, 1)
        rows = [json.loads(line) for line in output.getvalue().splitlines()]
        cold = [row for row in rows if row["type"] == "sample" and row["mode"] == "cold"]
        self.assertEqual([(row["trial"], row["endpoint"]) for row in cold],
                         [(trial, name) for trial in (1, 2) for name in ("list", "search", "suggestions")])
        self.assertTrue(all(row["elapsed_ms"] == 12.345 for row in cold))
        self.assertTrue(all(datetime.fromisoformat(row["started_at_utc"]).tzinfo == timezone.utc for row in cold))
        summaries = [row for row in rows if row["type"] == "summary"]
        self.assertEqual(len(summaries), 6)
        self.assertTrue(all("max_ms" in row and "p95_ms" not in row and "p99_ms" not in row for row in summaries))

    def test_measure_only_restarts_for_selected_endpoints_and_polls_health_without_auth(self):
        client = Mock(port=18087, origin="http://localhost:18087", last_ms=12.345, token="viewer")
        with patch("deploy.catalog_fixture.local_service", side_effect=["nginx", "backend"]), patch(
            "deploy.catalog_fixture.docker", return_value="127.0.0.1:18087",
        ) as docker, patch("deploy.catalog_fixture.wait_for_backend") as health, patch(
            "deploy.catalog_fixture.probe",
        ), redirect_stdout(StringIO()) as output:
            measure(client, "vod-sr4-test", "", "", 2, 1, endpoints=("list", "search"))
        docker_restarts = [call.args for call in docker.call_args_list if call.args[0] == "restart"]
        self.assertEqual(docker_restarts, [("restart", "backend")] * 4)
        self.assertEqual(health.call_count, 4)
        for (health_client,), _ in health.call_args_list:
            self.assertEqual(health_client.origin, client.origin)
            self.assertIsNone(health_client.token)
        self.assertEqual(client.token, "viewer")
        rows = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual({row["endpoint"] for row in rows}, {"list", "search"})

    def test_measure_cli_passes_repeated_endpoint_options(self):
        args = ["catalog_fixture.py", "measure", "--base-url", "http://127.0.0.1:18087",
                "--project", "vod-sr4-test", "--email", "viewer@example.test",
                "--endpoint", "list", "--endpoint", "search"]
        with patch("sys.argv", args), patch(
            "deploy.catalog_fixture.getpass", return_value="fixture-password",
        ), patch("deploy.catalog_fixture.measure") as run_measure:
            main()
        client, project, email, password, cold, warm, endpoints = run_measure.call_args.args
        self.assertEqual(client.origin, "http://127.0.0.1:18087")
        self.assertEqual((project, email, password, cold, warm, endpoints),
                         ("vod-sr4-test", "viewer@example.test", "fixture-password", 10, 100, ["list", "search"]))

    def test_measure_cli_rejects_unknown_endpoint_before_prompting(self):
        args = ["catalog_fixture.py", "measure", "--base-url", "http://127.0.0.1:18087",
                "--project", "vod-sr4-test", "--email", "viewer@example.test", "--endpoint", "unknown"]
        with patch("sys.argv", args), redirect_stderr(StringIO()) as stderr, patch(
            "deploy.catalog_fixture.getpass",
        ) as prompt, patch("deploy.catalog_fixture.measure") as run_measure, self.assertRaises(SystemExit) as failure:
            main()
        self.assertEqual(failure.exception.code, 2)
        self.assertIn("invalid choice: 'unknown'", stderr.getvalue())
        prompt.assert_not_called()
        run_measure.assert_not_called()

    def test_nearest_rank_percentiles(self):
        samples = list(range(100, 0, -1))
        self.assertEqual([percentile(samples, p) for p in (50, 95, 99)], [50, 95, 99])

    def test_explicit_remote_context_takes_precedence_over_a_local_host(self):
        environ = {"DOCKER_CONTEXT": "remote", "DOCKER_HOST": "unix:///var/run/docker.sock"}
        with patch.dict(os.environ, environ, clear=True), patch(
            "deploy.catalog_fixture.docker", return_value="ssh://fixture.test",
        ) as docker:
            with self.assertRaisesRegex(FixtureError, "local Docker daemon"):
                local_service("vod-sr4-test", "backend")
        self.assertEqual(docker.call_count, 1)

    def test_refuses_a_service_from_a_production_overlay(self):
        with patch.dict(os.environ, {"DOCKER_HOST": "unix:///var/run/docker.sock"}, clear=True), patch(
            "deploy.catalog_fixture.docker",
            side_effect=["fixture-id", "/repo/deploy/docker-compose.prod.yml,/repo/deploy/docker-compose.yml"],
        ):
            with self.assertRaisesRegex(FixtureError, "development Compose file alone"):
                local_service("vod-sr4-test", "backend")


if __name__ == "__main__":
    unittest.main()
