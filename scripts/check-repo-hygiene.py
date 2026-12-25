#!/usr/bin/env python3
"""Repository hygiene guardrail: UTF-8 no-BOM, LF line endings, and version parity.

Zero-dependency Python 3 (3.8-3.13) script enforcing AGENTS.md formatting and
monorepo version synchronization rules across Node, Rust, Android, and CITATION.cff.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

UTF8_BOM = b"\xef\xbb\xbf"
UTF16_BOMS: Tuple[bytes, ...] = (b"\xff\xfe", b"\xfe\xff")
UTF32_BOMS: Tuple[bytes, ...] = (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")
CRLF_EXEMPT_EXTENSIONS = frozenset({".bat", ".cmd"})

# Fallback classifications mirroring .gitattributes (used when git check-attr
# returns text=auto/unspecified or when checking files outside a git repo).
KNOWN_BINARY_EXTENSIONS = frozenset(
    {
        ".png",
        ".bin",
        ".zst",
        ".jpg",
        ".jpeg",
        ".gif",
        ".ico",
        ".webp",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
        ".eot",
        ".exe",
        ".dll",
        ".apk",
        ".msi",
        ".jar",
        ".zip",
        ".tar",
        ".gz",
        ".bz2",
        ".xz",
        ".7z",
        ".pdf",
        ".wasm",
        ".so",
        ".dylib",
        ".class",
        ".keystore",
        ".jks",
    }
)

KNOWN_TEXT_EXTENSIONS = frozenset(
    {
        ".sql",
        ".rs",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".json",
        ".jsonc",
        ".webmanifest",
        ".py",
        ".txt",
        ".css",
        ".html",
        ".md",
        ".yml",
        ".yaml",
        ".kt",
        ".kts",
        ".sh",
        ".properties",
        ".pro",
        ".ps1",
        ".xml",
        ".svg",
        ".toml",
        ".env",
        ".bat",
        ".cmd",
        ".cff",
        ".lock",
        ".manifest",
        ".conf",
        ".service",
        ".template",
        ".example",
        ".dockerfile",
    }
)

KNOWN_TEXT_FILENAMES = frozenset(
    {
        "gradlew",
        ".gitignore",
        ".gitattributes",
        ".dockerignore",
        ".prettierignore",
        "license",
        "dockerfile",
        "makefile",
        "pre-commit",
    }
)

JSON_VERSION_MANIFESTS: Tuple[str, ...] = (
    "package.json",
    "packages/contracts/package.json",
    "packages/remote-core/package.json",
    "services/api/package.json",
    "apps/web/package.json",
)

CARGO_WORKSPACE_MANIFEST = "Cargo.toml"
ANDROID_GRADLE_MANIFEST = "apps/android/app/build.gradle.kts"
CITATION_MANIFEST = "CITATION.cff"

ALL_VERSION_MANIFESTS: Tuple[str, ...] = (
    *JSON_VERSION_MANIFESTS,
    CARGO_WORKSPACE_MANIFEST,
    ANDROID_GRADLE_MANIFEST,
    CITATION_MANIFEST,
)


def list_tracked_files(root: Path) -> List[str]:
    result = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=str(root),
        capture_output=True,
        check=True,
    )
    entries = result.stdout.split(b"\x00")
    return [os.fsdecode(entry) for entry in entries if entry]


def load_git_attributes(
    root: Path, rel_paths: Sequence[str]
) -> Dict[str, Dict[str, str]]:
    """Query git check-attr for text, binary, and eol attributes if root is a git repo."""
    if not rel_paths or not (root / ".git").exists():
        return {}
    try:
        proc = subprocess.run(
            ["git", "check-attr", "-z", "--stdin", "text", "binary", "eol"],
            cwd=str(root),
            input=b"\x00".join(os.fsencode(p) for p in rel_paths) + b"\x00",
            capture_output=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return {}

    attrs: Dict[str, Dict[str, str]] = {}
    parts = proc.stdout.split(b"\x00")
    for idx in range(0, len(parts) - 2, 3):
        path = os.fsdecode(parts[idx])
        attr_name = os.fsdecode(parts[idx + 1])
        attr_value = os.fsdecode(parts[idx + 2])
        attrs.setdefault(path, {})[attr_name] = attr_value
    return attrs


def classify_file_kind(
    rel_path: str, git_attrs: Optional[Dict[str, str]] = None
) -> str:
    """Classify a path as 'binary', 'text', or 'auto'."""
    if git_attrs:
        if git_attrs.get("binary") == "set" or git_attrs.get("text") == "unset":
            return "binary"
        if git_attrs.get("text") == "set":
            return "text"

    path = Path(rel_path)
    name_lower = path.name.lower()
    suffix_lower = path.suffix.lower()

    if suffix_lower in KNOWN_BINARY_EXTENSIONS:
        return "binary"
    if (
        suffix_lower in KNOWN_TEXT_EXTENSIONS
        or name_lower in KNOWN_TEXT_FILENAMES
        or ".env." in name_lower
    ):
        return "text"
    return "auto"


def is_crlf_exempt(
    rel_path: str, git_attrs: Optional[Dict[str, str]] = None
) -> bool:
    if git_attrs and git_attrs.get("eol") == "crlf":
        return True
    return Path(rel_path).suffix.lower() in CRLF_EXEMPT_EXTENSIONS


def check_file_encoding(
    file_path: Path,
    display_path: str,
    git_attrs: Optional[Dict[str, str]] = None,
) -> Tuple[List[str], bool]:
    """Return (violations, skipped_as_binary) for a single file."""
    file_kind = classify_file_kind(display_path, git_attrs)
    if file_kind == "binary":
        return [], True

    data = file_path.read_bytes()
    if file_kind == "auto" and b"\x00" in data:
        return [], True

    violations: List[str] = []
    if data.startswith(UTF8_BOM):
        violations.append(
            f"UTF-8 BOM detected: {display_path} (must be UTF-8 without BOM)"
        )
        payload = data[len(UTF8_BOM) :]
    elif data.startswith(UTF32_BOMS):
        violations.append(
            f"Non-UTF-8 encoding detected (UTF-32 BOM): {display_path} "
            "(must be UTF-8 without BOM)"
        )
        return violations, False
    elif data.startswith(UTF16_BOMS):
        violations.append(
            f"Non-UTF-8 encoding detected (UTF-16 BOM): {display_path} "
            "(must be UTF-8 without BOM)"
        )
        return violations, False
    else:
        payload = data

    try:
        payload.decode("utf-8")
    except UnicodeDecodeError as exc:
        violations.append(
            f"Invalid UTF-8 encoding: {display_path} "
            f"(must be valid UTF-8: {exc.reason} at byte {exc.start})"
        )
        return violations, False

    if b"\x00" in payload:
        violations.append(
            f"NUL byte detected in text file: {display_path} "
            "(possible UTF-16/UTF-32 or binary data; must be UTF-8 text)"
        )
        return violations, False

    if not is_crlf_exempt(display_path, git_attrs):
        if b"\r\n" in payload:
            violations.append(
                f"CRLF line endings detected: {display_path} (must use pure LF)"
            )
        if b"\r" in payload.replace(b"\r\n", b""):
            violations.append(
                f"CR line endings detected: {display_path} (must use pure LF)"
            )

    return violations, False


def check_encoding(
    root: Path, files: Optional[Sequence[str]] = None
) -> Tuple[List[str], int, int]:
    """Check tracked or explicit files for strict UTF-8, no BOM, and pure LF.

    Returns (errors, scanned_text_count, skipped_binary_count).
    """
    explicit = files is not None
    candidates = list(files) if files is not None else list_tracked_files(root)
    resolved_root = root.resolve()

    errors: List[str] = []
    scanned_text = 0
    skipped_binary = 0
    existing_entries: List[Tuple[Path, str, bool]] = []

    for raw_path in candidates:
        path = Path(raw_path)
        full_path = path if path.is_absolute() else root / path
        try:
            display_path = full_path.resolve().relative_to(resolved_root).as_posix()
            in_root = True
        except ValueError:
            display_path = path.as_posix()
            in_root = False

        if full_path.is_symlink():
            continue
        if not full_path.exists():
            if explicit:
                errors.append(f"Missing file: {display_path}")
            continue
        if not full_path.is_file():
            continue

        existing_entries.append((full_path, display_path, in_root))

    attr_paths = [display_path for _, display_path, in_root in existing_entries if in_root]
    git_attrs_map = load_git_attributes(root, attr_paths)

    for full_path, display_path, in_root in existing_entries:
        git_attrs = git_attrs_map.get(display_path) if in_root else None
        file_errors, skipped = check_file_encoding(full_path, display_path, git_attrs)
        if skipped:
            skipped_binary += 1
        else:
            scanned_text += 1
            errors.extend(file_errors)

    return errors, scanned_text, skipped_binary


def parse_json_version(text: str) -> Optional[str]:
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None
    version = data.get("version")
    if isinstance(version, str) and version.strip():
        return version.strip()
    return None


def parse_cargo_workspace_version(text: str) -> Optional[str]:
    in_section = False
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("["):
            in_section = line == "[workspace.package]"
            continue
        if in_section:
            match = re.match(
                r"""^version\s*=\s*(?:"([^"]+)"|'([^']+)')\s*$""",
                line,
            )
            if match:
                value = match.group(1) or match.group(2)
                if value and value.strip():
                    return value.strip()
    return None


