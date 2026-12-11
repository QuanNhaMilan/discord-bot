import json
import os
import re

import discord
from dotenv import load_dotenv

load_dotenv()

# Set up only the intents this bot actually uses
intents = discord.Intents(
    guilds=True,
    members=True,          # Must be enabled in Dev Portal (Server Members Intent)
    guild_messages=True,
    message_content=True,  # Must be enabled in Dev Portal
)

# ==========================================
# CONSTANTS & ENV-DRIVEN CONFIG
# ==========================================
BLUR_ROLE_ID = int(os.getenv("BLUR_ROLE_ID", "0") or 0)
PRUNE_ROLE_ID = int(os.getenv("PRUNE_ROLE_ID", "0") or 0)
ALT_TOPIC_ROLE_ID = int(os.getenv("ALT_TOPIC_ROLE_ID", "0") or 0)
ARCHIVE_PRUNE_GUILD_ID = int(os.getenv("ARCHIVE_PRUNE_GUILD_ID", "0") or 0)

ALT_TOPIC_EMOJIS = {
    e for e in os.getenv("ALT_TOPIC_EMOJIS", "🎬").split() if e
}

_DEFAULT_ROLE_CATEGORIES = {
    "games": {
        "title": "🎮 Games",
        "placeholder": "Choose what games you're interested in...",
        "roles": [
            ("Game A", "100000000000000001"),
            ("Game B", "100000000000000002"),
            ("Game C", "100000000000000003"),
        ],
    },
    "topics": {
        "title": "🎨 Topics & Media",
        "placeholder": "Choose your interests...",
        "roles": [
            ("3D & CGI", "100000000000000010", "🧊"),
            ("Animation & Video", "100000000000000011", "🎬"),
            ("Architecture", "100000000000000012", "🏛️"),
            ("Photography", "100000000000000013", "📷"),
            ("Pixel Art", "100000000000000014", "👾"),
        ],
    },
    "music": {
        "title": "🎵 Music",
        "placeholder": "Choose your favorite genres...",
        "roles": [
            ("Electronic", "100000000000000020"),
            ("R&B", "100000000000000021"),
            ("Rock", "100000000000000022"),
        ],
    },
}


def _load_role_categories() -> dict:
    project_root = os.path.dirname(os.path.dirname(__file__))
    roles_path = os.getenv("ROLES_CONFIG_PATH", os.path.join(project_root, "roles.json"))
    if os.path.exists(roles_path):
        try:
            with open(roles_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and data:
                return data
        except (OSError, json.JSONDecodeError) as e:
            print(f"[config] Failed to load {roles_path}, using placeholder roles: {e}")
    return _DEFAULT_ROLE_CATEGORIES


ROLE_CATEGORIES = _load_role_categories()


def _parse_role(entry: tuple | list) -> tuple[str, str, str | None]:
    if len(entry) >= 3:
        return entry[0], str(entry[1]), entry[2]
    return entry[0], str(entry[1]), None


# Auto-built from ROLE_CATEGORIES (excludes ALT_TOPIC_ROLE_ID since ALT_TOPIC_EMOJIS handles it)
EMOJI_TRAIT_MAP: dict[str, int] = {
    emoji: int(rid)
    for cat in ROLE_CATEGORIES.values()
    for _, rid, emoji in map(_parse_role, cat["roles"])
    if emoji and int(rid) != ALT_TOPIC_ROLE_ID
}

# Matches raw social domains AND fixed/alternative embed domains (used for BLUR_ROLE_ID)
SOCIAL_LINK_RE = re.compile(
    r'https?://(?:'
    r'(?:[a-z0-9-]+\.)?(?:twitter\.com|x\.com|fixvx\.com|vxtwitter\.com|fxtwitter\.com|fixupx\.com|twittpr\.com)|'
    r'(?:[a-z0-9-]+\.)?(?:tiktok\.com|tnktok\.com|kktiktok\.com|vxtiktok\.com|fxtiktok\.com)|'
    r'(?:[a-z0-9-]+\.)?(?:instagram\.com|toinstagram\.com|ddinstagram\.com|kkinstagram\.com|eeinstagram\.com|vxinstagram\.com)|'
    r'(?:[a-z0-9-]+\.)?(?:reddit\.com|vxreddit\.com|rxddit\.com|ddreddit\.com)'
    r')',
    re.IGNORECASE,
)

# Matches Twitter/X & Twitter-fixer status URLs
TWEET_URL_RE = re.compile(
    r'https?://(?:[a-z0-9-]+\.)?(?:twitter\.com|x\.com|fixvx\.com|vxtwitter\.com|fxtwitter\.com|fixupx\.com|twittpr\.com)/([^/\s<>|]+)/status/(\d+)[^\s<>|)]*',
    re.IGNORECASE,
)

TWEET_FIXER_URL_RE = re.compile(
    r'https?://(?:[a-z0-9-]+\.)?(?:fixvx\.com|vxtwitter\.com|fxtwitter\.com|fixupx\.com|twittpr\.com)/([^/\s<>|]+)/status/(\d+)[^\s<>|)]*',
    re.IGNORECASE,
)

# Matches tnktok URLs for restricted-embed fallback detection
TNKTOK_URL_RE = re.compile(r'https?://(?:[a-z0-9-]+\.)?tnktok\.com[^\s<>|)]*', re.IGNORECASE)

DISCORDBOT_UA = "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)"
BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

DEAD_TWEET_KEYWORDS = (
    "failed to scan your link",
    "private/suspended account",
    "deleted tweet",
    "tweet not found",
    "post not found",
    "could not find",
    "post is unavailable",
    "this post is unavailable",
    "account suspended",
    "has been suspended",
    "unable to fetch",
)

# Phrases that indicate tnktok failed / blocked a video due to age or login restrictions
TIKTOK_STRICT_BLOCK_KEYWORDS = (
    "age-restricted",
    "age restricted",
    "age restriction",
    "age gate",
    "sign in to confirm",
    "log in to view",
    "login required",
    "content isn't available",
    "content is unavailable",
    "video is unavailable",
    "blocked",
)

TIKTOK_NO_MEDIA_BLOCK_KEYWORDS = TIKTOK_STRICT_BLOCK_KEYWORDS + (
    "18+",
    "mature",
    "sensitive",
    "inappropriate",
    "restricted",
    "unavailable",
    "could not",
    "unable to",
    "failed",
    "error",
)

# Matches nickname opt-out filters like "Alex [-🎬📷]"
BLACKLIST_RE = re.compile(r'\[-(.*?)\]')

MIME_MAP = {
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    "mp4": "video/mp4",
    "webm": "video/webm",
}

EMBEDDABLE_MEDIA_EXTS = {"jpg", "jpeg", "png", "gif", "webp", "mp4", "webm", "mov"}

MEDIA_CACHE_TTL = 60 * 60 * 24 * 7  # 7 days
MEDIA_CACHE_MAX = 500

SUPPRESS_MAX_ATTEMPTS = 10
SUPPRESS_CHECK_INTERVALS = (1.0, 1.5, 2.5, 5.0)  # Checks at t=1.0s, 2.5s, 5.0s, 10.0s