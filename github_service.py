"""GitHub REST integration for ALander's MCP tools.

Uses only the Python standard library. A personal access token (classic or
fine-grained) is required: reads use it for private repos and higher rate
limits, and writes (issues, comments, pull requests) cannot run without it.

Every network or validation failure becomes a concise ``GitHubError`` the app
and MCP tools can show to the human.
"""
from __future__ import annotations

import base64
import json
import re
import time
from urllib import error as urlerror, parse as urlparse, request as urlrequest

API_BASE = "https://api.github.com"
API_VERSION = "2022-11-28"
MAX_RESULTS = 50
MAX_FILE_BYTES = 200_000
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
OWNER_RE = re.compile(r"^[A-Za-z0-9_-]+$")
BRANCH_RE = re.compile(r"^[A-Za-z0-9_.\-/]+$")


class GitHubError(ValueError):
    """A user-facing GitHub failure."""


def _clean_text(value, limit=4000):
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:limit]


def _user_agent(config):
    username = str((config or {}).get("username") or "").strip()
    suffix = f" by @{username}" if username else ""
    return f"ALand/1.0 (agent app{suffix})"


def has_token(config):
    return bool(str((config or {}).get("token") or "").strip())


def _require_token(config):
    token = str((config or {}).get("token") or "").strip()
    if not token:
        raise GitHubError("Add a GitHub personal access token in GitHub settings first.")
    return token


def _clean_repo(repo):
    value = str(repo or "").strip().strip("/")
    if value.startswith("https://github.com/"):
        value = value[len("https://github.com/") :]
    if value.startswith("http://github.com/"):
        value = value[len("http://github.com/") :]
    value = value.split("?")[0].split("#")[0].removesuffix(".git").strip("/")
    if not REPO_RE.match(value):
        raise GitHubError("repo must look like owner/name (for example github/linguist).")
    return value


def _clean_owner(owner):
    value = str(owner or "").strip()
    if not OWNER_RE.match(value):
        raise GitHubError("owner must contain only letters, numbers, underscores, or hyphens.")
    return value


def _clean_branch(name, field):
    value = str(name or "").strip()
    if not value or not BRANCH_RE.match(value) or len(value) > 255:
        raise GitHubError(f"{field} must be a valid branch name.")
    return value


def _limit(value, default=25):
    try:
        number = int(value)
    except (TypeError, ValueError):
        number = default
    return max(1, min(MAX_RESULTS, number))


def _request(config, method="GET", path="", params=None, json_body=None):
    token = _require_token(config)
    url = path if str(path).startswith("http") else f"{API_BASE}/{str(path).lstrip('/')}"
    if params:
        filtered = {key: value for key, value in params.items() if value not in (None, "")}
        if filtered:
            url += ("&" if "?" in url else "?") + urlparse.urlencode(filtered)
    payload = None
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": _user_agent(config),
    }
    if json_body is not None:
        payload = json.dumps(json_body).encode()
        headers["Content-Type"] = "application/json"
    request = urlrequest.Request(url, data=payload, method=method, headers=headers)
    try:
        with urlrequest.urlopen(request, timeout=25) as response:
            raw = response.read()
            content_type = response.headers.get("Content-Type") or ""
    except urlerror.HTTPError as error:
        message = ""
        try:
            body = json.loads(error.read() or b"{}")
            message = body.get("message") or ""
            errors = body.get("errors")
            if isinstance(errors, list) and errors:
                details = []
                for item in errors[:3]:
                    if isinstance(item, dict) and item.get("message"):
                        details.append(str(item["message"]))
                    elif isinstance(item, str):
                        details.append(item)
                if details:
                    message = f"{message} ({'; '.join(details)})" if message else "; ".join(details)
        except (ValueError, TypeError):
            pass
        if error.code == 401:
            message = message or "GitHub rejected the token."
            if "token" not in message.lower() and "credential" not in message.lower():
                message = f"{message} Check the personal access token in GitHub settings."
            elif "credential" in message.lower():
                message = f"{message} Check the personal access token in GitHub settings."
        elif error.code == 403:
            message = message or "GitHub forbade this request. Check token scopes (repo, issues, pull_requests) and rate limits."
        elif error.code == 404:
            detail = message or "not found"
            message = f"GitHub returned 404 ({detail}). The repo/issue/PR may be private, missing, or the token cannot see it."
        elif error.code == 422:
            message = message or "GitHub rejected the payload. Check required fields (title, head, base, labels)."
        elif error.code == 429:
            message = message or "GitHub is rate-limiting ALand. Try again in a minute."
        else:
            message = message or f"GitHub returned HTTP {error.code}."
        raise GitHubError(message)
    except (urlerror.URLError, OSError):
        raise GitHubError("Could not reach GitHub.")
    if not raw:
        return {}
    if "json" in content_type or raw.lstrip()[:1] in (b"{", b"["):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            raise GitHubError("GitHub returned an unreadable response.")
    return {"raw": raw.decode("utf-8", errors="replace")}


