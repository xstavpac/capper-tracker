#!/usr/bin/env python3
"""
BettingView starter bot

Watches the Telegram channels you follow and forwards each pick line, as plain
text, to your own BettingView ledger. BettingView's parser reads the picks, the
same parser Catalog Import uses, so this script never has to understand a bet.
No AI key and nothing to pay for.

One time setup
  1. Install Python 3.9 or newer, then:   pip install telethon requests
  2. Get a free Telegram api_id and api_hash at https://my.telegram.org
     (log in, then "API development tools").
  3. On BettingView, open Catalog Import and press "Set up my bot". Make a token
     and copy it. It is shown once.
  4. Fill in the SETTINGS block below (or set the environment variables).

Run it
  python bettingview_starter_bot.py --test "Celtics ML"   send one test pick
  python bettingview_starter_bot.py --dry-run             show what it would send
  python bettingview_starter_bot.py                       run for real

The first real run asks for your Telegram phone number and the login code
Telegram sends you. That logs this script in as you, so it can read the
channels you already follow. The session is saved next to the script.
"""

import argparse
import asyncio
import os
import re
import sys
import time

import requests

# =============================================================================
# SETTINGS. Edit these.
# =============================================================================

# Your BettingView token (starts with bv_live_). Safer as an environment
# variable than written here: set BETTINGVIEW_TOKEN before you run the script.
BETTINGVIEW_TOKEN = os.environ.get("BETTINGVIEW_TOKEN", "")

# From https://my.telegram.org
TELEGRAM_API_ID = int(os.environ.get("TELEGRAM_API_ID", "0"))
TELEGRAM_API_HASH = os.environ.get("TELEGRAM_API_HASH", "")

# Which channels to watch, and the capper name each one's picks go under.
# The key is the channel's @username (or its numeric id).
# "league" is optional: put it in front of every pick from that channel when
# the channel only posts one league, e.g. "NCAAB" for a college hoops channel.
CHANNELS = {
    "@example_capper_channel": {"capper": "Example Capper", "league": None},
    # "@another_channel":    {"capper": "Another Capper", "league": "NBA"},
}

# A line that is only one of these words (emoji and "picks"/"plays" around it
# are fine) starts a section. Every pick under it gets that league in front,
# until a blank line or the next section. Add your cappers' own headers here.
LEAGUE_HEADERS = {
    "nfl": "NFL",
    "nba": "NBA",
    "mlb": "MLB",
    "nhl": "NHL",
    "wnba": "WNBA",
    "cbb": "NCAAB",
    "ncaab": "NCAAB",
    "ncaam": "NCAAB",
    "college basketball": "NCAAB",
    "college hoops": "NCAAB",
    "cfb": "NCAAF",
    "ncaaf": "NCAAF",
    "college football": "NCAAF",
}

# Lines that contain any of these words are skipped (recaps, ads, chatter).
SKIP_WORDS = [
    "tonight's card", "today's card", "todays card",
    "recap", "results", "record", "promo", "discount", "subscribe", "join",
    "vip", "giveaway", "dm me", "link in bio", "http", "t.me/",
]

# Lines that start with these are skipped. Graded recap lines usually do.
SKIP_PREFIXES = ["✅", "❌", "➖", "🟢", "🔴"]

# Lines that are only one of these are skipped (labels, not picks).
SKIP_EXACT = ["play of the day", "pick of the day", "best bets", "full card", "potd", "gl", "good luck"]

# Picks the API does not take. These lines are skipped instead of sent.
SKIP_PARLAYS = True  # lines with "MLP", "parlay", or "A + B"

MIN_LINE_CHARS = 3
MAX_LINE_CHARS = 500  # the API's limit for one pick's text

# What happens to an edited Telegram post. Off by default: a capper editing a
# post to mark it "✅" would otherwise be sent again.
HANDLE_EDITS = False

# =============================================================================
# Below here you shouldn't need to change anything.
# =============================================================================

ENDPOINT = "https://www.bettingview.app/api/v1/picks"
MAX_PICKS_PER_REQUEST = 50
TEST_CAPPER = "Bot test"

LEAGUE_CODE_AT_START = re.compile(r"^(NFL|NBA|MLB|NHL|NCAAF|NCAAB|NCAAM|WNBA|CBB|CFB)\b", re.I)
LEADING_JUNK = re.compile(r"^[\s\-–—•·*>#|~_.]+|^\d{1,2}[.)]\s+")
EMOJI = re.compile(
    "[\U0001F000-\U0001FAFF\U00002600-\U000027BF\U0001F1E6-\U0001F1FF\u2B50\u2B55\u203C\u2049\uFE0F\u200D]"
)
PARLAY = re.compile(r"\bmlp\b|\bparlay\b|\s\+\s", re.I)


def clean_line(raw):
    """Trim bullets, numbering and decoration so the parser sees the pick."""
    line = EMOJI.sub(" ", raw)
    line = LEADING_JUNK.sub("", line)
    line = re.sub(r"\s+", " ", line).strip()
    return line


def header_league(line):
    """'🏀 CBB Picks 🏀' -> 'NCAAB'. None if the line is not a section header."""
    core = re.sub(r"[^a-z0-9' ]+", " ", line.lower())
    core = re.sub(r"\b(picks?|plays?|bets?|card)\b", " ", core)
    core = re.sub(r"\s+", " ", core).strip()
    return LEAGUE_HEADERS.get(core)


def should_skip(line):
    low = line.lower()
    if len(line) < MIN_LINE_CHARS or len(line) > MAX_LINE_CHARS:
        return True
    if low in SKIP_EXACT:
        return True
    if any(w in low for w in SKIP_WORDS):
        return True
    if any(line.startswith(p) for p in SKIP_PREFIXES):
        return True
    if SKIP_PARLAYS and PARLAY.search(line):
        return True
    # A line with no letters is never a pick ("+3.2u", "-----").
    if not re.search(r"[a-z]", low):
        return True
    return False


