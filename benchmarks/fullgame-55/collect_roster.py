#!/usr/bin/env python3
"""Discover and download a 55-player full-game Lichess blitz roster.

Stratifies 5 players into each of the 11 Maia4All Elo bins using intact PGNs
(plies 1–10 preserved). Deterministic (seed=42), resumable, and polite to the
Lichess API.

Usage:
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/collect_roster.py
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/collect_roster.py --dry-run-discovery
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/collect_roster.py --self-test
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Iterable

import chess

REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = REPO_ROOT / ".cache" / "fullgame-55"
PLAYERS_DIR = CACHE_DIR / "players"
STATE_PATH = CACHE_DIR / "state.json"
CANDIDATES_PATH = CACHE_DIR / "candidates.json"
ROSTER_PATH = BASE_DIR / "roster.json"

LICHESS_BASE = "https://lichess.org"
USER_AGENT = "EloTwin-fullgame-55/1.0 (research benchmark; contact via lichess)"
MIN_PLIES = 10
MS_PER_DAY = 86_400_000.0
RECENCY_HALF_LIFE_DAYS = 180.0
OPENING_WEIGHT_FLOOR = 0.25
MAX_OPENING_PLY = 30

ELO_BINS: list[tuple[str, int, int]] = [
    ("<1100", 600, 1100),
    ("1100-1199", 1100, 1200),
    ("1200-1299", 1200, 1300),
    ("1300-1399", 1300, 1400),
    ("1400-1499", 1400, 1500),
    ("1500-1599", 1500, 1600),
    ("1600-1699", 1600, 1700),
    ("1700-1799", 1700, 1800),
    ("1800-1899", 1800, 1900),
    ("1900-1999", 1900, 2000),
    (">=2000", 2000, 9999),
]
BIN_NAMES = [name for name, _, _ in ELO_BINS]
BIN_INDEX = {name: i for i, name in enumerate(BIN_NAMES)}

EXCLUDED_USERNAMES = {
    "anonthedev",
    "thibault",
    "ericrosen",
    "gothamchess",
    "hikaru",
}

TOURNAMENT_PRIORITY_TOKENS = (
    "u1500",
    "u1700",
    "u2000",
    "hourly",
    "daily",
    "weekly",
    "superblitz",
    "super blitz",
    "blitz",
)

CHESSCOM_TO_LICHESS_ANCHORS = [
    (400, 800),
    (600, 975),
    (800, 1150),
    (1000, 1325),
    (1200, 1500),
    (1400, 1675),
    (1600, 1850),
    (1800, 2025),
    (2000, 2175),
    (2200, 2300),
    (2400, 2450),
    (2600, 2600),
]


# ---------------------------------------------------------------------------
# Protocol helpers (exact mirror of bench_maia3_adapt.py)
# ---------------------------------------------------------------------------


def clamp_elo(elo: float) -> int:
    return max(600, min(2600, int(round(elo))))


def convert_to_lichess(elo: float, platform: str) -> int:
    if platform == "lichess":
        return clamp_elo(elo)
    anchors = CHESSCOM_TO_LICHESS_ANCHORS
    if elo <= anchors[0][0]:
        slope = (anchors[1][1] - anchors[0][1]) / (anchors[1][0] - anchors[0][0])
        return clamp_elo(anchors[0][1] + (elo - anchors[0][0]) * slope)
    if elo >= anchors[-1][0]:
        return clamp_elo(elo)
    for (x0, y0), (x1, y1) in zip(anchors, anchors[1:]):
        if x0 <= elo <= x1:
            t = (elo - x0) / (x1 - x0)
            return clamp_elo(y0 + t * (y1 - y0))
    return clamp_elo(elo)


def recency_weight(played_at: float, now_ms: float) -> float:
    age_days = max(0.0, (now_ms - played_at) / MS_PER_DAY)
    return 0.5 ** (age_days / RECENCY_HALF_LIFE_DAYS)


def compute_target_elo(games: list[dict[str, Any]], now_ms: float) -> int:
    samples: list[tuple[int, float]] = []
    for g in games:
        pe = g.get("playerElo")
        if pe is None:
            continue
        w = recency_weight(float(g["playedAt"]), now_ms)
        if w > 0:
            samples.append((convert_to_lichess(float(pe), g["platform"]), w))
    if not samples:
        return 1500
    samples.sort(key=lambda x: x[0])
    half = sum(w for _, w in samples) / 2.0
    cum = 0.0
    for val, w in samples:
        cum += w
        if cum >= half:
            return clamp_elo(val)
    return clamp_elo(samples[-1][0])


def compute_bayesian_alpha(target_elo: int) -> float:
    t = max(0.0, min(1.0, (target_elo - 800.0) / 1400.0))
    return 4.5 - t * 2.5


def fen4_of(board: chess.Board) -> str:
    return " ".join(board.fen().split(" ")[:4])


def build_opening_tree(
    games: list[dict[str, Any]], now_ms: float
) -> dict[str, dict[str, dict[str, Any]]]:
    raw_w = [
        OPENING_WEIGHT_FLOOR + (1.0 - OPENING_WEIGHT_FLOOR) * recency_weight(float(g["playedAt"]), now_ms)
        for g in games
    ]
    mean_w = sum(raw_w) / len(raw_w) if raw_w else 1.0
    norm_w = [w / mean_w for w in raw_w] if mean_w > 0 else [1.0] * len(games)
    tree: dict[str, dict[str, dict[str, Any]]] = {"white": {}, "black": {}}
    for g, w in zip(games, norm_w):
        if w <= 0:
            continue
        color = g["playerColor"]
        target_map = tree[color]
        board = chess.Board()
        for uci in g["movesUci"][:MAX_OPENING_PLY]:
            try:
                move = chess.Move.from_uci(uci)
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            turn_color = "white" if board.turn == chess.WHITE else "black"
            if turn_color == color:
                f4 = fen4_of(board)
                node = target_map.get(f4)
                if node is None:
                    node = {"totalWeight": 0.0, "moves": {}}
                    target_map[f4] = node
                node["totalWeight"] += w
                node["moves"][move.uci()] = node["moves"].get(move.uci(), 0.0) + w
            board.push(move)
    return tree


def chronological_split(
    games: list[dict[str, Any]], max_games: int = 1000
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], float]:
    ordered = sorted(games, key=lambda g: (g["playedAt"], g["id"]))
    capped = ordered[-max_games:] if len(ordered) > max_games else ordered
    train_count = max(1, min(len(capped) - 1, int(math.floor(len(capped) * 0.8))))
    train_games = capped[:train_count]
    test_games = capped[train_count:]
    split_now_ms = float(train_games[-1]["playedAt"])
    return capped, train_games, test_games, split_now_ms


def bin_for_elo(elo: int) -> str:
    if elo < 1100:
        return "<1100"
    if elo >= 2000:
        return ">=2000"
    lo = (elo // 100) * 100
    return f"{lo}-{lo + 99}"


def bins_are_adjacent(a: str, b: str) -> bool:
    if a not in BIN_INDEX or b not in BIN_INDEX:
        return False
    return abs(BIN_INDEX[a] - BIN_INDEX[b]) == 1


def assign_zero_leakage_bin(
    target_elo: int,
    intended_bin: str,
    remaining_slots: dict[str, int],
) -> str | None:
    """Accept intended bin, or an adjacent drifted bin that still needs a slot."""
    actual = bin_for_elo(target_elo)
    if actual == intended_bin and remaining_slots.get(intended_bin, 0) > 0:
        return intended_bin
    if bins_are_adjacent(actual, intended_bin) and remaining_slots.get(actual, 0) > 0:
        return actual
    return None


def span_days(games: list[dict[str, Any]]) -> float:
    if len(games) < 2:
        return 0.0
    return (float(games[-1]["playedAt"]) - float(games[0]["playedAt"])) / MS_PER_DAY


def player_filename(username: str) -> str:
    return f"li_{username.strip().lower()}.json"


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def load_env_local() -> None:
    env_path = REPO_ROOT / ".env.local"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if (value.startswith('"') and value.endswith('"')) or (
            value.startswith("'") and value.endswith("'")
        ):
            value = value[1:-1]
        if key and os.environ.get(key) is None:
            os.environ[key] = value


def lichess_token() -> str | None:
    token = os.environ.get("LICHESS_TOKEN", "").strip()
    return token or None


# ---------------------------------------------------------------------------
# HTTP client
# ---------------------------------------------------------------------------


class LichessClient:
    def __init__(self, token: str | None, pace_s: float = 0.7) -> None:
        self.token = token
        self.pace_s = pace_s
        self._last_request_at = 0.0

    def _headers(self, accept: str, content_type: str | None = None) -> dict[str, str]:
        headers = {
            "Accept": accept,
            "User-Agent": USER_AGENT,
        }
        if content_type:
            headers["Content-Type"] = content_type
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _pace(self) -> None:
        elapsed = time.time() - self._last_request_at
        wait = self.pace_s - elapsed
        if wait > 0:
            time.sleep(wait)

    def request(
        self,
        method: str,
        url: str,
        *,
        accept: str = "application/json",
        body: bytes | None = None,
        content_type: str | None = None,
        timeout: float = 120.0,
        max_retries: int = 8,
    ) -> bytes:
        backoff = 65.0
        last_err: Exception | None = None
        for attempt in range(max_retries):
            self._pace()
            req = urllib.request.Request(
                url,
                data=body,
                headers=self._headers(accept, content_type),
                method=method,
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = resp.read()
                self._last_request_at = time.time()
                return data
            except urllib.error.HTTPError as err:
                self._last_request_at = time.time()
                last_err = err
                if err.code == 429:
                    retry_after = err.headers.get("Retry-After") if err.headers else None
                    sleep_s = backoff
                    if retry_after:
                        try:
                            sleep_s = max(float(retry_after), 1.0)
                        except ValueError:
                            sleep_s = backoff
                    print(f"  Lichess 429; sleeping {sleep_s:.0f}s (attempt {attempt + 1})", flush=True)
                    time.sleep(sleep_s)
                    backoff = min(backoff * 2.0, 600.0)
                    continue
                if err.code in {500, 502, 503, 504}:
                    sleep_s = min(8.0 * (attempt + 1), 60.0)
                    print(f"  Lichess HTTP {err.code}; sleeping {sleep_s:.0f}s", flush=True)
                    time.sleep(sleep_s)
                    continue
                raise
            except (urllib.error.URLError, TimeoutError, OSError) as err:
                self._last_request_at = time.time()
                last_err = err
                sleep_s = min(5.0 * (attempt + 1), 40.0)
                print(f"  Network error ({err}); sleeping {sleep_s:.0f}s", flush=True)
                time.sleep(sleep_s)
        raise RuntimeError(f"Lichess request failed after retries: {url}") from last_err

    def get_json(self, path: str, query: dict[str, Any] | None = None) -> Any:
        url = LICHESS_BASE + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        raw = self.request("GET", url, accept="application/json")
        return json.loads(raw.decode("utf-8"))

    def get_ndjson(self, path: str, query: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        url = LICHESS_BASE + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        raw = self.request("GET", url, accept="application/x-ndjson", timeout=180.0)
        rows: list[dict[str, Any]] = []
        for line in raw.decode("utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            rows.append(json.loads(line))
        return rows

    def post_users(self, usernames: list[str]) -> list[dict[str, Any]]:
        body = ",".join(usernames).encode("utf-8")
        raw = self.request(
            "POST",
            LICHESS_BASE + "/api/users",
            accept="application/json",
            body=body,
            content_type="text/plain",
        )
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, list):
            raise RuntimeError("Unexpected /api/users response")
        return payload


# ---------------------------------------------------------------------------
# Candidate discovery
# ---------------------------------------------------------------------------


def _is_blitz_tournament(tour: dict[str, Any]) -> bool:
    variant = tour.get("variant")
    if isinstance(variant, dict):
        variant_key = str(variant.get("key") or variant.get("name") or "").lower()
    else:
        variant_key = str(variant or "standard").lower()
    if variant_key not in {"", "standard", "chess"}:
        return False
    perf = tour.get("perf")
    if isinstance(perf, dict):
        perf_key = str(perf.get("key") or perf.get("name") or "").lower()
    else:
        perf_key = str(perf or "").lower()
    speed = str(tour.get("speed") or "").lower()
    name = str(tour.get("fullName") or tour.get("name") or "").lower()
    if perf_key == "blitz" or speed == "blitz":
        return True
    return "blitz" in name


def _tournament_priority(tour: dict[str, Any]) -> tuple[int, int]:
    name = str(tour.get("fullName") or tour.get("name") or "").lower()
    pri = 50
    for i, tok in enumerate(TOURNAMENT_PRIORITY_TOKENS):
        if tok in name:
            pri = i
            break
    nb = int(tour.get("nbPlayers") or 0)
    return (pri, -nb)


def discover_tournament_usernames(client: LichessClient, max_tournaments: int = 72) -> set[str]:
    print("Discovering candidates from recent Lichess blitz arenas...", flush=True)
    payload = client.get_json("/api/tournament")
    tours: list[dict[str, Any]] = []
    for key in ("created", "started", "finished"):
        items = payload.get(key) or []
        if isinstance(items, list):
            tours.extend(t for t in items if isinstance(t, dict))
    blitz = [t for t in tours if _is_blitz_tournament(t) and t.get("id")]
    # Deduplicate by id, keep first occurrence then sort by priority.
    seen_ids: set[str] = set()
    unique: list[dict[str, Any]] = []
    for t in blitz:
        tid = str(t["id"])
        if tid in seen_ids:
            continue
        seen_ids.add(tid)
        unique.append(t)
    unique.sort(key=_tournament_priority)
    selected = unique[:max_tournaments]
    print(f"  {len(unique)} blitz arenas found; pulling participants from {len(selected)}", flush=True)

    usernames: set[str] = set()
    for i, tour in enumerate(selected, start=1):
        tid = str(tour["id"])
        try:
            rows = client.get_ndjson(f"/api/tournament/{tid}/results", {"nb": 300})
        except urllib.error.HTTPError as err:
            print(f"  skip tournament {tid}: HTTP {err.code}", flush=True)
            continue
        added = 0
        for row in rows:
            name = row.get("username") or (row.get("user") or {}).get("name")
            if isinstance(name, str) and name.strip():
                usernames.add(name.strip())
                added += 1
        if i % 10 == 0 or i == len(selected):
            print(f"  tournaments {i}/{len(selected)}; unique usernames={len(usernames)} (+{added})", flush=True)
    return usernames


def discover_top_blitz(client: LichessClient) -> set[str]:
    print("Supplementing >=2000 candidates from /api/player/top/100/blitz...", flush=True)
    payload = client.get_json("/api/player/top/100/blitz")
    users = payload.get("users") if isinstance(payload, dict) else payload
    names: set[str] = set()
    if isinstance(users, list):
        for u in users:
            if isinstance(u, dict):
                name = u.get("username") or u.get("id")
                if isinstance(name, str) and name.strip():
                    names.add(name.strip())
            elif isinstance(u, str):
                names.add(u.strip())
    print(f"  top blitz names={len(names)}", flush=True)
    return names


def harvest_opponents(client: LichessClient, username: str) -> set[str]:
    rows = client.get_ndjson(
        f"/api/games/user/{urllib.parse.quote(username)}",
        {
            "max": 100,
            "perfType": "blitz",
            "rated": "true",
            "moves": "false",
            "pgnInJson": "false",
        },
    )
    names: set[str] = set()
    target = username.strip().lower()
    for g in rows:
        players = g.get("players") or {}
        for side in ("white", "black"):
            user = (players.get(side) or {}).get("user") or {}
            ident = user.get("id") or user.get("name")
            if isinstance(ident, str) and ident.strip() and ident.strip().lower() != target:
                names.add(ident.strip())
    return names


def profile_blitz(user: dict[str, Any]) -> tuple[int | None, int, bool]:
    perfs = user.get("perfs") or {}
    blitz = perfs.get("blitz") or {}
    rating = blitz.get("rating")
    games = blitz.get("games")
    prov = bool(blitz.get("prov"))
    rating_i = int(rating) if isinstance(rating, (int, float)) else None
    games_i = int(games) if isinstance(games, (int, float)) else 0
    return rating_i, games_i, prov


def is_eligible_profile(user: dict[str, Any]) -> bool:
    username = str(user.get("username") or user.get("id") or "").strip()
    if not username:
        return False
    if username.lower() in EXCLUDED_USERNAMES:
        return False
    if str(user.get("title") or "").upper() == "BOT":
        return False
    if user.get("disabled") or user.get("tosViolation"):
        return False
    rating, games, prov = profile_blitz(user)
    if rating is None:
        return False
    if prov:
        return False
    if games < 1000:
        return False
    return True


def verify_profiles(client: LichessClient, usernames: Iterable[str]) -> dict[str, dict[str, Any]]:
    pending = []
    seen: set[str] = set()
    for name in usernames:
        key = name.strip()
        if not key:
            continue
        low = key.lower()
        if low in seen or low in EXCLUDED_USERNAMES:
            continue
        seen.add(low)
        pending.append(key)
    verified: dict[str, dict[str, Any]] = {}
    print(f"Batch-verifying {len(pending)} candidate profiles...", flush=True)
    for start in range(0, len(pending), 300):
        chunk = pending[start : start + 300]
        try:
            users = client.post_users(chunk)
        except urllib.error.HTTPError as err:
            print(f"  /api/users chunk failed HTTP {err.code}; skipping {len(chunk)} names", flush=True)
            continue
        kept = 0
        for user in users:
            if not isinstance(user, dict) or not is_eligible_profile(user):
                continue
            username = str(user.get("username") or user.get("id"))
            rating, games, _prov = profile_blitz(user)
            verified[username.lower()] = {
                "username": username,
                "profileElo": int(rating) if rating is not None else None,
                "blitzGames": games,
                "bin": bin_for_elo(int(rating) if rating is not None else 1500),
            }
            kept += 1
        print(
            f"  verified {min(start + 300, len(pending))}/{len(pending)}; eligible so far={len(verified)} (+{kept})",
            flush=True,
        )
    return verified


def group_candidates(
    verified: dict[str, dict[str, Any]], seed: int
) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {name: [] for name in BIN_NAMES}
    for rec in verified.values():
        grouped[rec["bin"]].append(rec)
    for name in BIN_NAMES:
        rng = random.Random(seed)
        grouped[name].sort(key=lambda r: r["username"].lower())
        rng.shuffle(grouped[name])
    return grouped


def snowball_for_bins(
    client: LichessClient,
    verified: dict[str, dict[str, Any]],
    needed_bins: list[str],
    already_queried: set[str],
    per_bin_target: int,
) -> set[str]:
    harvested: set[str] = set()
    if not needed_bins:
        return harvested
    print(f"Snowballing opponents for thin bins: {needed_bins}", flush=True)
    # Prefer seed players whose profile rating is near each thin bin.
    seeds: list[str] = []
    for bin_name in needed_bins:
        idx = BIN_INDEX[bin_name]
        near = []
        for rec in verified.values():
            dist = abs(BIN_INDEX.get(rec["bin"], 99) - idx)
            if dist <= 1:
                near.append(rec["username"])
        near.sort()
        seeds.extend(near[:8])
    # Dedup while preserving order
    ordered_seeds: list[str] = []
    seen: set[str] = set()
    for name in seeds:
        low = name.lower()
        if low in seen or low in already_queried:
            continue
        seen.add(low)
        ordered_seeds.append(name)
    for username in ordered_seeds[:24]:
        already_queried.add(username.lower())
        try:
            opps = harvest_opponents(client, username)
        except urllib.error.HTTPError as err:
            print(f"  snowball {username}: HTTP {err.code}", flush=True)
            continue
        new = {n for n in opps if n.lower() not in verified and n.lower() not in EXCLUDED_USERNAMES}
        harvested.update(new)
        print(f"  snowball {username}: +{len(new)} opponents (pool={len(harvested)})", flush=True)
        # Early stop if we already harvested a healthy surplus.
        if len(harvested) >= per_bin_target * 20:
            break
    return harvested


# ---------------------------------------------------------------------------
# Game download & normalization
# ---------------------------------------------------------------------------


def san_line_to_uci(moves_san: str) -> list[str] | None:
    board = chess.Board()
    uci: list[str] = []
    for token in moves_san.split():
        try:
            move = board.parse_san(token)
        except ValueError:
            return None
        if move not in board.legal_moves:
            return None
        uci.append(move.uci())
        board.push(move)
    return uci


def _user_ident(side: dict[str, Any] | None) -> str:
    if not side:
        return ""
    user = side.get("user") or {}
    ident = user.get("id") or user.get("name") or ""
    return str(ident).strip()


def normalize_lichess_game(raw: dict[str, Any], username: str) -> dict[str, Any] | None:
    if raw.get("variant") != "standard":
        return None
    if raw.get("rated") is not True:
        return None
    if raw.get("speed") != "blitz":
        return None
    moves = raw.get("moves")
    if not isinstance(moves, str) or not moves.strip():
        return None
    players = raw.get("players") or {}
    white = players.get("white") or {}
    black = players.get("black") or {}
    white_id = _user_ident(white)
    black_id = _user_ident(black)
    if not white_id or not black_id:
        return None
    white_elo = white.get("rating")
    black_elo = black.get("rating")
    if not isinstance(white_elo, (int, float)) or not isinstance(black_elo, (int, float)):
        return None
    target = username.strip().lower()
    if white_id.lower() == target:
        player_color = "white"
        player_elo = int(white_elo)
        opponent_elo = int(black_elo)
    elif black_id.lower() == target:
        player_color = "black"
        player_elo = int(black_elo)
        opponent_elo = int(white_elo)
    else:
        return None
    moves_uci = san_line_to_uci(moves)
    if moves_uci is None or len(moves_uci) < MIN_PLIES:
        return None
    created = raw.get("createdAt")
    last_move = raw.get("lastMoveAt")
    played_src = created if created else last_move
    if not isinstance(played_src, (int, float)):
        return None
    winner = raw.get("winner")
    if winner == player_color:
        result = "win"
    elif winner in {"white", "black"}:
        result = "loss"
    else:
        result = "draw"
    clock = raw.get("clock") or {}
    if isinstance(clock, dict) and "initial" in clock and "increment" in clock:
        time_control = f"{int(clock['initial'])}+{int(clock['increment'])}"
    else:
        time_control = ""
    game_id = raw.get("id")
    if not isinstance(game_id, str) or not game_id:
        return None
    return {
        "platform": "lichess",
        "id": game_id,
        "playedAt": int(played_src),
        "timeControl": time_control,
        "timeClass": "blitz",
        "rated": True,
        "playerColor": player_color,
        "playerElo": player_elo,
        "opponentElo": opponent_elo,
        "result": result,
        "movesUci": moves_uci,
        "clocksSeconds": None,
    }


def dedupe_sort_cap(games: list[dict[str, Any]], max_games: int) -> list[dict[str, Any]]:
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for g in games:
        gid = g["id"]
        if gid in seen:
            continue
        seen.add(gid)
        unique.append(g)
    unique.sort(key=lambda g: (g["playedAt"], g["id"]))
    if len(unique) > max_games:
        return unique[-max_games:]
    return unique


def download_player_games(
    client: LichessClient,
    username: str,
    max_fetch: int = 1300,
) -> list[dict[str, Any]]:
    rows = client.get_ndjson(
        f"/api/games/user/{urllib.parse.quote(username)}",
        {
            "max": max_fetch,
            "perfType": "blitz",
            "rated": "true",
            "moves": "true",
            "pgnInJson": "false",
            "clocks": "false",
            "evals": "false",
            "opening": "false",
        },
    )
    normalized: list[dict[str, Any]] = []
    for raw in rows:
        game = normalize_lichess_game(raw, username)
        if game is not None:
            normalized.append(game)
    return normalized


def evaluate_player_games(
    games: list[dict[str, Any]],
    *,
    max_games: int,
    min_games: int,
) -> dict[str, Any] | None:
    capped = dedupe_sort_cap(games, max_games)
    if len(capped) < min_games:
        return None
    capped, train_games, test_games, split_now_ms = chronological_split(capped, max_games=max_games)
    target_elo = compute_target_elo(train_games, split_now_ms)
    return {
        "capped": capped,
        "trainGames": train_games,
        "testGames": test_games,
        "splitNowMs": split_now_ms,
        "targetElo": target_elo,
        "targetBin": bin_for_elo(target_elo),
        "totalGames": len(capped),
        "trainSpanDays": span_days(train_games),
        "testSpanDays": span_days(test_games),
    }


# ---------------------------------------------------------------------------
# Persistence / roster
# ---------------------------------------------------------------------------


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def remaining_slots(accepted: list[dict[str, Any]], per_bin: int) -> dict[str, int]:
    counts = {name: 0 for name in BIN_NAMES}
    for rec in accepted:
        counts[rec["bin"]] = counts.get(rec["bin"], 0) + 1
    return {name: max(0, per_bin - counts[name]) for name in BIN_NAMES}


def roster_entry_from_eval(
    username: str,
    profile_elo: int,
    assigned_bin: str,
    evaluated: dict[str, Any],
) -> dict[str, Any]:
    return {
        "username": username,
        "file": player_filename(username),
        "bin": assigned_bin,
        "profileElo": int(profile_elo),
        "targetElo": int(evaluated["targetElo"]),
        "totalGames": int(evaluated["totalGames"]),
        "trainGames": len(evaluated["trainGames"]),
        "testGames": len(evaluated["testGames"]),
        "trainSpanDays": round(float(evaluated["trainSpanDays"]), 3),
        "testSpanDays": round(float(evaluated["testSpanDays"]), 3),
    }


def sort_roster_players(players: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        players,
        key=lambda p: (BIN_INDEX.get(p["bin"], 99), int(p["targetElo"]), str(p["username"]).lower()),
    )


def write_roster(players: list[dict[str, Any]], seed: int, per_bin: int) -> None:
    ordered = sort_roster_players(players)
    bins_payload = []
    for name, lo, hi in ELO_BINS:
        members = [p["username"] for p in ordered if p["bin"] == name]
        bins_payload.append({"name": name, "lo": lo, "hi": hi, "players": members, "count": len(members)})
    payload = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seed": seed,
        "perBin": per_bin,
        "bins": bins_payload,
        "players": ordered,
    }
    atomic_write_json(ROSTER_PATH, payload)


def restore_accepted_from_disk(min_games: int, max_games: int, per_bin: int) -> list[dict[str, Any]]:
    accepted: list[dict[str, Any]] = []
    roster = load_json(ROSTER_PATH, None)
    roster_players = []
    if isinstance(roster, dict):
        roster_players = list(roster.get("players") or [])
    seen: set[str] = set()
    for rec in roster_players:
        username = str(rec.get("username") or "")
        path = PLAYERS_DIR / player_filename(username)
        if not username or not path.exists():
            continue
        games = json.loads(path.read_text(encoding="utf-8"))
        evaluated = evaluate_player_games(games, max_games=max_games, min_games=min_games)
        if evaluated is None:
            continue
        assigned = rec.get("bin") or evaluated["targetBin"]
        if assigned != evaluated["targetBin"] and not bins_are_adjacent(assigned, evaluated["targetBin"]):
            assigned = evaluated["targetBin"]
        slots = remaining_slots(accepted, per_bin)
        if slots.get(assigned, 0) <= 0:
            continue
        accepted.append(
            roster_entry_from_eval(username, int(rec.get("profileElo") or evaluated["targetElo"]), assigned, evaluated)
        )
        seen.add(username.lower())
    # Recover cached player files that never made it into roster.json.
    if PLAYERS_DIR.exists():
        for path in sorted(PLAYERS_DIR.glob("li_*.json")):
            username_guess = path.stem[3:]
            if username_guess.lower() in seen:
                continue
            games = json.loads(path.read_text(encoding="utf-8"))
            evaluated = evaluate_player_games(games, max_games=max_games, min_games=min_games)
            if evaluated is None:
                continue
            assigned = evaluated["targetBin"]
            slots = remaining_slots(accepted, per_bin)
            if slots.get(assigned, 0) <= 0:
                continue
            accepted.append(
                roster_entry_from_eval(
                    username_guess,
                    int(evaluated["targetElo"]),
                    assigned,
                    evaluated,
                )
            )
            seen.add(username_guess.lower())
    return accepted


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------


def _reference_compute_target_elo(games: list[dict[str, Any]], now_ms: float) -> int:
    """Independent copy of bench_maia3_adapt.compute_target_elo for identity checks."""
    samples = []
    for g in games:
        pe = g.get("playerElo")
        if pe is None:
            continue
        w = recency_weight(float(g["playedAt"]), now_ms)
        if w > 0:
            samples.append((convert_to_lichess(float(pe), g["platform"]), w))
    if not samples:
        return 1500
    samples.sort(key=lambda x: x[0])
    half = sum(w for _, w in samples) / 2.0
    cum = 0.0
    for val, w in samples:
        cum += w
        if cum >= half:
            return clamp_elo(val)
    return clamp_elo(samples[-1][0])


def run_self_test() -> None:
    # SAN replay preserves plies 1–10.
    uci = san_line_to_uci("e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O")
    assert uci is not None and uci[0] == "e2e4" and uci[8] == "e1g1" and uci[15] == "e8g8"
    assert san_line_to_uci("e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O") is not None
    assert san_line_to_uci("e4 e5 not_a_move") is None
    short = san_line_to_uci("e4 e5")
    assert short is not None and len(short) < MIN_PLIES

    # Chronological 80/20 split matches bench_maia3_adapt.py.
    games = []
    t0 = 1_700_000_000_000
    for i in range(1000):
        games.append(
            {
                "platform": "lichess",
                "id": f"g{i:04d}",
                "playedAt": t0 + i * 3_600_000,
                "playerElo": 1500 + (i % 7) - 3,
                "playerColor": "white" if i % 2 == 0 else "black",
                "movesUci": ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6", "e1g1", "f8e7"],
            }
        )
    # Shuffle input order; split must still be chronological.
    shuffled = list(reversed(games))
    capped, train, test, split_now = chronological_split(shuffled, max_games=1000)
    assert len(capped) == 1000
    assert len(train) == 800
    assert len(test) == 200
    assert train[0]["id"] == "g0000"
    assert train[-1]["id"] == "g0799"
    assert test[0]["id"] == "g0800"
    assert split_now == float(train[-1]["playedAt"])
    train_count = max(1, min(len(capped) - 1, int(math.floor(len(capped) * 0.8))))
    assert train_count == 800

    # 850 games -> train 680 / test 170
    capped2, train2, test2, _ = chronological_split(games[:850], max_games=1000)
    assert len(train2) == max(1, min(849, int(math.floor(850 * 0.8))))
    assert len(train2) == 680 and len(test2) == 170

    target = compute_target_elo(train, split_now)
    assert target == _reference_compute_target_elo(train, split_now)
    assert 600 <= target <= 2600

    # Recency-weighted median: two games, newer heavier.
    now = t0 + 180 * MS_PER_DAY
    sample_games = [
        {"platform": "lichess", "playerElo": 1400, "playedAt": now - 180 * MS_PER_DAY},
        {"platform": "lichess", "playerElo": 1800, "playedAt": now},
    ]
    # weights 0.5 and 1.0; half=0.75; cum after 1400 is 0.5 < 0.75; median 1800
    assert compute_target_elo(sample_games, now) == 1800

    assert compute_bayesian_alpha(800) == 4.5
    assert abs(compute_bayesian_alpha(2200) - 2.0) < 1e-12
    assert abs(compute_bayesian_alpha(1500) - 3.25) < 1e-12

    tree = build_opening_tree(train[:20], split_now)
    start = fen4_of(chess.Board())
    assert start in tree["white"]
    assert tree["white"][start]["totalWeight"] > 0
    # Start position is White to move, so only White games contribute; mean-normalized
    # weights of those games sum to tree["white"][start]["totalWeight"].
    raw_w = [
        OPENING_WEIGHT_FLOOR + (1.0 - OPENING_WEIGHT_FLOOR) * recency_weight(float(g["playedAt"]), split_now)
        for g in train[:20]
    ]
    mean_w = sum(raw_w) / len(raw_w)
    expected_white = sum(w / mean_w for g, w in zip(train[:20], raw_w) if g["playerColor"] == "white")
    assert abs(tree["white"][start]["totalWeight"] - expected_white) < 1e-9
    assert start not in tree["black"]

    # Zero-leakage bin assignment.
    remaining = {name: 5 for name in BIN_NAMES}
    remaining["1500-1599"] = 1
    remaining["1400-1499"] = 1
    remaining["1600-1699"] = 0
    assert assign_zero_leakage_bin(1550, "1500-1599", remaining) == "1500-1599"
    assert assign_zero_leakage_bin(1490, "1500-1599", remaining) == "1400-1499"
    remaining["1400-1499"] = 0
    assert assign_zero_leakage_bin(1490, "1500-1599", remaining) is None
    # Non-adjacent drift is rejected.
    remaining["1200-1299"] = 5
    assert assign_zero_leakage_bin(1250, "1500-1599", remaining) is None

    # Profile filter.
    good = {
        "username": "ValidPlayer",
        "title": None,
        "perfs": {"blitz": {"rating": 1520, "games": 1400, "prov": False}},
    }
    bot = {**good, "username": "SomeBot", "title": "BOT"}
    prov = {**good, "username": "ProvPlayer", "perfs": {"blitz": {"rating": 1520, "games": 1400, "prov": True}}}
    few = {**good, "username": "FewGames", "perfs": {"blitz": {"rating": 1520, "games": 12}}}
    author = {**good, "username": "anonthedev"}
    assert is_eligible_profile(good)
    assert not is_eligible_profile(bot)
    assert not is_eligible_profile(prov)
    assert not is_eligible_profile(few)
    assert not is_eligible_profile(author)

    raw_game = {
        "id": "abcd1234",
        "rated": True,
        "variant": "standard",
        "speed": "blitz",
        "createdAt": t0,
        "lastMoveAt": t0 + 1000,
        "winner": "white",
        "clock": {"initial": 180, "increment": 2},
        "players": {
            "white": {"user": {"id": "validplayer", "name": "ValidPlayer"}, "rating": 1510},
            "black": {"user": {"id": "opponent1", "name": "Opponent1"}, "rating": 1490},
        },
        "moves": "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7",
    }
    norm = normalize_lichess_game(raw_game, "ValidPlayer")
    assert norm is not None
    assert norm["playerColor"] == "white"
    assert norm["playedAt"] == t0
    assert norm["movesUci"][0] == "e2e4"
    assert norm["result"] == "win"
    assert norm["timeClass"] == "blitz"
    assert normalize_lichess_game({**raw_game, "variant": "chess960"}, "ValidPlayer") is None

    print("collect_roster.py self-test passed")


# ---------------------------------------------------------------------------
# Main collection loop
# ---------------------------------------------------------------------------


def collect(args: argparse.Namespace) -> int:
    load_env_local()
    token = lichess_token()
    if token:
        print("LICHESS_TOKEN loaded (value hidden).", flush=True)
    else:
        print("No LICHESS_TOKEN found; requests will be anonymous and slower.", flush=True)

    PLAYERS_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    client = LichessClient(token)
    state = load_json(STATE_PATH, {"attempted": [], "failed": [], "snowballQueried": [], "unassigned": {}})
    attempted = {str(x).lower() for x in state.get("attempted") or []}
    failed = {str(x).lower() for x in state.get("failed") or []}
    snowball_queried = {str(x).lower() for x in state.get("snowballQueried") or []}
    unassigned: dict[str, dict[str, Any]] = {
        str(k).lower(): v for k, v in (state.get("unassigned") or {}).items() if isinstance(v, dict)
    }

    accepted = restore_accepted_from_disk(args.min_games, args.max_games, args.per_bin)
    slots = remaining_slots(accepted, args.per_bin)
    print(
        f"Resumed {len(accepted)} accepted players; remaining slots="
        + ", ".join(f"{k}:{v}" for k, v in slots.items() if v),
        flush=True,
    )

    cached_candidates = load_json(CANDIDATES_PATH, None)
    verified: dict[str, dict[str, Any]]
    if isinstance(cached_candidates, dict) and cached_candidates.get("verified"):
        verified = {k.lower(): v for k, v in cached_candidates["verified"].items()}
        print(f"Loaded {len(verified)} cached verified candidates.", flush=True)
    else:
        names = discover_tournament_usernames(client)
        names.update(discover_top_blitz(client))
        verified = verify_profiles(client, names)
        grouped = group_candidates(verified, args.seed)
        thin = [b for b in BIN_NAMES if len(grouped[b]) < max(args.per_bin * 6, 20)]
        if thin:
            extra = snowball_for_bins(client, verified, thin, snowball_queried, args.per_bin)
            if extra:
                verified.update(verify_profiles(client, extra))
                grouped = group_candidates(verified, args.seed)
                thin = [b for b in BIN_NAMES if len(grouped[b]) < max(args.per_bin * 4, 12)]
                if thin:
                    extra2 = snowball_for_bins(client, verified, thin, snowball_queried, args.per_bin)
                    if extra2:
                        verified.update(verify_profiles(client, extra2))
        atomic_write_json(
            CANDIDATES_PATH,
            {
                "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "seed": args.seed,
                "verified": verified,
            },
        )
        atomic_write_json(
            STATE_PATH,
            {
                "attempted": sorted(attempted),
                "failed": sorted(failed),
                "snowballQueried": sorted(snowball_queried),
                "unassigned": unassigned,
            },
        )

    grouped = group_candidates(verified, args.seed)
    print("Verified candidate counts by profile bin:", flush=True)
    for name in BIN_NAMES:
        print(f"  {name:>10}: {len(grouped[name])}", flush=True)

    if args.dry_run_discovery:
        print("Dry-run discovery complete (no full game downloads).", flush=True)
        return 0

    accepted_names = {p["username"].lower() for p in accepted}

    def persist_progress() -> None:
        write_roster(accepted, args.seed, args.per_bin)
        atomic_write_json(
            STATE_PATH,
            {
                "attempted": sorted(attempted),
                "failed": sorted(failed),
                "snowballQueried": sorted(snowball_queried),
                "unassigned": unassigned,
            },
        )

    def try_assign_cached_unassigned(bin_name: str) -> bool:
        """Accept a previously downloaded player whose train-only targetElo lands in bin_name."""
        slots_now = remaining_slots(accepted, args.per_bin)
        if slots_now.get(bin_name, 0) <= 0:
            return False
        for low, meta in list(unassigned.items()):
            if low in accepted_names or low in failed:
                continue
            if meta.get("targetBin") != bin_name:
                continue
            username = str(meta.get("username") or low)
            cache_path = PLAYERS_DIR / player_filename(username)
            if not cache_path.exists():
                continue
            games = json.loads(cache_path.read_text(encoding="utf-8"))
            evaluated = evaluate_player_games(games, max_games=args.max_games, min_games=args.min_games)
            if evaluated is None:
                failed.add(low)
                unassigned.pop(low, None)
                continue
            if evaluated["targetBin"] != bin_name:
                meta["targetBin"] = evaluated["targetBin"]
                meta["targetElo"] = evaluated["targetElo"]
                continue
            entry = roster_entry_from_eval(
                username,
                int(meta.get("profileElo") or evaluated["targetElo"]),
                bin_name,
                evaluated,
            )
            accepted.append(entry)
            accepted_names.add(low)
            unassigned.pop(low, None)
            print(
                f"  ACCEPT cached {username} -> {bin_name} targetElo={entry['targetElo']} "
                f"games={entry['totalGames']} train/test={entry['trainGames']}/{entry['testGames']}",
                flush=True,
            )
            persist_progress()
            return True
        return False

    persist_progress()

    for bin_name in BIN_NAMES:
        while remaining_slots(accepted, args.per_bin)[bin_name] > 0:
            if try_assign_cached_unassigned(bin_name):
                continue
            slots = remaining_slots(accepted, args.per_bin)
            candidates = [
                c
                for c in grouped[bin_name]
                if c["username"].lower() not in accepted_names
                and c["username"].lower() not in failed
                and c["username"].lower() not in unassigned
            ]
            if not candidates:
                # Last-chance snowball for this bin.
                extra = snowball_for_bins(client, verified, [bin_name], snowball_queried, args.per_bin)
                if extra:
                    verified.update(verify_profiles(client, extra))
                    grouped = group_candidates(verified, args.seed)
                    atomic_write_json(
                        CANDIDATES_PATH,
                        {
                            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                            "seed": args.seed,
                            "verified": verified,
                        },
                    )
                    candidates = [
                        c
                        for c in grouped[bin_name]
                        if c["username"].lower() not in accepted_names
                        and c["username"].lower() not in failed
                        and c["username"].lower() not in unassigned
                    ]
            if not candidates:
                print(f"Unable to fill bin {bin_name}: no remaining candidates.", flush=True)
                persist_progress()
                return 1

            cand = candidates[0]
            username = cand["username"]
            low = username.lower()
            attempted.add(low)
            print(
                f"[{bin_name} need {slots[bin_name]}] trying {username} "
                f"(profile {cand['profileElo']}, {cand['blitzGames']} blitz games)",
                flush=True,
            )

            cache_path = PLAYERS_DIR / player_filename(username)
            evaluated = None
            if cache_path.exists():
                games = json.loads(cache_path.read_text(encoding="utf-8"))
                evaluated = evaluate_player_games(games, max_games=args.max_games, min_games=args.min_games)
                if evaluated is None:
                    print(f"  cached file for {username} has <{args.min_games} games; re-downloading", flush=True)

            if evaluated is None:
                try:
                    games = download_player_games(client, username)
                except urllib.error.HTTPError as err:
                    print(f"  download failed HTTP {err.code}", flush=True)
                    failed.add(low)
                    persist_progress()
                    continue
                evaluated = evaluate_player_games(games, max_games=args.max_games, min_games=args.min_games)
                if evaluated is None:
                    print(
                        f"  skip {username}: only {len(dedupe_sort_cap(games, args.max_games))} eligible games",
                        flush=True,
                    )
                    failed.add(low)
                    persist_progress()
                    continue
                atomic_write_json(cache_path, evaluated["capped"])

            assigned = assign_zero_leakage_bin(
                int(evaluated["targetElo"]),
                bin_name,
                remaining_slots(accepted, args.per_bin),
            )
            if assigned is None:
                print(
                    f"  hold {username}: targetElo={evaluated['targetElo']} "
                    f"({evaluated['targetBin']}) drifted out of {bin_name} / adjacent open bins",
                    flush=True,
                )
                unassigned[low] = {
                    "username": username,
                    "profileElo": int(cand["profileElo"]),
                    "targetElo": int(evaluated["targetElo"]),
                    "targetBin": evaluated["targetBin"],
                }
                persist_progress()
                continue

            entry = roster_entry_from_eval(username, int(cand["profileElo"]), assigned, evaluated)
            accepted.append(entry)
            accepted_names.add(low)
            unassigned.pop(low, None)
            print(
                f"  ACCEPT {username} -> {assigned} targetElo={entry['targetElo']} "
                f"games={entry['totalGames']} train/test={entry['trainGames']}/{entry['testGames']}",
                flush=True,
            )
            persist_progress()

    write_roster(accepted, args.seed, args.per_bin)
    print(f"Roster complete: {len(accepted)} players -> {ROSTER_PATH}", flush=True)
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Collect the 55-player full-game Lichess roster")
    p.add_argument("--per-bin", type=int, default=5)
    p.add_argument("--max-games", type=int, default=1000)
    p.add_argument("--min-games", type=int, default=800)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--dry-run-discovery", action="store_true")
    p.add_argument("--self-test", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.self_test:
        run_self_test()
        return 0
    if args.per_bin <= 0 or args.max_games < 2 or args.min_games <= 0:
        print("Invalid --per-bin / --max-games / --min-games", file=sys.stderr)
        return 2
    return collect(args)


if __name__ == "__main__":
    raise SystemExit(main())