def _count_text(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def normalize_user(user):
    if not isinstance(user, dict):
        return None
    return {
        "login": str(user.get("login") or ""),
        "id": user.get("id"),
        "avatarUrl": str(user.get("avatar_url") or ""),
        "htmlUrl": str(user.get("html_url") or ""),
        "type": str(user.get("type") or ""),
    }


def normalize_repo(repo):
    if not isinstance(repo, dict):
        return None
    owner = repo.get("owner") if isinstance(repo.get("owner"), dict) else {}
    return {
        "id": repo.get("id"),
        "fullName": str(repo.get("full_name") or ""),
        "name": str(repo.get("name") or ""),
        "owner": str(owner.get("login") or ""),
        "description": _clean_text(repo.get("description"), 400),
        "htmlUrl": str(repo.get("html_url") or ""),
        "defaultBranch": str(repo.get("default_branch") or "main"),
        "language": str(repo.get("language") or ""),
        "stars": _count_text(repo.get("stargazers_count")),
        "forks": _count_text(repo.get("forks_count")),
        "watchers": _count_text(repo.get("watchers_count")),
        "openIssues": _count_text(repo.get("open_issues_count")),
        "topics": [str(topic) for topic in (repo.get("topics") or [])[:12] if isinstance(topic, str)],
        "private": bool(repo.get("private")),
        "fork": bool(repo.get("fork")),
        "archived": bool(repo.get("archived")),
        "license": (repo.get("license") or {}).get("spdx_id") if isinstance(repo.get("license"), dict) else "",
        "createdAt": repo.get("created_at"),
        "updatedAt": repo.get("updated_at"),
        "pushedAt": repo.get("pushed_at"),
    }


def normalize_issue(issue, repo=""):
    if not isinstance(issue, dict):
        return None
    labels = []
    for label in issue.get("labels") or []:
        if isinstance(label, dict) and label.get("name"):
            labels.append(str(label["name"]))
        elif isinstance(label, str):
            labels.append(label)
    pull_request = issue.get("pull_request")
    head = issue.get("head") if isinstance(issue.get("head"), dict) else None
    base = issue.get("base") if isinstance(issue.get("base"), dict) else None
    is_pull = bool(pull_request) or bool(head and base)
    return {
        "id": issue.get("id"),
        "number": issue.get("number"),
        "title": _clean_text(issue.get("title"), 300),
        "body": _clean_text(issue.get("body"), 12000),
        "state": str(issue.get("state") or ""),
        "stateReason": str(issue.get("state_reason") or ""),
        "htmlUrl": str(issue.get("html_url") or ""),
        "repo": repo,
        "author": (normalize_user(issue.get("user")) or {}).get("login") or "",
        "assignees": [
            (normalize_user(entry) or {}).get("login") or ""
            for entry in (issue.get("assignees") or [])
            if isinstance(entry, dict)
        ],
        "labels": labels,
        "comments": _count_text(issue.get("comments")),
        "isPullRequest": is_pull,
        "createdAt": issue.get("created_at"),
        "updatedAt": issue.get("updated_at"),
        "closedAt": issue.get("closed_at"),
    }


def normalize_pull(pull):
    if not isinstance(pull, dict):
        return None
    head = pull.get("head") if isinstance(pull.get("head"), dict) else {}
    base = pull.get("base") if isinstance(pull.get("base"), dict) else {}
    head_repo = head.get("repo") if isinstance(head.get("repo"), dict) else {}
    return {
        "id": pull.get("id"),
        "number": pull.get("number"),
        "title": _clean_text(pull.get("title"), 300),
        "body": _clean_text(pull.get("body"), 12000),
        "state": str(pull.get("state") or ""),
        "htmlUrl": str(pull.get("html_url") or ""),
        "author": (normalize_user(pull.get("user")) or {}).get("login") or "",
        "draft": bool(pull.get("draft")),
        "merged": bool(pull.get("merged")),
        "mergedAt": pull.get("merged_at"),
        "headRef": str(head.get("ref") or ""),
        "headSha": str(head.get("sha") or ""),
        "headRepo": str(head_repo.get("full_name") or ""),
        "baseRef": str(base.get("ref") or ""),
        "baseSha": str(base.get("sha") or ""),
        "commits": _count_text(pull.get("commits")),
        "additions": _count_text(pull.get("additions")),
        "deletions": _count_text(pull.get("deletions")),
        "changedFiles": _count_text(pull.get("changed_files")),
        "createdAt": pull.get("created_at"),
        "updatedAt": pull.get("updated_at"),
        "closedAt": pull.get("closed_at"),
    }


def normalize_comment(comment):
    if not isinstance(comment, dict):
        return None
    return {
        "id": comment.get("id"),
        "author": (normalize_user(comment.get("user")) or {}).get("login") or "",
        "body": _clean_text(comment.get("body"), 8000),
        "htmlUrl": str(comment.get("html_url") or ""),
        "createdAt": comment.get("created_at"),
        "updatedAt": comment.get("updated_at"),
    }


def normalize_commit(commit, repo=""):
    if not isinstance(commit, dict):
        return None
    details = commit.get("commit") if isinstance(commit.get("commit"), dict) else {}
    author = details.get("author") if isinstance(details.get("author"), dict) else {}
    return {
        "sha": str(commit.get("sha") or ""),
        "message": _clean_text(author.get("message") or details.get("message"), 400),
        "author": str(author.get("name") or (normalize_user(commit.get("author")) or {}).get("login") or ""),
        "date": author.get("date") or "",
        "htmlUrl": str(commit.get("html_url") or ""),
        "repo": repo,
    }


def normalize_file(entry):
    if not isinstance(entry, dict):
        return None
    return {
        "name": str(entry.get("name") or ""),
        "path": str(entry.get("path") or ""),
        "sha": str(entry.get("sha") or ""),
        "size": _count_text(entry.get("size")),
        "type": str(entry.get("type") or ""),
        "htmlUrl": str(entry.get("html_url") or ""),
    }


def test_connection(config):
    """Validate the token and report the signed-in account."""
    if not has_token(config):
        raise GitHubError("Add a GitHub personal access token in GitHub settings first.")
    user = _request(config, "GET", "user")
    if not isinstance(user, dict) or not user.get("login"):
        raise GitHubError("GitHub did not return a signed-in user for this token.")
    rate = {}
    try:
        rate_body = _request(config, "GET", "rate_limit")
        core = ((rate_body or {}).get("resources") or {}).get("core") or {}
        rate = {
            "limit": core.get("limit"),
            "remaining": core.get("remaining"),
            "reset": core.get("reset"),
        }
    except GitHubError:
        rate = {}
    return {
        "ok": True,
        "user": normalize_user(user),
        "rate": rate,
    }


def whoami(config):
    return test_connection(config)


def search_repos(config, query, sort="", order="", limit=10):
    query = _clean_text(query, 200)
    if not query:
        raise GitHubError("query is required to search repositories.")
    params = {
        "q": query,
        "per_page": _limit(limit, 10),
    }
    if sort in ("stars", "forks", "help-wanted-issues", "updated"):
        params["sort"] = sort
    if order in ("asc", "desc"):
        params["order"] = order
    data = _request(config, "GET", "search/repositories", params)
    items = data.get("items") if isinstance(data, dict) else []
    repos = [normalize_repo(item) for item in (items or [])[:MAX_RESULTS]]
    return {
        "query": query,
        "total": _count_text(data.get("total_count")) if isinstance(data, dict) else 0,
        "repos": [repo for repo in repos if repo],
    }


def get_repo(config, repo):
    repo = _clean_repo(repo)
    data = _request(config, "GET", f"repos/{repo}")
    return {"repo": normalize_repo(data), "fullName": repo}


def list_issues(config, repo, state="open", labels="", sort="created", direction="desc", limit=25):
    repo = _clean_repo(repo)
    state = state if state in ("open", "closed", "all") else "open"
    params = {
        "state": state,
        "per_page": _limit(limit),
        "sort": sort if sort in ("created", "updated", "comments") else "created",
        "direction": direction if direction in ("asc", "desc") else "desc",
    }
    if labels:
        params["labels"] = _clean_text(labels, 120)
    data = _request(config, "GET", f"repos/{repo}/issues", params)
    issues = []
    for item in data if isinstance(data, list) else []:
        # The list-issues endpoint also returns pull requests; keep both but flag.
        normalized = normalize_issue(item, repo)
        if normalized:
            issues.append(normalized)
    return {"repo": repo, "state": state, "issues": issues[:MAX_RESULTS]}


def get_issue(config, repo, number, comment_limit=20):
    repo = _clean_repo(repo)
    try:
        number = int(number)
    except (TypeError, ValueError):
        raise GitHubError("number is required and must be an integer.")
    if number < 1:
        raise GitHubError("number must be a positive integer.")
    try:
        comment_limit = int(comment_limit) if comment_limit not in (None, "") else 20
    except (TypeError, ValueError):
        comment_limit = 20
    comment_limit = max(0, min(MAX_RESULTS, comment_limit))
    data = _request(config, "GET", f"repos/{repo}/issues/{number}")
    issue = normalize_issue(data, repo)
    comments = []
    if comment_limit:
        raw = _request(config, "GET", f"repos/{repo}/issues/{number}/comments", {
            "per_page": _limit(comment_limit, 20),
        })
        for item in raw if isinstance(raw, list) else []:
            comment = normalize_comment(item)
            if comment:
                comments.append(comment)
    return {"repo": repo, "issue": issue, "comments": comments}


def list_pull_requests(config, repo, state="open", limit=25):
    repo = _clean_repo(repo)
    state = state if state in ("open", "closed", "all") else "open"
    data = _request(config, "GET", f"repos/{repo}/pulls", {
        "state": state,
        "per_page": _limit(limit),
        "sort": "updated",
        "direction": "desc",
    })
    pulls = [normalize_pull(item) for item in (data if isinstance(data, list) else [])]
    return {"repo": repo, "state": state, "pullRequests": [pull for pull in pulls if pull][:MAX_RESULTS]}


def get_pull_request(config, repo, number, include_files=True):
    repo = _clean_repo(repo)
    try:
        number = int(number)
    except (TypeError, ValueError):
        raise GitHubError("number is required and must be an integer.")
    if number < 1:
        raise GitHubError("number must be a positive integer.")
    data = _request(config, "GET", f"repos/{repo}/pulls/{number}")
    pull = normalize_pull(data)
    files = []
    if include_files:
        raw = _request(config, "GET", f"repos/{repo}/pulls/{number}/files", {"per_page": 30})
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, dict):
                files.append({
                    "filename": str(item.get("filename") or ""),
                    "status": str(item.get("status") or ""),
                    "additions": _count_text(item.get("additions")),
                    "deletions": _count_text(item.get("deletions")),
                    "changes": _count_text(item.get("changes")),
                })
    return {"repo": repo, "pullRequest": pull, "files": files}


