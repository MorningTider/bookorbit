import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch, MagicMock
import json
import contextlib
import subprocess
from types import SimpleNamespace

spec=importlib.util.spec_from_file_location('initializer',pathlib.Path(__file__).with_name('initialize-service.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class InitializationSettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.values={'wizard_port':'19226','wizard_database_url':'postgresql://app:private-password@127.0.0.1:5544/bookorbit_personal','wizard_library_root':self.temp.name,'wizard_setup_token':'t'*40}
    def test_explicit_ports_and_private_generated_secrets(self):
        first=m.settings(self.values);second=m.settings(self.values)
        self.assertEqual(first['port'],19226)
        self.assertEqual(first['installationProfile'],'configured')
        self.assertNotEqual(first['environment']['JWT_SECRET'],second['environment']['JWT_SECRET'])
        self.assertEqual(first['environment']['SETUP_BOOTSTRAP_TOKEN'],'t'*40)
    def test_system_database_and_administrative_role_rejected(self):
        for url in ['postgresql://postgres:password@127.0.0.1:5544/bookorbit_personal','postgresql://app:password@127.0.0.1:5544/postgres','postgresql://app:password@127.0.0.1:5544/bookorbit_personal?options=bad']:
            with self.subTest(url=url),self.assertRaises(ValueError):m.settings({**self.values,'wizard_database_url':url})
    def test_external_database_rejected(self):
        with self.assertRaises(ValueError):m.settings({**self.values,'wizard_database_url':self.values['wizard_database_url'].replace('127.0.0.1','example.com')})
    def test_weak_bootstrap_and_privileged_ports_rejected(self):
        for field,value in [('wizard_port','443'),('wizard_port','65536'),('wizard_setup_token','short'),('wizard_library_root','relative')]:
            with self.subTest(field=field),self.assertRaises(ValueError):m.settings({**self.values,field:value})
    def test_unreadable_library_is_not_chmodded_or_created(self):
        with patch.object(m.os,'access',return_value=False),self.assertRaises(ValueError):m.settings(self.values)

class InitializationLifecycleTests(InitializationSettingsTests):
    def setUp(self):
        super().setUp()
        self.root=pathlib.Path(self.temp.name)/'package';self.root.mkdir()
        (self.root/'app').mkdir()
        (self.root/'acceptance-build.json').write_text(json.dumps({'generalInstallationEnabled':True,'productionEnabled':True}))
        self.state=pathlib.Path(self.temp.name)/'state';self.state.mkdir(mode=0o700)
        self.stack=contextlib.ExitStack();self.addCleanup(self.stack.close)
        self.enterContext=self.stack.enter_context
        self.service=SimpleNamespace(configuration=MagicMock(),environment=lambda *args:{},atomic=self.atomic)
        self.enterContext(patch.object(m.importlib.util,'spec_from_file_location',return_value=SimpleNamespace(loader=MagicMock())))
        self.enterContext(patch.object(m.importlib.util,'module_from_spec',return_value=self.service))
        self.enterContext(patch.object(m.socket,'socket'))
        self.run=self.enterContext(patch.object(m.subprocess,'run',return_value=SimpleNamespace(returncode=0)))
    def atomic(self,path,value):
        path.write_text(json.dumps(value));path.chmod(0o600)
    def test_existing_configuration_is_never_replaced(self):
        path=self.state/'service.json';path.write_text('existing')
        result=m.initialize(self.root,self.state,{})
        self.assertTrue(result['existingConfigurationPreserved'])
        self.assertEqual(path.read_text(),'existing');self.run.assert_not_called()
    def test_success_checks_empty_database_before_migrating(self):
        result=m.initialize(self.root,self.state,self.values)
        self.assertTrue(result['initialized'])
        self.assertEqual(self.run.call_args_list[0].args[0][-1],'empty')
        self.assertFalse((self.state/'initialization-pending.json').exists())
        self.assertEqual((self.state/'service.json').stat().st_mode & 0o777,0o600)
    def test_failed_preflight_cannot_authorize_a_resume(self):
        self.run.return_value=SimpleNamespace(returncode=1)
        with self.assertRaisesRegex(ValueError,'preflight'):m.initialize(self.root,self.state,self.values)
        self.assertFalse((self.state/'service.json').exists())
        self.assertFalse((self.state/'initialization-pending.json').exists())
    def test_failed_migration_resumes_with_original_generated_secret(self):
        self.run.side_effect=[SimpleNamespace(returncode=0),SimpleNamespace(returncode=1)]
        with self.assertRaisesRegex(ValueError,'migration'):m.initialize(self.root,self.state,self.values)
        original=json.loads((self.state/'initialization-pending.json').read_text())['configuration']
        self.run.side_effect=None;self.run.return_value=SimpleNamespace(returncode=0)
        m.initialize(self.root,self.state,self.values)
        self.assertEqual(self.run.call_args_list[2].args[0][-1],'resume')
        self.assertEqual(json.loads((self.state/'service.json').read_text()),original)
    def test_interrupted_preflight_still_requires_empty_database(self):
        self.run.side_effect=subprocess.TimeoutExpired('preflight',30)
        with self.assertRaises(subprocess.TimeoutExpired):m.initialize(self.root,self.state,self.values)
        self.run.side_effect=None;self.run.return_value=SimpleNamespace(returncode=0)
        m.initialize(self.root,self.state,self.values)
        self.assertEqual(self.run.call_args_list[1].args[0][-1],'empty')
    def test_resume_rejects_changed_target(self):
        self.run.side_effect=[SimpleNamespace(returncode=0),SimpleNamespace(returncode=1)]
        with self.assertRaises(ValueError):m.initialize(self.root,self.state,self.values)
        self.run.reset_mock()
        with self.assertRaisesRegex(ValueError,'same database'):m.initialize(self.root,self.state,{**self.values,'wizard_port':'19227'})
        self.run.assert_not_called()
    def test_state_directory_symlinks_are_rejected(self):
        link=pathlib.Path(self.temp.name)/'linked';link.symlink_to(self.state)
        with self.assertRaisesRegex(ValueError,'links'):m.initialize(self.root,link,self.values)

if __name__=='__main__':unittest.main()
