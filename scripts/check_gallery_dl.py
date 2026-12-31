"""Compare the shared bridge pin to PyPI. Only --notify may update a GitHub issue."""
import argparse
import json
import re
import subprocess
from pathlib import Path

PIN = Path(__file__).resolve().parents[1] / "apps/server/src/source-ingestion/adapters/gallery-dl/python/requirements.txt"
TITLE = "gallery-dl 有新版本 · "
ISSUES = "repos/{owner}/{repo}/issues"


def check(pin, latest, notify=False):
    current = pin.strip().removeprefix("gallery-dl==")
    if pin.strip() != "gallery-dl==" + current:
        raise ValueError("Missing gallery-dl pin")
    for value in (current, latest):
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
            raise ValueError("Expected a stable gallery-dl release")
    print(f"gallery-dl pinned {current}, PyPI {latest}")
    if tuple(map(int, latest.split("."))) <= tuple(map(int, current.split("."))) or not notify:
        return

    query = ISSUES + "?creator=github-actions%5Bbot%5D&state=all&per_page=100"
    rows = subprocess.check_output([
        "gh", "api", "--paginate", query, "--jq",
        '.[] | select(.pull_request == null and .user.login == "github-actions[bot]") | {number,title,state}',
    ], text=True)
    issues = [json.loads(line) for line in rows.splitlines() if line.strip()]
    title = TITLE + latest
    if any(issue["title"] == title for issue in issues):
        return  # Respect a manually dismissed version.
    opened = next((issue for issue in issues if issue["state"] == "open"
                   and issue["title"].startswith(TITLE)), None)
    target = ISSUES + "/" + str(opened["number"]) if opened else ISSUES
    body = (f"仓库固定版本为 {current}，[PyPI 已发布 {latest}](https://pypi.org/project/gallery-dl/{latest}/)。\n\n"
            "升级前请验证 X 原帖、回复、分页，以及 Pixiv 资料、图集和分页。两个平台共用同一版本。\n\n"
            "此提醒不会安装依赖或部署服务。关闭后，同一版本不再提醒。")
    subprocess.run(["gh", "api", "--silent", "--method", "PATCH" if opened else "POST",
                    target, "-f", "title=" + title, "-f", "body=" + body], check=True)


def latest_version():
    data = subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--compressed",
        "--max-time", "20", "--retry", "2", "--retry-all-errors",
        "https://pypi.org/pypi/gallery-dl/json",
    ])
    info = json.loads(data)["info"]
    if info["yanked"] or info["name"].lower() != "gallery-dl":
        raise ValueError("Unexpected or withdrawn PyPI release")
    return info["version"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--notify", action="store_true")
    args = parser.parse_args()
    check(PIN.read_text(encoding="utf-8"), latest_version(), args.notify)
