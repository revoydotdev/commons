#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""String overrides for lemmy-ui's English translations.

Usage: forum-terms.py <en.json> [--config forum-ui.json] [--navbar <navbar.tsx>]

Run by build.sh against the cloned lemmy-translations submodule, before the image is
built. lemmy-ui generates its typed i18n keys from en.json (generate_translations.js),
so the overrides go through the same path as every stock string:

1. RENAMED: "Community"/"Communities" become the configured noun (default
   "Forum"/"Forums") in existing English values, so the rename holds on every page.
   Keys and {{placeholders}} are untouched.
2. ADDED: new keys the patched TSX looks up with I18NextService.i18n.t(). Only the
   English file is written; every other locale falls back to "en" by lemmy-ui's own
   fallbackLng, so nothing else needs translating.
3. With --navbar, the patched navbar.tsx has its __FORUM_PROPOSE_URL__ and
   __FORUM_SUPPORT_EMAIL__ placeholders replaced (the values are validated first).

Deployment wording lives in the JSON config (see forum-ui.example.json), not here.
Only en.json (and optionally navbar.tsx) is edited. Re-running is a no-op.
"""
import argparse
import json
import re
import sys

DEFAULTS = {
    "noun": "Forum",
    "nounPlural": "Forums",
    "siteTitle": "Member Forums",
    "introQuestion": "What\u2019s on your mind?",
    "notice": "Please let us know if anything is not working or could work better.",
    "supportName": "the forum administrators",
    "supportFeedback": "with any technical issues or feedback.",
    "supportEmail": "",
    "proposeUrl": "/create_community",
}

# Strings that carry deployment wording come from the config file (see
# forum-ui.example.json); {Forum}/{Forums}/{forum}/{forums} take the configured noun.
def build_added(cfg):
    return {
        "forum_site_title": cfg["siteTitle"],
        "view_all_posts_in_subscribed_forums": "View All Posts in Subscribed {Forums}",
        "view_forums_to_subscribe_to": "View {Forums} to Subscribe To",
        "construction_notice": cfg["notice"],
        "contact_support_at": "Contact " + cfg["supportName"] + " at",
        "contact_support_feedback": cfg["supportFeedback"],
        "jump_to_subscribed_forums": "Jump To Your Subscribed {Forums}",
        "request_to_create_new_forum": "Request to Create New {Forum}",
        "forum_intro_question": cfg["introQuestion"],
        "forum_intro_join": "Join the {Forums} below by viewing the list of {Forums} and subscribing, and then making a post or commenting on others.",
        "forum_intro_propose": "Want to propose a new topic of discussion? Click on the button below to request a new {forum}.",
        "sort_by": "Sort By",
        "oldest_first": "Oldest First",
        "newest_first": "Newest First",
        "most_active": "Most Active",
        "nav_view": "View",
        "nav_forums_to_subscribe_to": "{Forums} to Subscribe To",
        "nav_all_posts_in_subscribed_forums": "All Posts in Subscribed {Forums}",
        "nav_request": "Request",
        "nav_to_create_new_forum": "to Create New {Forum}",
        "create_post_pick_forum": "Posts are made from inside a {forum}. Open the {forum} you want to post in and use its Create a post button.",
        **COMPOSER,
    }


COMPOSER = {
    "pf_composer_placeholder": "Create a post",
    "pf_composer_title": "Title",
    "pf_composer_title_required": "A title of 3–200 characters is required",
    "pf_composer_body_placeholder": "Text (optional)",
    "pf_composer_body_too_long": "The post body is too long (50,000 characters max)",
    "pf_composer_url": "Link (optional)",
    "pf_composer_post": "Post",
    "pf_composer_cancel": "Cancel",
    "pf_composer_bold": "Bold",
    "pf_composer_italic": "Italic",
    "pf_composer_strike": "Strikethrough",
    "pf_composer_code": "Inline code",
    "pf_composer_link": "Link",
    "pf_composer_heading": "Heading",
    "pf_composer_bullets": "Bulleted list",
    "pf_composer_numbers": "Numbered list",
    "pf_composer_quote": "Quote",
    "pf_composer_codeblock": "Code block",
    "pf_composer_image": "Image",
    "pf_composer_add_url": "Add a link to share",
    "pf_composer_link_url": "Link address",
    "pf_composer_link_apply": "Apply",
    "pf_composer_link_remove": "Remove link",
    "pf_composer_discard_confirm": "Discard this post? Your draft will be deleted.",
    "pf_composer_upload_failed": "Image upload failed. Please try again.",
}


ap = argparse.ArgumentParser()
ap.add_argument("en_json")
ap.add_argument("--config")
ap.add_argument("--navbar")
args = ap.parse_args()

cfg = dict(DEFAULTS)
if args.config:
    with open(args.config, encoding="utf-8") as f:
        user = json.load(f)
    unknown = {k for k in user if not k.startswith("_")} - set(DEFAULTS)
    if unknown:
        sys.exit(f"forum-terms: unknown config keys: {sorted(unknown)}")
    cfg.update({k: v for k, v in user.items() if not k.startswith("_")})

for k, v in cfg.items():
    if not isinstance(v, str):
        sys.exit(f"forum-terms: config key {k!r} must be a string")
NOUN_RE = r"[A-Za-z][A-Za-z ]{0,30}"
if not re.fullmatch(NOUN_RE, cfg["noun"]) or not re.fullmatch(NOUN_RE, cfg["nounPlural"]):
    sys.exit("forum-terms: noun and nounPlural must be plain letters")

NOUN, NOUNS = cfg["noun"], cfg["nounPlural"]


def fill(text):
    return (
        text.replace("{Forums}", NOUNS[0].upper() + NOUNS[1:])
        .replace("{forums}", NOUNS[0].lower() + NOUNS[1:])
        .replace("{Forum}", NOUN[0].upper() + NOUN[1:])
        .replace("{forum}", NOUN[0].lower() + NOUN[1:])
    )


ADDED = {k: fill(v) for k, v in build_added(cfg).items()}

path = args.en_json
with open(path, encoding="utf-8") as f:
    data = json.load(f)

WORD = re.compile(r"\b([Cc])ommunit(y|ies)\b")
PLACEHOLDER = re.compile(r"(\{\{.*?\}\})")


def swap(m):
    base = NOUNS if m.group(2) == "ies" else NOUN
    first = base[0].upper() if m.group(1) == "C" else base[0].lower()
    return first + base[1:]


def rename(value):
    # Split on {{...}} so interpolation names are never rewritten.
    return "".join(
        part if part.startswith("{{") else WORD.sub(swap, part)
        for part in PLACEHOLDER.split(value)
    )


changed = 0
for key, value in data.items():
    if isinstance(value, str):
        new = rename(value)
        if new != value:
            data[key] = new
            changed += 1

added = 0
for key, value in ADDED.items():
    if key in data and data[key] != value:
        sys.exit(f"forum-terms: key {key!r} already exists with a different value; upstream clash")
    if key not in data:
        data[key] = value
        added += 1

with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
    f.write("\n")

# Count what now reads as the noun, not what changed, so a re-run is still a valid check.
noun_re = re.compile(r"(?i)\b(" + re.escape(NOUN) + "|" + re.escape(NOUNS) + r")\b")
renamed_strings = sum(1 for v in data.values() if isinstance(v, str) and noun_re.search(v))
print(f"forum-terms: renamed {changed} strings, added {added} keys in {path}")
if renamed_strings < 30:
    sys.exit("forum-terms: expected ~50 renamed strings; upstream en.json layout changed?")

if args.navbar:
    email, url = cfg["supportEmail"], cfg["proposeUrl"]
    SAFE = r"[^@\s\"'<>&\\]"
    if not re.fullmatch(SAFE + "+@" + SAFE + r"+\." + SAFE + "+", email):
        sys.exit("forum-terms: supportEmail must be set to a plain email address")
    if not re.fullmatch(r"(https?://|/)" + SAFE + "*", url):
        sys.exit("forum-terms: proposeUrl must be an http(s) URL or a path")
    with open(args.navbar, encoding="utf-8") as f:
        tsx = f.read()
    if "__FORUM_PROPOSE_URL__" not in tsx and email not in tsx:
        sys.exit("forum-terms: navbar.tsx has no placeholders; is navbar.patch applied?")
    tsx = tsx.replace("__FORUM_PROPOSE_URL__", url).replace("__FORUM_SUPPORT_EMAIL__", email)
    with open(args.navbar, "w", encoding="utf-8") as f:
        f.write(tsx)
    print("forum-terms: navbar placeholders filled")
