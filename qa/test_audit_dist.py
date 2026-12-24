#!/usr/bin/env python3
"""Tests for the robots rules of the built-site audit.

Run from the repo root:
    python3 -m unittest discover -s qa -p 'test_*.py'
"""
from __future__ import annotations

import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import audit_dist  # noqa: E402

PUBLIC_PAGES = Path(__file__).resolve().parents[1] / "packages/content-core/src/public-pages.ts"


class RobotsRules(unittest.TestCase):
    def robots_findings(self, path, noindex, saved=False, coming_soon=False, canonical=None):
        """Severities of the robots findings for one emitted page."""
        robots = '<meta name="robots" content="noindex, nofollow">' if noindex else ""
        link = f'<link rel="canonical" href="https://njpbs.org{canonical or path}">'
        with tempfile.TemporaryDirectory() as dist:
            page = Path(dist, path.lstrip("/"), "index.html")
            page.parent.mkdir(parents=True, exist_ok=True)
            page.write_text(f'<html lang="en"><head>{link}{robots}</head></html>', encoding="utf-8")
            with mock.patch.multiple(audit_dist, DIST=dist, COMING_SOON=coming_soon, SAVED_SETTINGS=saved, findings=[]):
                return [f["severity"] for f in audit_dist.audit()
                        if "noindex" in f["detail"]]

    def test_a_saved_setting_never_fails_the_audit(self):
        for path in ("/", "/contact/", "/faq/", "/staff/", "/about/"):
            with self.subTest(path=path):
                self.assertEqual(self.robots_findings(path, noindex=True, saved=True), ["low"])
                self.assertEqual(self.robots_findings(path, noindex=False, saved=True), [])

    def test_a_committed_page_must_be_open(self):
        for path in ("/", "/contact/", "/faq/", "/privacy/"):
            with self.subTest(path=path):
                self.assertEqual(self.robots_findings(path, noindex=True), ["high"])
                self.assertEqual(self.robots_findings(path, noindex=False), [])
        self.assertEqual(self.robots_findings("/staff/", noindex=True), [])

    def test_a_page_that_code_opens_must_be_open(self):
        for path in ("/posts/", "/programs/", "/events/", "/feeds/", "/api/"):
            for saved in (False, True):
                with self.subTest(path=path, saved=saved):
                    self.assertEqual(self.robots_findings(path, noindex=True, saved=saved), ["high"])
                    self.assertEqual(self.robots_findings(path, noindex=False, saved=saved), [])

    def test_other_pages_and_old_addresses_must_be_hidden(self):
        self.assertEqual(self.robots_findings("/search/", noindex=False), ["high"])
        self.assertEqual(self.robots_findings("/contact/", noindex=False, saved=True, canonical="/contact-us/"), ["high"])
        self.assertEqual(self.robots_findings("/contact/", noindex=True, canonical="/contact-us/"), [])

    def test_the_coming_soon_build_hides_every_page(self):
        self.assertEqual(self.robots_findings("/contact/", noindex=False, saved=True, coming_soon=True), ["high"])

    def test_the_saved_setting_list_matches_the_page_registry(self):
        paths = re.findall(r'^    path: "(/[^"]*)",$', PUBLIC_PAGES.read_text(encoding="utf-8"), re.M)
        self.assertEqual({f"{path}index.html" for path in paths}, audit_dist.SAVED_SETTING_PAGES)


if __name__ == "__main__":
    unittest.main()
