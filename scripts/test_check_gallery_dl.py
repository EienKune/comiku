import json
import unittest
from unittest.mock import patch

import check_gallery_dl as releases


class ReleaseCheckTests(unittest.TestCase):
    @patch("subprocess.check_output")
    def test_no_action_for_dry_run_or_matching_and_older_versions(self, read):
        for version, notify in [("1.32.23", False), ("1.32.22", True), ("1.32.9", True)]:
            releases.check("gallery-dl==1.32.22", version, notify)
        with self.assertRaises(ValueError):
            releases.check("gallery-dl==1.32.22", "1.33.0rc1", True)
        read.assert_not_called()

    @patch("subprocess.run")
    @patch("subprocess.check_output")
    def test_new_release_creates_or_updates_one_issue(self, read, write):
        for state, version, method in [
            ("open", "1.32.9", "PATCH"),
            ("open", "1.32.10", None),
            ("closed", "1.32.10", None),
            ("closed", "1.32.9", "POST"),
            (None, None, "POST"),
        ]:
            write.reset_mock()
            read.return_value = json.dumps({
                "state": state, "title": releases.TITLE + version, "number": 42,
            }) if state else ""
            releases.check("gallery-dl==1.32.9", "1.32.10", True)
            if method:
                write.assert_called_once()
                command = write.call_args.args[0]
                self.assertIn(method, command)
                self.assertIn(releases.ISSUES + ("/42" if method == "PATCH" else ""), command)
            else:
                write.assert_not_called()