def post_to_lines(text, channel_league=None):
    """Split one Telegram post into pick lines, each with its league in front when known."""
    picks = []
    section = None
    for raw in text.splitlines():
        if not raw.strip():
            section = None  # a blank line ends a section
            continue
        stripped_raw = raw.lstrip()
        if any(stripped_raw.startswith(p) for p in SKIP_PREFIXES):
            continue  # graded recap lines, checked before emoji are cleaned off
        line = clean_line(raw)
        if not line:
            continue
        league = header_league(line)
        if league:
            section = league
            continue
        if should_skip(line):
            continue
        prefix = section or channel_league
        if prefix and not LEAGUE_CODE_AT_START.match(line):
            line = f"{prefix} {line}"
        picks.append(line)
    return picks


def send(capper, items, dry_run=False):
    """items: list of (client_id, text). Prints one result per pick."""
    if not items:
        return
    for i in range(0, len(items), MAX_PICKS_PER_REQUEST):
        chunk = items[i : i + MAX_PICKS_PER_REQUEST]
        body = {"capper": capper, "picks": [{"client_id": cid, "text": t} for cid, t in chunk]}
        if dry_run:
            print(f"[dry run] {capper}:")
            for cid, t in chunk:
                print(f"    {t}")
            continue
        post_with_retries(body)


def post_with_retries(body, attempts=4):
    headers = {"Authorization": f"Bearer {BETTINGVIEW_TOKEN}", "Content-Type": "application/json"}
    for attempt in range(attempts):
        try:
            res = requests.post(ENDPOINT, json=body, headers=headers, timeout=60)
        except requests.RequestException as err:
            print(f"Couldn't reach BettingView ({err}). Retrying.")
            time.sleep(5 * (attempt + 1))
            continue
        if res.status_code == 200:
            for r in res.json()["results"]:
                note = r.get("reason", "")
                pick = r.get("pick") or {}
                game = pick.get("game") or {}
                where = f"{game.get('away')} @ {game.get('home')}" if game else ""
                print(f"  {r['status']:<13} {r['client_id']}  {note or where}")
            return
        if res.status_code == 401:
            sys.exit("BettingView says the token is missing, wrong or revoked. Make a new one on Catalog Import.")
        if res.status_code == 400:
            print("BettingView refused the request:", res.json().get("detail", ""))
            return
        if res.status_code == 429:
            wait = int(res.headers.get("Retry-After", "15"))
            print(f"Sending too fast. Waiting {wait}s.")
            time.sleep(wait)
            continue
        # 503 or anything else: nothing was saved, safe to send the same client_ids again.
        print(f"BettingView answered {res.status_code}. Retrying.")
        time.sleep(10 * (attempt + 1))
    print("Gave up on this post after several tries.")


def send_test(text):
    cid = f"test-{int(time.time())}"
    print(f"Sending a test pick under the capper '{TEST_CAPPER}': {text}")
    post_with_retries({"capper": TEST_CAPPER, "picks": [{"client_id": cid, "text": text}]})
    print("Now look at the Set up my bot panel on Catalog Import. It shows the pick when it lands.")


def check_settings(need_telegram):
    missing = []
    if not BETTINGVIEW_TOKEN.startswith("bv_live_"):
        missing.append("BETTINGVIEW_TOKEN (starts with bv_live_)")
    if need_telegram and (not TELEGRAM_API_ID or not TELEGRAM_API_HASH):
        missing.append("TELEGRAM_API_ID and TELEGRAM_API_HASH")
    if need_telegram and not CHANNELS:
        missing.append("at least one channel in CHANNELS")
    if missing:
        sys.exit("Fill in: " + ", ".join(missing))


async def watch(dry_run):
    from telethon import TelegramClient, events, utils

    client = TelegramClient("bettingview_bot", TELEGRAM_API_ID, TELEGRAM_API_HASH)
    await client.start()
    watched = {}
    for key, cfg in CHANNELS.items():
        entity = await client.get_entity(key)
        watched[utils.get_peer_id(entity)] = cfg
        print(f"Watching {key} as '{cfg['capper']}'")

    async def on_post(event):
        cfg = watched.get(event.chat_id)
        if not cfg or not event.raw_text:
            return
        lines = post_to_lines(event.raw_text, cfg.get("league"))
        items = [(f"tg-{event.chat_id}-{event.id}-{n}", t) for n, t in enumerate(lines, 1)]
        send(cfg["capper"], items, dry_run)

    chats = list(CHANNELS.keys())
    client.add_event_handler(on_post, events.NewMessage(chats=chats))
    if HANDLE_EDITS:
        client.add_event_handler(on_post, events.MessageEdited(chats=chats))
    print("Running. Press Ctrl+C to stop.")
    await client.run_until_disconnected()


def main():
    ap = argparse.ArgumentParser(description="Forward capper picks from Telegram to BettingView.")
    ap.add_argument("--test", metavar="PICK", help='send one test pick, e.g. --test "Celtics ML"')
    ap.add_argument("--dry-run", action="store_true", help="print what would be sent, send nothing")
    ap.add_argument("--try-text", metavar="FILE", help="split a saved post (text file) and print the lines")
    args = ap.parse_args()

    if args.try_text:
        with open(args.try_text, encoding="utf-8") as f:
            for line in post_to_lines(f.read()):
                print(line)
        return
    if args.test:
        check_settings(need_telegram=False)
        send_test(args.test)
        return
    check_settings(need_telegram=True)
    asyncio.run(watch(args.dry_run))


if __name__ == "__main__":
    main()
