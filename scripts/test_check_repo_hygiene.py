#!/usr/bin/env python3
"""Unit tests for scripts/check-repo-hygiene.py."""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parent / "check-repo-hygiene.py"
SPEC = importlib.util.spec_from_file_location("check_repo_hygiene", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
hygiene = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(hygiene)


def write_valid_manifests(root: Path, version: str = "2.8.81", version_code: int = 218) -> None:
    for rel_path in hygiene.JSON_VERSION_MANIFESTS:
        path = root / rel_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"name": rel_path, "version": version}, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )

    cargo_path = root / hygiene.CARGO_WORKSPACE_MANIFEST
    cargo_path.write_text(
        "[workspace]\n"
        'members = ["crates/runner"]\n\n'
        "[workspace.package]\n"
        'edition = "2024"\n'
        f'version = "{version}"\n\n'
        "[workspace.dependencies]\n"
        'anyhow = "1.0"\n'
        'version = "9.9.9"\n',
        encoding="utf-8",
        newline="\n",
    )

    android_path = root / hygiene.ANDROID_GRADLE_MANIFEST
    android_path.parent.mkdir(parents=True, exist_ok=True)
    android_path.write_text(
        "android {\n"
        "    defaultConfig {\n"
        f"        versionCode = {version_code}\n"
        f'        versionName = "{version}"\n'
        "    }\n"
        "}\n",
        encoding="utf-8",
        newline="\n",
    )

    citation_path = root / hygiene.CITATION_MANIFEST
    citation_path.write_text(
        "cff-version: 1.2.0\n"
        'title: "AgentHub"\n'
        f'version: "{version}"\n',
        encoding="utf-8",
        newline="\n",
    )


def init_git_repo(root: Path) -> None:
    subprocess.run(["git", "init", "-q"], cwd=str(root), check=True)
    subprocess.run(["git", "add", "."], cwd=str(root), check=True)