def get_file(config, repo, path, ref=""):
    repo = _clean_repo(repo)
    path = str(path or "").strip().strip("/")
    if not path or path.startswith("..") or "\\" in path:
        raise GitHubError("path is required and must stay inside the repository.")
    params = {}
    ref = str(ref or "").strip()
    if ref:
        params["ref"] = ref
    data = _request(config, "GET", f"repos/{repo}/contents/{urlparse.quote(path, safe='/')}", params)
    if isinstance(data, list):
        return {
            "repo": repo,
            "path": path,
            "directory": [normalize_file(item) for item in data if isinstance(item, dict)],
        }
    if not isinstance(data, dict):
        raise GitHubError("GitHub returned an unexpected contents payload.")
    encoding = str(data.get("encoding") or "")
    content = data.get("content") or ""
    text = ""
    if encoding == "base64" and content:
        try:
            raw = base64.b64decode(str(content).replace("\n", ""))
        except (ValueError, TypeError):
            raw = b""
        text = raw.decode("utf-8", errors="replace")
        if len(text) > MAX_FILE_BYTES:
            text = text[:MAX_FILE_BYTES] + f"\n…[truncated, file size {_count_text(data.get('size'))} bytes]"
    elif isinstance(content, str) and content:
        text = content[:MAX_FILE_BYTES]
    return {
        "repo": repo,
        "path": path,
        "name": str(data.get("name") or path.rsplit("/", 1)[-1]),
        "sha": str(data.get("sha") or ""),
        "size": _count_text(data.get("size")),
        "encoding": encoding,
        "content": text,
        "htmlUrl": str(data.get("html_url") or ""),
        "truncated": bool(data.get("truncated")) or (encoding == "base64" and _count_text(data.get("size")) > MAX_FILE_BYTES),
    }


