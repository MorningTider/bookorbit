import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('installed_probe',Path(__file__).with_name('probe-installed-native.py'))
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LegacyContainerTests(unittest.TestCase):
    def inspect(self,running,restart):
        data=[{'State':{'Running':running},'HostConfig':{'RestartPolicy':{'Name':restart}}}]
        return subprocess.CompletedProcess([],0,json.dumps(data),'')

    def test_removed_container_cannot_run_or_restart(self):
        result=subprocess.CompletedProcess([],1,'','Error: No such object: bookorbit-app\n')
        with patch.object(module.subprocess,'run',return_value=result):
            checks,absent=module.legacy_container_checks()
        self.assertTrue(absent)
        self.assertTrue(all(checks.values()))

    def test_stopped_container_requires_disabled_restart(self):
        with patch.object(module.subprocess,'run',return_value=self.inspect(False,'no')):
            checks,absent=module.legacy_container_checks()
        self.assertFalse(absent)
        self.assertTrue(all(checks.values()))

    def test_running_container_is_rejected(self):
        with patch.object(module.subprocess,'run',return_value=self.inspect(True,'no')):
            checks,_=module.legacy_container_checks()
        self.assertFalse(checks['oldContainerStopped'])

    def test_restartable_container_is_rejected(self):
        with patch.object(module.subprocess,'run',return_value=self.inspect(False,'always')):
            checks,_=module.legacy_container_checks()
        self.assertFalse(checks['oldContainerRestartDisabled'])

    def test_inspection_failure_is_not_treated_as_absence(self):
        result=subprocess.CompletedProcess([],1,'','permission denied')
        with patch.object(module.subprocess,'run',return_value=result):
            with self.assertRaisesRegex(RuntimeError,'legacy container'):
                module.legacy_container_checks()


if __name__=='__main__':unittest.main()
