"""GitHub service, config storage, and tool surface tests.

Run: python3 tests/test_github.py
"""
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import github_service

CONFIG = {"token": "ghp_test", "username": "alander"}

REPO = {
    "id": 1,
    "full_name": "github/linguist",
    "name": "linguist",
    "owner": {"login": "github"},
    "description": "Language detection",
    "html_url": "https://github.com/github/linguist",
    "default_branch": "main",
    "language": "Ruby",
    "stargazers_count": 12,
    "forks_count": 3,
    "watchers_count": 12,
    "open_issues_count": 4,
    "topics": ["ruby", "linguist"],
    "private": False,
    "fork": False,
    "archived": False,
    "license": {"spdx_id": "MIT"},
    "created_at": "2020-01-01T00:00:00Z",
    "updated_at": "2026-01-01T00:00:00Z",
    "pushed_at": "2026-01-02T00:00:00Z",
}

ISSUE = {
    "id": 10,
    "number": 7,
    "title": "Bug",
    "body": "It breaks",
    "state": "open",
    "html_url": "https://github.com/github/linguist/issues/7",
    "user": {"login": "alice"},
    "assignees": [{"login": "bob"}],
    "labels": [{"name": "bug"}],
    "comments": 1,
    "created_at": "2026-01-01T00:00:00Z",
    "updated_at": "2026-01-02T00:00:00Z",
}

PULL = {
    "id": 20,
    "number": 3,
    "title": "Fix bug",
    "body": "Closes #7",
    "state": "open",
    "html_url": "https://github.com/github/linguist/pull/3",
    "user": {"login": "alice"},
    "draft": False,
    "merged": False,
    "head": {"ref": "fix-bug", "sha": "abc", "repo": {"full_name": "alice/linguist"}},
    "base": {"ref": "main", "sha": "def"},
    "commits": 2,
    "additions": 10,
    "deletions": 2,
    "changed_files": 1,
    "created_at": "2026-01-03T00:00:00Z",
    "updated_at": "2026-01-03T00:00:00Z",
}