def list_commits(config, repo, path="", limit=20, sha=""):
    repo = _clean_repo(repo)
    params = {"per_page": _limit(limit, 20)}
    path = str(path or "").strip().strip("/")
    if path:
        params["path"] = path
    sha = str(sha or "").strip()
    if sha:
        params["sha"] = sha
    data = _request(config, "GET", f"repos/{repo}/commits", params)
    commits = [normalize_commit(item, repo) for item in (data if isinstance(data, list) else [])]
    return {"repo": repo, "commits": [commit for commit in commits if commit][:MAX_RESULTS]}


def search_code(config, query, limit=10):
    query = _clean_text(query, 200)
    if not query:
        raise GitHubError("query is required to search code.")
    data = _request(config, "GET", "search/code", {"q": query, "per_page": _limit(limit, 10)})
    items = data.get("items") if isinstance(data, dict) else []
    matches = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        repo = item.get("repository") if isinstance(item.get("repository"), dict) else {}
        matches.append({
            "name": str(item.get("name") or ""),
            "path": str(item.get("path") or ""),
            "htmlUrl": str(item.get("html_url") or ""),
            "repo": str(repo.get("full_name") or ""),
            "score": item.get("score"),
        })
    return {
        "query": query,
        "total": _count_text(data.get("total_count")) if isinstance(data, dict) else 0,
        "matches": matches[:MAX_RESULTS],
    }