class CheckRepoHygieneTests(unittest.TestCase):
    def test_clean_repo_passes_both_checks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_valid_manifests(root)
            (root / "README.md").write_bytes(b"# AgentHub\n")
            init_git_repo(root)

            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = hygiene.main(["--root", str(root)])
            self.assertEqual(rc, 0, buf.getvalue())
            self.assertIn("PASS [encoding]", buf.getvalue())
            self.assertIn("PASS [versions]", buf.getvalue())

    def test_utf8_bom_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bom_file = root / "bom.ts"
            bom_file.write_bytes(b"\xef\xbb\xbfexport const x = 1;\n")

            errors, scanned, skipped = hygiene.check_encoding(root, ["bom.ts"])
            self.assertEqual(scanned, 1)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 1)
            self.assertIn("UTF-8 BOM", errors[0])
            self.assertIn("bom.ts", errors[0])

    def test_crlf_fails_for_ts_rs_md(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = ["a.ts", "b.rs", "c.md"]
            for name in files:
                (root / name).write_bytes(b"line1\r\nline2\r\n")

            errors, scanned, skipped = hygiene.check_encoding(root, files)
            self.assertEqual(scanned, 3)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 3)
            for name in files:
                self.assertTrue(
                    any("CRLF" in err and name in err for err in errors),
                    f"Expected CRLF error for {name}, got {errors}",
                )

    def test_crlf_exempt_for_bat_and_cmd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bat = root / "apps/android/gradlew.bat"
            cmd = root / "deploy/windows/Connect-AgentHub.cmd"
            bat.parent.mkdir(parents=True, exist_ok=True)
            cmd.parent.mkdir(parents=True, exist_ok=True)
            bat.write_bytes(b"@echo off\r\necho ok\r\n")
            cmd.write_bytes(b"@echo off\r\necho ok\r\n")

            errors, scanned, skipped = hygiene.check_encoding(
                root,
                ["apps/android/gradlew.bat", "deploy/windows/Connect-AgentHub.cmd"],
            )
            self.assertEqual(errors, [])
            self.assertEqual(scanned, 2)
            self.assertEqual(skipped, 0)

    def test_bat_with_bom_still_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bat = root / "launch.bat"
            bat.write_bytes(b"\xef\xbb\xbf@echo off\r\n")

            errors, scanned, skipped = hygiene.check_encoding(root, ["launch.bat"])
            self.assertEqual(scanned, 1)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 1)
            self.assertIn("UTF-8 BOM", errors[0])

    def test_binary_file_skipped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            binary = root / "icon.png"
            binary.write_bytes(b"\xef\xbb\xbf\x89PNG\r\n\x1a\n\x00\x00\x00IHDR")
            unknown_bin = root / "blob.dat"
            unknown_bin.write_bytes(b"\x01\x02\x00\x03\xff")

            errors, scanned, skipped = hygiene.check_encoding(
                root, ["icon.png", "blob.dat"]
            )
            self.assertEqual(errors, [])
            self.assertEqual(scanned, 0)
            self.assertEqual(skipped, 2)

    def test_utf16_text_with_bom_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            utf16_le = root / "docs_le.md"
            utf16_be = root / "docs_be.md"
            utf16_le.write_bytes("# AgentHub\n".encode("utf-16"))
            utf16_be.write_bytes(b"\xfe\xff" + "# AgentHub\n".encode("utf-16-be"))

            errors, scanned, skipped = hygiene.check_encoding(
                root, ["docs_le.md", "docs_be.md"]
            )
            self.assertEqual(scanned, 2)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 2)
            for name in ("docs_le.md", "docs_be.md"):
                self.assertTrue(
                    any("UTF-16" in err and name in err for err in errors),
                    f"Expected UTF-16 error for {name}, got {errors}",
                )

    def test_utf16_text_without_bom_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # ASCII-only UTF-16 LE without BOM contains NUL bytes and would decode
            # as valid UTF-8 if NUL bytes were not explicitly rejected in text files.
            utf16_ascii = root / "notes.md"
            utf16_ascii.write_bytes("# Title\n".encode("utf-16-le"))
            # Non-ASCII UTF-16 LE without BOM fails UTF-8 decoding.
            utf16_cjk = root / "guide.md"
            utf16_cjk.write_bytes("# 中文\n".encode("utf-16-le"))

            errors, scanned, skipped = hygiene.check_encoding(
                root, ["notes.md", "guide.md"]
            )
            self.assertEqual(scanned, 2)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 2)
            self.assertTrue(
                any("notes.md" in err and "NUL" in err for err in errors),
                f"Expected NUL/UTF-16 error for notes.md, got {errors}",
            )
            self.assertTrue(
                any("guide.md" in err and "Invalid UTF-8" in err for err in errors),
                f"Expected Invalid UTF-8 error for guide.md, got {errors}",
            )

    def test_non_utf8_text_without_nul_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gbk_md = root / "gbk.md"
            latin1_ts = root / "latin1.ts"
            gbk_md.write_bytes("你好\n".encode("gbk"))
            latin1_ts.write_bytes("export const s = 'café';\n".encode("latin-1"))

            errors, scanned, skipped = hygiene.check_encoding(
                root, ["gbk.md", "latin1.ts"]
            )
            self.assertEqual(scanned, 2)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 2)
            for name in ("gbk.md", "latin1.ts"):
                self.assertTrue(
                    any("Invalid UTF-8" in err and name in err for err in errors),
                    f"Expected Invalid UTF-8 error for {name}, got {errors}",
                )

    def test_bare_cr_line_endings_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cr_file = root / "legacy.md"
            cr_file.write_bytes(b"line1\rline2\r")

            errors, scanned, skipped = hygiene.check_encoding(root, ["legacy.md"])
            self.assertEqual(scanned, 1)
            self.assertEqual(skipped, 0)
            self.assertEqual(len(errors), 1)
            self.assertIn("CR line endings", errors[0])

    def test_gitattributes_text_and_binary_respected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".gitattributes").write_text(
                "*.customtext text eol=lf\n*.custombin binary\n",
                encoding="utf-8",
                newline="\n",
            )
            (root / "doc.customtext").write_bytes("# UTF-16\n".encode("utf-16"))
            (root / "asset.custombin").write_bytes(b"\x80\xff\xfe\r\n")
            init_git_repo(root)

            errors, scanned, skipped = hygiene.check_encoding(root)
            self.assertEqual(skipped, 1)
            self.assertGreaterEqual(scanned, 2)
            self.assertEqual(len(errors), 1)
            self.assertIn("doc.customtext", errors[0])
            self.assertIn("UTF-16", errors[0])

    def test_filenames_with_spaces(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_valid_manifests(root)
            spaced_ok = root / "docs/file with spaces.md"
            spaced_bad = root / "docs/bad spaces.md"
            spaced_ok.parent.mkdir(parents=True, exist_ok=True)
            spaced_ok.write_bytes(b"ok\n")
            spaced_bad.write_bytes(b"bad\r\n")
            init_git_repo(root)

            errors, scanned, _ = hygiene.check_encoding(root)
            self.assertGreaterEqual(scanned, 2)
            self.assertEqual(len(errors), 1)
            self.assertIn("docs/bad spaces.md", errors[0])

    def test_version_mismatch_detected_across_each_of_8_manifests(self) -> None:
        for target in hygiene.ALL_VERSION_MANIFESTS:
            with self.subTest(manifest=target):
                with tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    write_valid_manifests(root, version="2.8.81", version_code=218)

                    target_path = root / target
                    text = target_path.read_text(encoding="utf-8")
                    target_path.write_text(
                        text.replace("2.8.81", "2.9.0"),
                        encoding="utf-8",
                        newline="\n",
                    )

                    errors, _, _ = hygiene.check_versions(root)
                    self.assertTrue(errors, f"Expected mismatch error for {target}")
                    self.assertTrue(
                        any("Version mismatch" in err and target in err for err in errors),
                        f"Expected diagnostic mentioning {target}, got {errors}",
                    )

    def test_invalid_android_version_code_rejected(self) -> None:
        for bad_code in (0, -5):
            with self.subTest(version_code=bad_code):
                with tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    write_valid_manifests(root, version="2.8.81", version_code=bad_code)

                    errors, _, _ = hygiene.check_versions(root)
                    self.assertTrue(
                        any("versionCode" in err for err in errors),
                        f"Expected versionCode error for {bad_code}, got {errors}",
                    )

    def test_cargo_workspace_version_ignores_other_sections(self) -> None:
        cargo_toml = (
            "[workspace]\n"
            'members = ["crates/runner"]\n\n'
            "[workspace.package]\n"
            'edition = "2024"\n\n'
            "[workspace.dependencies]\n"
            'version = "2.8.81"\n'
        )
        self.assertIsNone(hygiene.parse_cargo_workspace_version(cargo_toml))

    def test_cli_flags_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_valid_manifests(root, version="2.8.81", version_code=218)
            # Introduce a version mismatch while keeping encoding clean
            (root / "CITATION.cff").write_text(
                'version: "2.8.99"\n', encoding="utf-8", newline="\n"
            )
            (root / "clean.ts").write_bytes(b"export const ok = true;\n")

            buf = io.StringIO()
            with redirect_stdout(buf):
                rc_enc = hygiene.main(
                    ["--root", str(root), "--encoding", "--files", "clean.ts"]
                )
            self.assertEqual(rc_enc, 0, buf.getvalue())

            buf_ver = io.StringIO()
            with redirect_stdout(buf_ver):
                rc_ver = hygiene.main(["--root", str(root), "--versions"])
            self.assertEqual(rc_ver, 1, buf_ver.getvalue())
            self.assertIn("Version mismatch", buf_ver.getvalue())


if __name__ == "__main__":
    unittest.main()
