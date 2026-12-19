import importlib.util
import io
import json
import pathlib
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('platform_build',pathlib.Path(__file__).with_name('platform-build.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class PlatformBuildPolicyTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name)
        self.path=self.root/'manifest.json';self.data={'tag':'synology-v3.11.0-r10093','packageId':'bookorbit-native','packageVersion':'3.11.0-10093','historical':False,'tagCommit':'a'*40}
    def plan(self,public=False):
        self.path.write_text(json.dumps(self.data))
        with patch.object(m.subprocess,'check_output',return_value='a'*40+'\n'),patch.object(m.subprocess,'run'):
            return m.plan(self.path,public)
    def test_fixed_commit_and_explicit_public_readiness(self):
        self.assertEqual(self.plan()['tagCommit'],'a'*40)
        with self.assertRaisesRegex(ValueError,'not ready'):self.plan(True)
        for key in ['generalInstallationReady','publicSpkDistributionReady','automatedBuildRecipeReady']:self.data[key]=True
        self.assertEqual(self.plan(True)['packageVersion'],'3.11.0-10093')
    def test_historical_and_wrong_source_rejected(self):
        self.data['historical']=True
        with self.assertRaisesRegex(ValueError,'Historical'):self.plan()
        self.data['historical']=False;self.data['tagCommit']='b'*40
        with self.assertRaisesRegex(ValueError,'does not match'):self.plan()
    def test_official_tag_cannot_trigger_custom_pipeline(self):
        self.data['tag']='v3.11.0'
        with self.assertRaisesRegex(ValueError,'identity'):self.plan()
    def test_cache_must_match_lock_and_never_follow_symlink(self):
        cache=self.root/'cache';cache.mkdir();expected='a'*64
        (cache/expected).write_bytes(b'invalid')
        with self.assertRaisesRegex(ValueError,'differs'):m.fetch('https://example.com/runtime',expected,cache)
        (cache/expected).unlink();(cache/expected).symlink_to(self.path)
        with self.assertRaisesRegex(ValueError,'differs'):m.fetch('https://example.com/runtime',expected,cache)
        with self.assertRaisesRegex(ValueError,'HTTPS'):m.fetch('http://example.com/runtime',expected,cache)
    def test_only_named_regular_deb_member_is_read(self):
        data=io.BytesIO()
        with tarfile.open(fileobj=data,mode='w:xz') as tar:
            member=tarfile.TarInfo('./lib/library.so');member.size=7;tar.addfile(member,io.BytesIO(b'library'))
        payload=data.getvalue();header=('data.tar.xz/').ljust(16)+str(0).ljust(12)+str(0).ljust(6)+str(0).ljust(6)+'100644'.ljust(8)+str(len(payload)).ljust(10)+'`\n'
        archive=self.root/'runtime.deb';archive.write_bytes(b'!<arch>\n'+header.encode()+payload+(b'\n' if len(payload)%2 else b''))
        self.assertEqual(m.deb_member(archive,'./lib/library.so'),b'library')

class RecipeTests(unittest.TestCase):
    def test_tag_pattern_selects_custom_releases_only(self):
        import re
        recipe=json.loads(pathlib.Path(__file__).with_name('platform-recipe.json').read_text())
        self.assertIsNotNone(re.fullmatch(recipe['tagPattern'],'synology-v3.11.0-r10091'))
        self.assertIsNone(re.fullmatch(recipe['tagPattern'],'v3.11.0'))
        self.assertTrue(recipe['ignoreHistorical'])
        self.assertEqual(recipe['trigger'], 'git-tag')
        self.assertIn('--tag', recipe['arguments'])
        self.assertNotIn('--public', recipe['arguments'])
        self.assertIn('--public', recipe['publicDistribution']['arguments'])

    def test_matching_custom_tag_is_enough_for_source_but_not_publication(self):
        tag = 'synology-v3.13.0-r10097'
        with patch.object(m.subprocess, 'check_output', return_value='b'*40) as git, patch.object(m.subprocess, 'run'):
            data = m.source_tag(tag)
            self.assertEqual(git.call_args.args[0][-1], 'refs/tags/' + tag + '^{commit}')
            self.assertEqual(m.plan(data)['packageVersion'], '3.13.0-10097')
            with self.assertRaisesRegex(ValueError, 'not ready'):
                m.plan(data, public=True)
            git.return_value = 'c'*40
            with self.assertRaisesRegex(ValueError, 'does not match'):
                m.plan(data)

    def test_reject_official_or_malformed_input_before_git(self):
        with patch.object(m.subprocess, 'check_output') as git:
            for tag in ('v3.13.0', 'bookorbit-custom', 'synology-v3.13.0-r10097^'):
                with self.assertRaisesRegex(ValueError, 'custom'):
                    m.source_tag(tag)
            git.assert_not_called()

if __name__=='__main__':unittest.main()
