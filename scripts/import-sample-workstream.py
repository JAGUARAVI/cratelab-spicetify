#!/usr/bin/env python3
"""Merge accepted sampling-workstream manifests into the Core override register.

The four sourcing workstreams use slightly different manifest schemas. This
script normalises them into `docs/core-sample-overrides.json` entries:

  sourceFile, sha256, license, author, source, sourceUrl, licenseUrl,
  attribution, and optional bpm/key/rootNote/tags/description overrides.

It only stages intake paths and hashes. Run `scripts/bundle-real-samples.py`
afterwards to convert the audited 48 kHz/24-bit masters to the bundled
44.1 kHz/16-bit format and rewrite the hashes.

Usage:
  python3 scripts/import-sample-workstream.py --workstream keys-mallets --dry-run
  python3 scripts/import-sample-workstream.py --workstream keys-mallets --apply
"""

from __future__ import annotations

import argparse
import json
import os
from typing import Any

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OVERRIDES_PATH = os.path.join(ROOT, "docs", "core-sample-overrides.json")
GENERATED_PATH = os.path.join(ROOT, "src", "library", "packs", "core", "generated.ts")


def load_targets() -> dict[str, dict[str, Any]]:
    targets: dict[str, dict[str, Any]] = {}
    with open(GENERATED_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line.startswith('{"id":'):
                continue
            try:
                obj = json.loads(line.rstrip(","))
            except json.JSONDecodeError:
                continue
            if obj.get("id"):
                targets[obj["id"]] = obj
    return targets


def dedupe(values: list[str]) -> list[str]:
    out: list[str] = []
    for value in values:
        value = (value or "").strip()
        if value and value not in out:
            out.append(value)
    return out


def licence_priority(licenses: list[str]) -> str:
    if "CC-BY-4.0" in licenses:
        return "CC-BY-4.0"
    if "CC-BY-3.0" in licenses:
        return "CC-BY-3.0"
    if "CC0-1.0" in licenses:
        return "CC0-1.0"
    if "public-domain" in licenses:
        return "public-domain"
    raise SystemExit(f"No supported licence in {licenses}")


def cc_url(license_name: str) -> str:
    return {
        "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
        "CC-BY-3.0": "https://creativecommons.org/licenses/by/3.0/",
        "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
        "public-domain": "https://creativecommons.org/publicdomain/mark/1.0/",
    }[license_name]


def complete_attribution(entry: dict[str, Any]) -> dict[str, Any]:
    """Make CC-BY credits satisfy attribution + modification + licence-link rules."""
    license_name = entry.get("license", "")
    if not license_name.startswith("CC-BY"):
        return entry
    attribution = (entry.get("attribution") or "").strip()
    if not attribution:
        attribution = f"{entry.get('author', 'Unknown')} — {entry.get('source', '')}".strip()
    if not attribution.endswith((".", "!", "?")):
        attribution += "."
    license_url = entry.get("licenseUrl") or cc_url(license_name)
    if license_url not in attribution:
        attribution = f"{attribution} Licence: {license_url}."
    lowered = attribution.lower()
    if "converted to the bundled" not in lowered:
        if "changes:" not in lowered and "modified" not in lowered and "changed" not in lowered:
            attribution = (
                f"{attribution} Changes: edited for DAWgify (trimmed, filtered, faded, mixed) "
                "and converted to the bundled 44.1 kHz/16-bit format. No endorsement by the "
                "author is implied."
            )
        else:
            attribution = (
                f"{attribution} Converted to the bundled 44.1 kHz/16-bit format for DAWgify."
            )
    entry["attribution"] = attribution
    return entry


def keys_entry(item: dict[str, Any]) -> dict[str, Any] | None:
    if item.get("status") != "REPLACED":
        return None
    src = item["source"]
    output = item["output"]
    entry: dict[str, Any] = {
        "sourceFile": f"samples/incoming/keys-mallets/{item['outputFile']}",
        "sha256": output["sha256"],
        "license": src["license"],
        "author": src["author"],
        "source": src["collection"],
        "sourceUrl": src.get("pageUrl") or src.get("directUrl"),
        "licenseUrl": src.get("licenseUrl") or cc_url(src["license"]),
        "attribution": item.get("attributionText"),
    }
    if item.get("note"):
        entry["description"] = item["note"]
    return complete_attribution(entry)


def strings_entry(item: dict[str, Any]) -> dict[str, Any] | None:
    if item.get("status") != "READY" or item.get("optional"):
        return None
    sources = item.get("sources") or []
    if not sources:
        raise SystemExit(f"{item['assetId']}: no sources")
    licenses = [s.get("license", "") for s in sources]
    license_name = licence_priority(licenses)
    author = "; ".join(dedupe([s.get("author", "") for s in sources]))
    source = "; ".join(dedupe([s.get("collection", "") for s in sources]))
    attribution = " ".join(dedupe([s.get("attribution", "") for s in sources]))
    source_url = (
        sources[0].get("pageUrl")
        or sources[0].get("page")
        or sources[0].get("record")
        or sources[0].get("url")
    )
    license_url = next(
        (s.get("licenseUrl") for s in sources if s.get("license") == license_name),
        cc_url(license_name),
    )
    entry: dict[str, Any] = {
        "sourceFile": f"samples/incoming/strings-brass-vocals/{item['file']}",
        "sha256": item["sha256"],
        "license": license_name,
        "author": author,
        "source": source,
        "sourceUrl": source_url,
        "licenseUrl": license_url,
        "attribution": attribution or None,
    }
    if item.get("note"):
        entry["description"] = item["note"]
    key = (item.get("key") or "").strip()
    if "minor" in key.lower() or "major" in key.lower():
        entry["key"] = key
    return complete_attribution(entry)


def build(workstream: str, manifest: dict[str, Any], targets: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    entries: dict[str, dict[str, Any]] = {}
    source_register = manifest.get("sources", {})

    if workstream == "keys-mallets":
        items = manifest.get("items", [])
        for item in items:
            entry = keys_entry(item)
            if entry:
                entries[item["assetId"]] = entry
    elif workstream == "strings-brass-vocals":
        items = manifest.get("items", [])
        for item in items:
            entry = strings_entry(item)
            if entry:
                entries[item["assetId"]] = entry
    elif workstream == "loops-fx":
        for item in manifest.get("assets", []):
            if item.get("status") != "READY":
                continue
            srcs = [source_register[sid] for sid in item.get("sourceIds", []) if sid in source_register]
            if not srcs:
                raise SystemExit(f"{item['assetId']}: no registered sources")
            licenses = [s.get("license", "") for s in srcs]
            license_name = licence_priority(licenses)
            target = targets.get(item["assetId"], {})
            entry: dict[str, Any] = {
                "sourceFile": f"samples/incoming/loops-fx/{item['file']}",
                "sha256": item["sha256"],
                "license": license_name,
                "author": "; ".join(dedupe([s.get("author", "") for s in srcs])),
                "source": "; ".join(dedupe([s.get("title", "") for s in srcs])),
                "sourceUrl": srcs[0].get("sourceUrl"),
                "licenseUrl": next(
                    (s.get("licenseUrl") for s in srcs if s.get("license") == license_name),
                    cc_url(license_name),
                ),
                "attribution": item.get("attribution")
                or " ".join(dedupe([s.get("attribution", "") for s in srcs])),
                "bpm": item.get("musical", {}).get("bpm"),
                "key": item.get("musical", {}).get("key"),
                "tags": sorted(
                    set(target.get("tags", [])) | set(item.get("tags", []))
                ),
            }
            if item.get("description"):
                entry["description"] = item["description"]
            entries[item["assetId"]] = complete_attribution(entry)
    else:
        raise SystemExit(f"Unknown workstream: {workstream}")
    return entries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workstream", required=True, choices=["keys-mallets", "strings-brass-vocals", "loops-fx"])
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.apply and args.dry_run:
        raise SystemExit("Choose --apply or --dry-run, not both")

    manifest_path = os.path.join(ROOT, "samples", "incoming", args.workstream, "manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    targets = load_targets()
    entries = build(args.workstream, manifest, targets)

    missing = [asset_id for asset_id in entries if asset_id not in targets]
    if missing:
        raise SystemExit(f"asset ids not in generated.ts: {missing}")

    with open(OVERRIDES_PATH, "r", encoding="utf-8") as f:
        overrides = json.load(f)
    assets = overrides.setdefault("assets", {})
    for asset_id, entry in entries.items():
        previous = assets.get(asset_id)
        if previous and previous.get("sourceFile") != entry["sourceFile"]:
            print(f"replace {asset_id}: {previous.get('sourceFile')} -> {entry['sourceFile']}")
        assets[asset_id] = entry
    overrides["assets"] = dict(sorted(assets.items()))

    print(f"{args.workstream}: {len(entries)} accepted target(s); {len(assets)} total overrides")
    if args.apply:
        with open(OVERRIDES_PATH, "w", encoding="utf-8") as f:
            json.dump(overrides, f, indent=2)
            f.write("\n")
        print(f"wrote {OVERRIDES_PATH}")
    else:
        preview = {k: entries[k] for k in list(sorted(entries))[:3]}
        print(json.dumps(preview, indent=2, ensure_ascii=False)[:4000])


if __name__ == "__main__":
    main()