class GitHubServiceTests(unittest.TestCase):
    def test_has_token_and_clean_repo(self):
        self.assertFalse(github_service.has_token({}))
        self.assertTrue(github_service.has_token(CONFIG))
        self.assertEqual(github_service._clean_repo("github/linguist"), "github/linguist")
        self.assertEqual(github_service._clean_repo("https://github.com/github/linguist.git"), "github/linguist")
        with self.assertRaises(github_service.GitHubError):
            github_service._clean_repo("nonsense")
        with self.assertRaises(github_service.GitHubError):
            github_service._require_token({})

    def test_normalize_repo_issue_and_pull(self):
        repo = github_service.normalize_repo(REPO)
        self.assertEqual(repo["fullName"], "github/linguist")
        self.assertEqual(repo["stars"], 12)
        self.assertEqual(repo["topics"], ["ruby", "linguist"])

        issue = github_service.normalize_issue(ISSUE, "github/linguist")
        self.assertEqual(issue["number"], 7)
        self.assertEqual(issue["labels"], ["bug"])
        self.assertFalse(issue["isPullRequest"])
        self.assertEqual(issue["assignees"], ["bob"])

        pull = github_service.normalize_pull(PULL)
        self.assertEqual(pull["headRef"], "fix-bug")
        self.assertEqual(pull["baseRef"], "main")
        self.assertEqual(pull["changedFiles"], 1)

    def test_search_repos_and_get_repo(self):
        with mock.patch.object(
            github_service, "_request",
            return_value={"total_count": 1, "items": [REPO]},
        ) as request:
            result = github_service.search_repos(CONFIG, "linguist", limit=5)
            self.assertEqual(result["total"], 1)
            self.assertEqual(result["repos"][0]["fullName"], "github/linguist")
            self.assertEqual(request.call_args.args[2], "search/repositories")

        with mock.patch.object(github_service, "_request", return_value=REPO):
            result = github_service.get_repo(CONFIG, "github/linguist")
            self.assertEqual(result["repo"]["name"], "linguist")
            self.assertEqual(result["fullName"], "github/linguist")

    def test_issues_prs_and_file(self):
        with mock.patch.object(github_service, "_request", return_value=[ISSUE, PULL]):
            result = github_service.list_issues(CONFIG, "github/linguist")
            self.assertEqual(len(result["issues"]), 2)
            self.assertTrue(result["issues"][1]["isPullRequest"])

        with mock.patch.object(github_service, "_request", side_effect=[ISSUE, [ISSUE]]):
            result = github_service.get_issue(CONFIG, "github/linguist", 7)
            self.assertEqual(result["issue"]["title"], "Bug")
            self.assertEqual(len(result["comments"]), 1)

        with mock.patch.object(github_service, "_request", return_value=[PULL]):
            result = github_service.list_pull_requests(CONFIG, "github/linguist")
            self.assertEqual(result["pullRequests"][0]["number"], 3)

        with mock.patch.object(github_service, "_request", side_effect=[PULL, [{"filename": "a.py", "status": "modified", "additions": 1, "deletions": 0, "changes": 1}]]):
            result = github_service.get_pull_request(CONFIG, "github/linguist", 3)
            self.assertEqual(result["files"][0]["filename"], "a.py")

        with mock.patch.object(github_service, "_request", return_value={
            "name": "app.py", "path": "src/app.py", "sha": "sha1", "size": 5,
            "encoding": "base64", "content": "cHJpbnQoMSk=\n",
            "html_url": "https://example.test",
        }):
            result = github_service.get_file(CONFIG, "github/linguist", "src/app.py")
            self.assertEqual(result["content"], "print(1)")

    def test_create_and_update_writes(self):
        with mock.patch.object(github_service, "_request", return_value=ISSUE) as request:
            result = github_service.create_issue(CONFIG, "github/linguist", "Bug", body="Help", labels=["bug"])
            self.assertTrue(result["created"])
            self.assertEqual(request.call_args.args[1], "POST")
            self.assertEqual(request.call_args.kwargs["json_body"]["title"], "Bug")

        with mock.patch.object(github_service, "_request", return_value={"id": 1, "body": "Hi", "user": {"login": "alander"}}) as request:
            result = github_service.create_issue_comment(CONFIG, "github/linguist", 7, "Hi")
            self.assertTrue(result["created"])
            self.assertEqual(result["comment"]["body"], "Hi")
            self.assertEqual(request.call_args.args[2], "repos/github/linguist/issues/7/comments")

        with mock.patch.object(github_service, "_request", return_value=PULL) as request:
            result = github_service.create_pull_request(
                CONFIG, "github/linguist", "Fix bug", "fix-bug", "main", body="Closes #7",
            )
            self.assertTrue(result["created"])
            self.assertEqual(request.call_args.kwargs["json_body"]["head"], "fix-bug")

        with mock.patch.object(github_service, "_request", return_value=ISSUE) as request:
            result = github_service.update_issue(CONFIG, "github/linguist", 7, state="closed")
            self.assertTrue(result["updated"])
            self.assertEqual(request.call_args.kwargs["json_body"]["state"], "closed")

        with self.assertRaises(github_service.GitHubError):
            github_service.update_issue(CONFIG, "github/linguist", 7)

    def test_validation_errors(self):
        with self.assertRaises(github_service.GitHubError):
            github_service.create_issue(CONFIG, "github/linguist", "")
        with self.assertRaises(github_service.GitHubError):
            github_service.create_pull_request(CONFIG, "github/linguist", "t", "bad branch!", "main")
        with self.assertRaises(github_service.GitHubError):
            github_service.get_file(CONFIG, "github/linguist", "../secrets")

    def test_actionable_http_errors(self):
        import io
        import urllib.error

        def raise_http(code, payload):
            def _side_effect(*_args, **_kwargs):
                body = json.dumps(payload).encode()
                raise urllib.error.HTTPError(
                    "https://api.github.com/repos/github/linguist", code, "err",
                    {}, io.BytesIO(body),
                )
            return _side_effect

        with mock.patch.object(
            github_service.urlrequest, "urlopen",
            side_effect=raise_http(401, {"message": "Bad credentials"}),
        ):
            with self.assertRaises(github_service.GitHubError) as ctx:
                github_service.get_repo(CONFIG, "github/linguist")
            self.assertIn("token", str(ctx.exception).lower())

        with mock.patch.object(
            github_service.urlrequest, "urlopen",
            side_effect=raise_http(404, {"message": "Not Found"}),
        ):
            with self.assertRaises(github_service.GitHubError) as ctx:
                github_service.get_repo(CONFIG, "github/linguist")
            self.assertIn("404", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