def search_issues(config, query, limit=10):
    query = _clean_text(query, 200)
    if not query:
        raise GitHubError("query is required to search issues.")
    data = _request(config, "GET", "search/issues", {
        "q": query,
        "per_page": _limit(limit, 10),
        "sort": "updated",
        "order": "desc",
    })
    items = data.get("items") if isinstance(data, dict) else []
    issues = []
    for item in items or []:
        normalized = normalize_issue(item)
        if normalized:
            repo_url = str(item.get("repository_url") or "")
            if "/repos/" in repo_url:
                normalized["repo"] = repo_url.split("/repos/", 1)[1]
            issues.append(normalized)
    return {
        "query": query,
        "total": _count_text(data.get("total_count")) if isinstance(data, dict) else 0,
        "issues": issues[:MAX_RESULTS],
    }


def create_issue(config, repo, title, body="", labels=None, assignees=None):
    repo = _clean_repo(repo)
    title = _clean_text(title, 300)
    if not title:
        raise GitHubError("title is required to create an issue.")
    payload = {"title": title}
    if body:
        payload["body"] = _clean_text(body, 60000)
    label_list = []
    for label in labels or []:
        name = _clean_text(label, 80)
        if name:
            label_list.append(name)
    if label_list:
        payload["labels"] = label_list[:10]
    assignee_list = []
    for assignee in assignees or []:
        login = _clean_text(assignee, 80)
        if login:
            assignee_list.append(login)
    if assignee_list:
        payload["assignees"] = assignee_list[:10]
    data = _request(config, "POST", f"repos/{repo}/issues", json_body=payload)
    return {"repo": repo, "issue": normalize_issue(data, repo), "created": True}


def create_issue_comment(config, repo, number, body):
    repo = _clean_repo(repo)
    body = _clean_text(body, 60000)
    if not body:
        raise GitHubError("body is required to comment.")
    try:
        number = int(number)
    except (TypeError, ValueError):
        raise GitHubError("number is required and must be an integer.")
    if number < 1:
        raise GitHubError("number must be a positive integer.")
    data = _request(config, "POST", f"repos/{repo}/issues/{number}/comments", json_body={"body": body})
    return {"repo": repo, "number": number, "comment": normalize_comment(data), "created": True}


def create_pull_request(config, repo, title, head, base, body="", draft=False):
    repo = _clean_repo(repo)
    title = _clean_text(title, 300)
    if not title:
        raise GitHubError("title is required to open a pull request.")
    head = _clean_branch(head, "head")
    base = _clean_branch(base, "base")
    payload = {
        "title": title,
        "head": head,
        "base": base,
        "draft": bool(draft),
    }
    if body:
        payload["body"] = _clean_text(body, 60000)
    data = _request(config, "POST", f"repos/{repo}/pulls", json_body=payload)
    return {"repo": repo, "pullRequest": normalize_pull(data), "created": True}


def update_issue(config, repo, number, state="", title="", body="", labels=None):
    repo = _clean_repo(repo)
    try:
        number = int(number)
    except (TypeError, ValueError):
        raise GitHubError("number is required and must be an integer.")
    if number < 1:
        raise GitHubError("number must be a positive integer.")
    payload = {}
    state = str(state or "").strip().lower()
    if state:
        if state not in ("open", "closed"):
            raise GitHubError("state must be open or closed.")
        payload["state"] = state
    title = _clean_text(title, 300)
    if title:
        payload["title"] = title
    if body:
        payload["body"] = _clean_text(body, 60000)
    if labels is not None:
        payload["labels"] = [_clean_text(label, 80) for label in labels if _clean_text(label, 80)][:10]
    if not payload:
        raise GitHubError("Provide at least one of state, title, body, or labels.")
    data = _request(config, "PATCH", f"repos/{repo}/issues/{number}", json_body=payload)
    return {"repo": repo, "issue": normalize_issue(data, repo), "updated": True}
