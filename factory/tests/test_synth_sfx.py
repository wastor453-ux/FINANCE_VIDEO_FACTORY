import hashlib, json, os, subprocess, sys, tempfile, unittest
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

class SynthSfx(unittest.TestCase):
    def render(self, d):
        subprocess.run([sys.executable, os.path.join(ROOT, "tools/synth_sfx.py"), "--kit", os.path.join(ROOT, "config/sound/kit.json"), "--out", d], check=True, capture_output=True)
        return json.load(open(os.path.join(d, "manifest.json")))

    def test_deterministic_and_complete(self):
        kit = json.load(open(os.path.join(ROOT, "config/sound/kit.json")))
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            ma, mb = self.render(a), self.render(b)
            self.assertEqual([f["sha256"] for f in ma["files"]], [f["sha256"] for f in mb["files"]])
            self.assertEqual(len(ma["files"]), sum(s.get("variants", 1) for s in kit["sfx"].values()))
            for f in ma["files"]:
                self.assertTrue(os.path.getsize(os.path.join(a, f["file"])) > 1000)
                self.assertEqual(f["origin"], "synthesized")
                self.assertLess(f["peakSec"], f["durSec"]); self.assertLessEqual(f["onsetSec"], f["peakSec"] + 1e-6)
                self.assertIn(f["align"], ("onset", "peak"))
                if f["align"] == "onset": self.assertLess(f["share2to5k"], 0.15, f["id"])   # hit sounds stay out of the consonant band
                self.assertLess(f["rmsDb"], -10)

if __name__ == "__main__":
    unittest.main()
