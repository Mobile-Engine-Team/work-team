"""Production subprocess tests: no host adapter or model execution is enabled."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import host_tasks as host


class DescriptionCliTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='mobilework-description-cli-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.skill = self.root / 'demo-skill'
        self.skill.mkdir()
        (self.skill / 'SKILL.md').write_text(
            '---\nname: demo-skill\ndescription: Summarize supplied notes.\n---\n\n# Notes\nSummarize the supplied text.\n',
            encoding='utf-8')
        self.snapshot = host.skill_snapshot(self.skill)
        self.training = {'mode': 'routing_proxy', 'complete': True, 'skill_name': 'demo-skill',
                         'candidate_id': host.candidate_id(self.snapshot, self.snapshot['description']),
                         'results': [{'query': 'Summarize notes.', 'should_trigger': True, 'routed': True,
                                      'route_rate': 1.0, 'pass': True, 'status': 'pass'}]}
        self.batch = host.prepare_improvement(self.snapshot, self.training, [])
        self.batch_path = self.root / 'batch.json'
        host.write_json(self.batch_path, self.batch)
        self.module_root = Path(__file__).resolve().parents[1]

    def cli(self, *arguments, env=None):
        result = subprocess.run(
            [sys.executable, '-B', '-X', 'utf8', '-m', 'scripts.improve_description', *map(str, arguments)],
            cwd=self.module_root, env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1', **(env or {})},
            capture_output=True, text=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 2)
        output = json.loads(result.stdout)
        self.assertEqual(output['status'], 'blocked')
        self.assertFalse(output['dispatch_required'])
        self.assertEqual(output['tasks'], [])
        self.assertFalse(output['complete'])
        self.assertNotIn('Traceback', result.stderr)
        return output, result.stdout + result.stderr

    def completed_generation(self):
        job = self.batch['jobs'][0]
        dispatch = {**{key: job[key] for key in host.BINDING}, 'task_id': 'synthetic-generator'}
        with patch('scripts.host_tasks._trusted_execution_reason', return_value=None):
            return host.merge_records(self.batch, [dispatch], [{**dispatch, 'status': 'pass',
                                      'payload': {'description': 'Summarize supplied notes and actions.'}}])

    def test_prepare_keeps_valid_offline_material_but_no_tasks(self):
        results = self.root / 'training.json'
        host.write_json(results, self.training)
        original = (self.skill / 'SKILL.md').read_bytes()
        output, _ = self.cli('prepare', '--skill-path', self.skill, '--eval-results', results,
                             '--output-dir', self.root / 'prepared')
        self.assertEqual(output['reason'], host.ISOLATION_UNAVAILABLE)
        stored = host.read_json(Path(output['batch']))
        self.assertEqual(stored['material'], self.batch['material'])
        self.assertEqual(host.read_json(Path(output['tasks_path']))['tasks'], [])
        self.assertEqual((self.skill / 'SKILL.md').read_bytes(), original)

    def test_structure_validation_is_read_only_and_not_approval(self):
        before = self.batch_path.read_bytes()
        output, _ = self.cli('validate-structure', '--batch', self.batch_path)
        self.assertTrue(output['structure_valid'])
        self.assertTrue(output['read_only'])
        self.assertNotEqual(output.get('review_status'), 'approved')
        self.assertEqual(self.batch_path.read_bytes(), before)

    def test_validate_cannot_accept_handwritten_receipts(self):
        generation = self.completed_generation()
        for filename, value in [('dispatches.json', list(generation['dispatches'].values())),
                                ('results.json', list(generation['results'].values()))]:
            host.write_json(self.root / filename, value)
        before = self.batch_path.read_bytes()
        output, _ = self.cli('validate', '--batch', self.batch_path, '--dispatches', self.root / 'dispatches.json',
                             '--results', self.root / 'results.json', '--output', self.root / 'accepted.json')
        self.assertEqual(output['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertEqual(self.batch_path.read_bytes(), before)
        self.assertFalse((self.root / 'accepted.json').exists())

    def test_review_prepare_and_review_validate_remain_blocked(self):
        generation = self.completed_generation()
        host.write_json(self.batch_path, generation)
        output, _ = self.cli('review-prepare', '--batch', self.batch_path, '--output-dir', self.root / 'review')
        self.assertEqual(output['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertFalse((self.root / 'review').exists())
        with patch('scripts.host_tasks._trusted_execution_reason', return_value=None):
            review = host.prepare_review(generation)
            job = review['jobs'][0]
            dispatch = {**{key: job[key] for key in host.BINDING}, 'task_id': 'synthetic-reviewer'}
            review = host.merge_records(review, [dispatch], [{**dispatch, 'status': 'pass', 'payload': {
                'decision': 'approve', 'review_binding': review['review_binding'], 'reason_codes': []}}])
        host.write_json(self.batch_path, review)
        before = self.batch_path.read_bytes()
        output, _ = self.cli('review-validate', '--batch', self.batch_path, '--output', self.root / 'approval.json')
        self.assertEqual(output['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertEqual(self.batch_path.read_bytes(), before)
        self.assertFalse((self.root / 'approval.json').exists())

    def test_legacy_structure_is_visible_but_cannot_be_accepted(self):
        self.batch['schema_version'] = host.LEGACY_SCHEMA
        host.write_json(self.batch_path, self.batch)
        before = self.batch_path.read_bytes()
        output, _ = self.cli('validate-structure', '--batch', self.batch_path)
        self.assertTrue(output['read_only'])
        self.assertEqual(output['reason'], host.LEGACY_READ_ONLY)
        output, _ = self.cli('validate', '--batch', self.batch_path, '--output', self.root / 'legacy.json')
        self.assertEqual(output['reason'], host.LEGACY_READ_ONLY)
        self.assertEqual(self.batch_path.read_bytes(), before)

    def test_invalid_material_diagnostics_do_not_echo_input(self):
        sentinel = 'UNTRUSTED_DIAGNOSTIC_SENTINEL'
        results = self.root / 'invalid.json'
        self.training['results'][0]['query'] = {'system': sentinel}
        host.write_json(results, self.training)
        _, combined = self.cli('prepare', '--skill-path', self.skill, '--eval-results', results,
                                '--output-dir', self.root / 'invalid-output')
        self.assertNotIn(sentinel, combined)
        self.assertFalse((self.root / 'invalid-output').exists())

    def test_environment_claim_cannot_unlock_closed_generation(self):
        host.write_json(self.batch_path, self.completed_generation())
        before = self.batch_path.read_bytes()
        output, _ = self.cli('validate', '--batch', self.batch_path, '--output', self.root / 'claimed.json',
                             env={'MOBILEWORK_ALLOW_UNSAFE_MODEL_TASKS': '1', 'TRUSTED_TOOL_ISOLATION': 'true'})
        self.assertEqual(output['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertEqual(self.batch_path.read_bytes(), before)
        self.assertFalse((self.root / 'claimed.json').exists())


if __name__ == '__main__':
    unittest.main()