def parse_android_versions(text: str) -> Tuple[Optional[str], Optional[int]]:
    version_name: Optional[str] = None
    version_code: Optional[int] = None

    name_match = re.search(
        r'^\s*versionName\s*=\s*"([^"]+)"\s*(?://.*)?$',
        text,
        re.MULTILINE,
    )
    if name_match and name_match.group(1).strip():
        version_name = name_match.group(1).strip()

    code_match = re.search(
        r"^\s*versionCode\s*=\s*(-?\d+)\s*(?://.*)?$",
        text,
        re.MULTILINE,
    )
    if code_match:
        version_code = int(code_match.group(1))

    return version_name, version_code


def parse_citation_version(text: str) -> Optional[str]:
    match = re.search(
        r"""^version\s*:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*(?:#.*)?$""",
        text,
        re.MULTILINE,
    )
    if not match:
        return None
    value = match.group(1) or match.group(2) or match.group(3)
    return value.strip() if value and value.strip() else None


def check_versions(root: Path) -> Tuple[List[str], Dict[str, str], Optional[int]]:
    """Verify all 8 monorepo manifests declare the exact same version string."""
    errors: List[str] = []
    versions: Dict[str, str] = {}
    android_version_code: Optional[int] = None

    for rel_path in JSON_VERSION_MANIFESTS:
        manifest_path = root / rel_path
        if not manifest_path.is_file():
            errors.append(f"Missing manifest: {rel_path}")
            continue
        version = parse_json_version(manifest_path.read_text(encoding="utf-8"))
        if not version:
            errors.append(f"Failed to parse valid version string from {rel_path}")
        else:
            versions[rel_path] = version

    cargo_path = root / CARGO_WORKSPACE_MANIFEST
    if not cargo_path.is_file():
        errors.append(f"Missing manifest: {CARGO_WORKSPACE_MANIFEST}")
    else:
        cargo_version = parse_cargo_workspace_version(
            cargo_path.read_text(encoding="utf-8")
        )
        if not cargo_version:
            errors.append(
                f"Failed to parse [workspace.package].version from {CARGO_WORKSPACE_MANIFEST}"
            )
        else:
            versions[CARGO_WORKSPACE_MANIFEST] = cargo_version

    android_path = root / ANDROID_GRADLE_MANIFEST
    if not android_path.is_file():
        errors.append(f"Missing manifest: {ANDROID_GRADLE_MANIFEST}")
    else:
        version_name, version_code = parse_android_versions(
            android_path.read_text(encoding="utf-8")
        )
        android_version_code = version_code
        if not version_name:
            errors.append(
                f"Failed to parse versionName from {ANDROID_GRADLE_MANIFEST}"
            )
        else:
            versions[ANDROID_GRADLE_MANIFEST] = version_name
        if version_code is None or version_code <= 0:
            errors.append(
                f"Invalid Android versionCode in {ANDROID_GRADLE_MANIFEST}: "
                f"expected positive integer, got {version_code!r}"
            )

    citation_path = root / CITATION_MANIFEST
    if not citation_path.is_file():
        errors.append(f"Missing manifest: {CITATION_MANIFEST}")
    else:
        citation_version = parse_citation_version(
            citation_path.read_text(encoding="utf-8")
        )
        if not citation_version:
            errors.append(f"Failed to parse version from {CITATION_MANIFEST}")
        else:
            versions[CITATION_MANIFEST] = citation_version

    unique_versions = sorted(set(versions.values()))
    if len(unique_versions) > 1:
        details = ", ".join(f"{path}={ver}" for path, ver in versions.items())
        errors.append(
            f"Version mismatch across manifests ({', '.join(unique_versions)}): {details}"
        )

    return errors, versions, android_version_code


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Check repository hygiene: UTF-8 without BOM, pure LF line endings "
            "(exempting .bat/.cmd), and synchronized monorepo versions."
        )
    )
    parser.add_argument(
        "--encoding",
        action="store_true",
        help="Run UTF-8 no-BOM and LF line-ending checks.",
    )
    parser.add_argument(
        "--versions",
        action="store_true",
        help="Run monorepo version synchronization checks across all 8 manifests.",
    )
    parser.add_argument(
        "--files",
        nargs="+",
        metavar="PATH",
        help="Explicit file paths to check for encoding (defaults to git ls-files -z).",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help=argparse.SUPPRESS,
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    run_encoding = args.encoding or (not args.encoding and not args.versions)
    run_versions = args.versions or (not args.encoding and not args.versions)
    root = args.root.resolve()

    all_errors: List[str] = []

    if run_encoding:
        enc_errors, scanned_text, skipped_binary = check_encoding(root, args.files)
        all_errors.extend(enc_errors)
        if enc_errors:
            print(
                f"FAIL [encoding]: {len(enc_errors)} violation(s) across "
                f"{scanned_text} text files ({skipped_binary} binary skipped):"
            )
            for err in enc_errors:
                print(f"  * {err}")
        else:
            print(
                f"PASS [encoding]: {scanned_text} text files verified "
                f"({skipped_binary} binary skipped)."
            )

    if run_versions:
        ver_errors, versions, android_code = check_versions(root)
        all_errors.extend(ver_errors)
        if ver_errors:
            print(f"FAIL [versions]: {len(ver_errors)} violation(s) found:")
            for err in ver_errors:
                print(f"  * {err}")
        else:
            synced_version = next(iter(versions.values()), "unknown")
            print(
                f"PASS [versions]: all {len(versions)} manifests synced at "
                f"{synced_version} (Android versionCode={android_code})."
            )

    return 1 if all_errors else 0


if __name__ == "__main__":
    sys.exit(main())
