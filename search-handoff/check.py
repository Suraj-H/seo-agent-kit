"""Offline acceptance checks for the kit. No cloud, provider or product dependencies."""
import csv
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pilot import review

ROOT = Path(__file__).resolve().parent
DEMO = ROOT / "pilot/demo"


class PilotTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.folder = Path(scratch.name)
        for name in ["pages.csv", "periods.json"]:
            shutil.copyfile(DEMO/name, self.folder/name)
        self.csv = self.folder/"pages.csv"
        self.manifest = self.folder/"periods.json"
        self.meta, self.rows = review.load(self.folder)
        self.data = review.compare(self.rows)
        self.by_slug = {r["page"].rsplit("/",1)[1]:r for r in self.data}

    def test_rank_and_subset(self):
        self.assertEqual(len(self.data), 5)
        self.assertEqual([r["loss"] for r in self.data], [30, 8, -7, None, None])
        g = self.data[0]
        self.assertEqual(g["page"], "https://example.org/guide")
        self.assertEqual([g[k]["row"] for k in ("previous","current","ai_previous","ai_current")],[2,3,4,5])
        self.assertEqual(g["previous"]["clicks"], 100)
        self.assertEqual(g["ai_current"]["clicks"]-g["ai_previous"]["clicks"], 5)
        self.assertAlmostEqual(g["current"]["ctr"]-g["previous"]["ctr"], -0.03)

    def test_unknown_and_zero(self):
        self.assertIsNone(self.by_slug["faqs"]["previous"]["ctr"])
        self.assertIsNone(self.by_slug["pricing"]["ai_previous"])
        for slug in ("old","new"):
            self.assertEqual(self.by_slug[slug]["status"], "Missing overall comparison")
            self.assertIsNone(self.by_slug[slug]["loss"])

    def test_duplicate(self):
        self.csv.write_text(self.csv.read_text()+self.csv.read_text().splitlines()[1]+"\n")
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            review.load(self.folder)

    def test_unexpected_columns(self):
        self.csv.write_text(self.csv.read_text().replace("clicks,impressions","clicks,extra,impressions"))
        with self.assertRaises(ValueError):
            review.load(self.folder)

    def test_bad_counts(self):
        raw = self.csv.read_text()
        for bad in ["-1","12.3","1e2","NaN","",str(2**63)]:
            with self.subTest(value=bad), self.assertRaises(ValueError):
                self.csv.write_text(raw.replace(",100,1000",","+bad+",1000"))
                review.load(self.folder)

    def test_bad_origins(self):
        raw = self.csv.read_text()
        for bad in ["http://example.org","https://example.org.other.test","https://u@example.org",
                    "https://example.org:81","https://example.org/#","/relative"]:
            with self.subTest(url=bad), self.assertRaises(ValueError):
                self.csv.write_text(raw.replace("https://example.org",bad,1))
                review.load(self.folder)

    def test_windows_and_grain(self):
        for delta in [{"current":self.meta["previous"]},{"current":["2026-11-03","2026-11-30"]},
                      {"current":["2026-11-02","2026-11-28"]},{"exported":"2026-11-29"},
                      {"timezone":"UTC"},{"final":False},{"grain":"query"},{"type":"image"},
                      {"coverage":"maybe"},{"label":"real"}]:
            with self.subTest(change=delta), self.assertRaises(ValueError):
                self.manifest.write_text(json.dumps(self.meta | delta))
                review.load(self.folder)

    def test_ai_availability(self):
        self.manifest.write_text(json.dumps(self.meta | {"previous":["2026-04-20","2026-05-17"],
                                                       "current":["2026-05-18","2026-06-14"]}))
        with self.assertRaisesRegex(ValueError, "predates"):
            review.load(self.folder)

    def test_need_both_windows(self):
        self.csv.write_text("\n".join(v for v in self.csv.read_text().splitlines()
                                      if not v.startswith("current,overall")))
        with self.assertRaisesRegex(ValueError, "both windows"):
            review.load(self.folder)

    def test_scope_exception(self):
        self.rows["https://example.org/guide"]["previous","generativeAi"] = (105,150,4)
        item = next(r for r in review.compare(self.rows) if r["page"].endswith("/guide"))
        self.assertIsNone(item["loss"])
        self.assertEqual(item["status"], "Check AI and overall scopes")

    def test_bad_impressions(self):
        self.rows["https://example.org/faqs"]["previous","overall"] = (5,0,8)
        item = next(r for r in review.compare(self.rows) if r["page"].endswith("/faqs"))
        self.assertEqual(item["status"], "Check impressions")
        self.assertIsNone(item["loss"])

    def test_static_escape(self):
        html = review.render(self.meta | {"filters":"<script>invalid</script>"}, self.data)
        self.assertNotIn("<script>",html)
        self.assertIn("&lt;script&gt;",html)

    def test_cli_output_and_preservation(self):
        for target,sample in [("sample.html","preview.html"), ("sample.json","expected.json")]:
            out = self.folder/target
            cmd = [sys.executable,"-B",str(ROOT/"pilot/review.py"),str(self.folder),str(out)]
            subprocess.run(cmd, check=True, capture_output=True)
            self.assertEqual(out.read_text(encoding="utf-8"),(DEMO/sample).read_text(encoding="utf-8"))
            out.write_text("keep this")
            self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
            self.assertEqual(out.read_text(),"keep this")


class HandoffTests(unittest.TestCase):
    def test_standalone_parity(self):
        brief = (ROOT/"BUILD-BRIEF.md").read_text(encoding="utf-8")
        for name in ("periods.json","pages.csv"):
            self.assertIn((DEMO/name).read_text().strip(), brief)
        self.assertEqual((ROOT/"AGENTS.md").read_bytes(),(ROOT/"CLAUDE.md").read_bytes())

    def test_kit_links(self):
        for path in ROOT.rglob("*.md"):
            if "reference" in path.parts:
                continue
            for url in re.findall(r'\]\(([^)]+)\)',path.read_text(encoding="utf-8")):
                if not url.startswith(("http:","https:","#")):
                    self.assertTrue((path.parent/url.split("#")[0]).is_file(),url)

    def test_no_live_modes(self):
        with (ROOT/"templates/provider-rights.csv").open(newline="") as f:
            rows = list(csv.DictReader(f))
        self.assertGreaterEqual(len(rows),9)
        for r in rows:
            self.assertNotIn(None,r)
            self.assertNotIn(None,r.values())
            self.assertIn(r["state"],["pending","disabled"])
            self.assertEqual(r["budget_limit"],"0")
            for field in ["collect","store","analyse","display","export","transfer"]:
                self.assertEqual(r[field],"deny")


if __name__ == "__main__":
    unittest.main(verbosity=2)
