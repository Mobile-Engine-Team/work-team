"""候选审核的文件状态回归；内部适配器替身不构成真实宿主执行证据。"""
from __future__ import annotations

import copy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import host_tasks as host
from scripts import run_loop as loop


class ReviewWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='mobilework-review-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.skill = self.root / 'review-skill'
        self.skill.mkdir()
        (self.skill / 'SKILL.md').write_text(
            '---\nname: review-skill\ndescription: Summarize supplied meeting notes.\n---\n\n'
            '# Meeting Notes\n\nOnly analyze the notes supplied for the current task.\n', encoding='utf-8')
        self.snapshot = host.skill_snapshot(self.skill)
        self.items = [{'query': f'Summarize meeting notes {i}', 'should_trigger': True} for i in range(3)]
        self.items += [{'query': f'Choose a dinner recipe {i}', 'should_trigger': False} for i in range(3)]
        self.candidate = 'Summarize supplied meeting notes and identify assigned action items.'
        self.sequence = 0

    @staticmethod
    def simulated_host():
        # Only these synthetic transaction tests cross the otherwise closed gate.
        return patch('scripts.host_tasks._trusted_execution_reason', return_value=None)

    def records(self, batch, *, correct=True, status='pass', decision='approve', description=None):
        dispatches, results = [], []
        cases = {case['case_id']: case for case in batch.get('cases', [])}
        for job in batch['jobs']:
            self.sequence += 1
            dispatch = {key: job[key] for key in host.BINDING}
            dispatch['task_id'] = f'synthetic-review-task-{self.sequence}'
            payload = {}
            if status == 'pass':
                if batch['kind'] == 'evaluation':
                    desired = cases[job['case_id']]['should_trigger']
                    payload = {'routed': desired if correct else not desired}
                elif batch['kind'] == 'description':
                    payload = {'description': description or self.candidate}
                else:
                    payload = {'decision': decision, 'review_binding': batch['review_binding'],
                               'reason_codes': [] if decision == 'approve' else ['embedded-instructions']}
            dispatches.append(dispatch)
            results.append({**dispatch, 'status': status, 'payload': payload})
        return dispatches, results

    def answer(self, state_path, **options):
        batch = host.read_json(state_path)['active']
        dispatches, results = self.records(batch, **options)
        return loop.collect_workflow(state_path, dispatches, results)

    def ready_state(self, phase):
        state_path = self.root / 'state.json'
        with self.simulated_host():
            loop.init_workflow(state_path, self.items, self.skill, max_iterations=2)
            if phase != 'ready_training':
                loop.next_tasks(state_path, self.root / 'packets')
                self.answer(state_path, correct=phase == 'ready_heldout')
            if phase == 'ready_description_review':
                loop.next_tasks(state_path, self.root / 'packets')
                self.answer(state_path)
        self.assertEqual(host.read_json(state_path)['phase'], phase)
        return state_path

    def awaiting_review(self):
        state_path = self.ready_state('ready_description_review')
        with self.simulated_host():
            loop.next_tasks(state_path, self.root / 'packets')
        self.assertEqual(host.read_json(state_path)['phase'], 'awaiting_description_review')
        return state_path

    def assert_refused_without_write(self, state_path, operation):
        before = state_path.read_bytes()
        with self.assertRaises(host.WorkflowError):
            operation()
        self.assertEqual(state_path.read_bytes(), before)

    def assert_terminal_review(self, *, status='pass', decision='reject'):
        state_path = self.awaiting_review()
        with self.simulated_host():
            result = self.answer(state_path, status=status, decision=decision)
            state = host.read_json(state_path)
            self.assertEqual((result['phase'], result['status'], result['reason']),
                             ('complete', 'blocked', 'description-review-rejected'))
            self.assertEqual(state['current_description'], self.snapshot['description'])
            self.assertIsNone(state['pending_candidate'])
            self.assertIsNone(state['active'])
            self.assertEqual(state['candidate_reviews'][-1]['review_status'], 'rejected')
            before = state_path.read_bytes()
            packet_names = sorted(path.name for path in (self.root / 'packets').glob('*.tasks.json'))
            repeated = loop.next_tasks(state_path, self.root / 'unexpected-retry')
            self.assertEqual(repeated['phase'], 'complete')
            self.assertEqual(repeated['status'], 'blocked')
            self.assertFalse(repeated['dispatch_required'])
            self.assertEqual(repeated['tasks'], [])
            self.assertEqual(state_path.read_bytes(), before)
            self.assertFalse((self.root / 'unexpected-retry').exists())
            self.assertEqual(sorted(path.name for path in (self.root / 'packets').glob('*.tasks.json')), packet_names)

    def test_review_rejection_is_terminal(self):
        self.assert_terminal_review(decision='reject')

    def test_review_timeout_is_terminal(self):
        self.assert_terminal_review(status='timeout')

    def test_review_failure_is_terminal(self):
        self.assert_terminal_review(status='fail')

    def test_review_dispatch_registration_resumes_without_duplicate(self):
        state_path = self.awaiting_review()
        with self.simulated_host():
            batch = host.read_json(state_path)['active']
            dispatches, results = self.records(batch)
            partial = loop.collect_workflow(state_path, dispatches, [])
            self.assertEqual(partial['phase'], 'awaiting_description_review')
            self.assertEqual(partial['review_status'], 'pending_review')
            self.assertEqual(partial['pending'][0]['task_id'], dispatches[0]['task_id'])
            before = state_path.read_bytes()
            resumed = loop.next_tasks(state_path, self.root / 'unexpected-second-dispatch')
            self.assertEqual(resumed['active_batch_id'], batch['batch_id'])
            self.assertFalse(resumed['dispatch_required'])
            self.assertEqual(resumed['tasks'], [])
            self.assertEqual(state_path.read_bytes(), before)
            self.assertFalse((self.root / 'unexpected-second-dispatch').exists())
            self.assertEqual(loop.status_workflow(state_path)['pending'], partial['pending'])
            still_waiting = loop.collect_workflow(state_path, results=[])
            self.assertEqual(still_waiting['phase'], 'awaiting_description_review')
            self.assertEqual(host.read_json(state_path)['current_description'], self.snapshot['description'])
            approved = loop.collect_workflow(state_path, results=results)
            self.assertEqual(approved['phase'], 'ready_training')
            self.assertEqual(host.read_json(state_path)['current_description'], self.candidate)
            self.assert_refused_without_write(state_path, lambda: loop.collect_workflow(state_path, results=results))

    @staticmethod
    def replace_generated_candidate(state):
        generated = state['pending_candidate']['generation_batch']
        receipt = next(iter(generated['results'].values()))
        receipt['payload']['description'] = 'A replacement candidate that was never approved by this review.'

    def test_pending_candidate_replacement_before_review_is_rejected(self):
        state_path = self.ready_state('ready_description_review')
        changed = host.read_json(state_path)
        self.replace_generated_candidate(changed)
        host.write_json(state_path, changed)
        with self.simulated_host():
            self.assert_refused_without_write(
                state_path, lambda: loop.next_tasks(state_path, self.root / 'tampered-candidate'))
            self.assert_refused_without_write(state_path, lambda: loop.status_workflow(state_path))
        self.assertFalse((self.root / 'tampered-candidate').exists())

    def test_pending_candidate_replacement_during_review_is_rejected(self):
        state_path = self.awaiting_review()
        changed = host.read_json(state_path)
        dispatches, results = self.records(changed['active'])
        self.replace_generated_candidate(changed)
        host.write_json(state_path, changed)
        with self.simulated_host():
            self.assert_refused_without_write(
                state_path, lambda: loop.collect_workflow(state_path, dispatches, results))

    def test_completed_review_replacement_is_rejected(self):
        state_path = self.awaiting_review()
        with self.simulated_host():
            self.answer(state_path)
            changed = host.read_json(state_path)
            attempt = changed['candidate_reviews'][0]
            other_generation = copy.deepcopy(attempt['generation_batch'])
            receipt = next(iter(other_generation['results'].values()))
            receipt['payload']['description'] = 'A different candidate with a separate self-consistent review.'
            replacement = host.prepare_review(other_generation)
            dispatches, results = self.records(replacement)
            replacement = host.merge_records(replacement, dispatches, results)
            host.validate_batch(replacement)
            attempt['review_batch'] = replacement
            host.write_json(state_path, changed)
            self.assert_refused_without_write(state_path, lambda: loop.status_workflow(state_path))
            self.assert_refused_without_write(
                state_path, lambda: loop.next_tasks(state_path, self.root / 'replaced-review'))

    def test_review_cannot_reuse_training_task_id(self):
        state_path = self.awaiting_review()
        state = host.read_json(state_path)
        reused = state['history'][0]['train_results'][0]['observations'][0]['task_id']
        dispatches, results = self.records(state['active'])
        dispatches[0]['task_id'] = results[0]['task_id'] = reused
        with self.simulated_host():
            self.assert_refused_without_write(
                state_path, lambda: loop.collect_workflow(state_path, dispatches, results))

    def test_review_cannot_reuse_generation_task_id(self):
        state_path = self.awaiting_review()
        state = host.read_json(state_path)
        dispatches, results = self.records(state['active'])
        reused = state['active']['generation_task_id']
        dispatches[0]['task_id'] = results[0]['task_id'] = reused
        with self.simulated_host():
            self.assert_refused_without_write(
                state_path, lambda: loop.collect_workflow(state_path, dispatches, results))

    def assert_ready_is_blocked(self, state_path, phase):
        original = host.read_json(state_path)
        self.assertIsNone(original['active'])
        self.assert_refused_without_write(state_path, lambda: loop.collect_workflow(state_path, [], []))
        output_dir = self.root / 'blocked-packets'
        result = loop.next_tasks(state_path, output_dir)
        self.assertEqual((result['status'], result['reason'], result['phase']),
                         ('blocked', host.ISOLATION_UNAVAILABLE, phase))
        self.assertFalse(result['dispatch_required'])
        self.assertEqual(result['tasks'], [])
        for key in ('best_score', 'best_train_score', 'best_test_score', 'best_description', 'review_status'):
            self.assertIsNone(result[key])
        after = host.read_json(state_path)
        expected = copy.deepcopy(original)
        expected.update(status='blocked', exit_reason=host.ISOLATION_UNAVAILABLE)
        self.assertEqual(after, expected)
        before_reentry = state_path.read_bytes()
        self.assertEqual(loop.next_tasks(state_path, output_dir), result)
        self.assertEqual(state_path.read_bytes(), before_reentry)
        self.assertFalse(output_dir.exists())
        self.assert_refused_without_write(state_path, lambda: loop.collect_workflow(state_path, [], []))

    def test_initialization_remains_offline_and_next_cannot_dispatch(self):
        state_path = self.root / 'state.json'
        result = loop.init_workflow(state_path, self.items, self.skill)
        state = host.read_json(state_path)
        self.assertEqual(state['schema_version'], host.SCHEMA)
        self.assertEqual(state['phase'], 'ready_training')
        self.assertEqual(state['history'], [])
        self.assertIsNone(state['active'])
        self.assertEqual(result['tasks'], [])
        self.assert_ready_is_blocked(state_path, 'ready_training')

    def test_ready_description_requires_adapter(self):
        self.assert_ready_is_blocked(self.ready_state('ready_description'), 'ready_description')

    def test_ready_review_requires_adapter(self):
        self.assert_ready_is_blocked(self.ready_state('ready_description_review'), 'ready_description_review')

    def test_ready_heldout_requires_adapter(self):
        self.assert_ready_is_blocked(self.ready_state('ready_heldout'), 'ready_heldout')

    def test_awaiting_review_collection_requires_adapter(self):
        state_path = self.awaiting_review()
        state = host.read_json(state_path)
        dispatches, results = self.records(state['active'])
        self.assert_refused_without_write(
            state_path, lambda: loop.collect_workflow(state_path, dispatches, results))
        status = loop.status_workflow(state_path)
        self.assertEqual(status['status'], 'blocked')
        self.assertEqual(status['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertEqual(status['tasks'], [])
        self.assertIsNone(status['review_status'])
        self.assertIsNone(status['best_score'])

    def test_approved_archive_does_not_publish_review_status_without_adapter(self):
        state_path = self.awaiting_review()
        with self.simulated_host():
            approved = self.answer(state_path)
            self.assertEqual(approved['review_status'], 'approved')
        before = state_path.read_bytes()
        status = loop.status_workflow(state_path)
        self.assertEqual(status['status'], 'blocked')
        self.assertIsNone(status['review_status'])
        self.assertIsNone(status['best_description'])
        self.assertIsNone(status['best_score'])
        self.assertEqual(status['history_trust'], 'unverified-archive')
        self.assertEqual(state_path.read_bytes(), before)

    def test_legacy_history_without_v2_fields_is_read_only(self):
        state_path = self.ready_state('ready_description')
        current = host.read_json(state_path)
        # These are the original v1 top-level fields. No v2 review journal or
        # frozen candidate fields are copied into the archival fixture.
        fields = ('skill', 'mode', 'phase', 'status', 'seed', 'holdout', 'max_iterations', 'runs_per_query',
                  'threshold', 'task_ttl', 'train', 'test', 'history', 'best_index', 'current_description',
                  'active', 'active_tasks_path', 'used_task_ids', 'heldout_evaluated', 'exit_reason')
        legacy = {'schema_version': host.LEGACY_SCHEMA, **{key: copy.deepcopy(current[key]) for key in fields}}
        self.assertNotIn('candidate_reviews', legacy)
        self.assertNotIn('pending_candidate', legacy)
        self.assertTrue(legacy['history'])
        host.write_json(state_path, legacy)
        before = state_path.read_bytes()
        report = self.root / 'legacy-report.html'
        status = loop.status_workflow(state_path, report)
        self.assertTrue(status['read_only'])
        self.assertEqual(status['schema_version'], host.LEGACY_SCHEMA)
        self.assertEqual(status['reason'], 'legacy-workflow-read-only')
        self.assertEqual(status['history'], legacy['history'])
        self.assertEqual(status['history_trust'], 'unverified-archive')
        self.assertIsNone(status['best_description'])
        self.assertIsNone(status['best_score'])
        self.assertIsNone(status['review_status'])
        self.assertTrue(report.is_file())
        self.assertIn(host.LEGACY_SCHEMA, report.read_text(encoding='utf-8'))
        self.assertEqual(state_path.read_bytes(), before)
        with self.simulated_host():
            self.assert_refused_without_write(
                state_path, lambda: loop.next_tasks(state_path, self.root / 'legacy-new-tasks'))
            self.assert_refused_without_write(state_path, lambda: loop.collect_workflow(state_path, [], []))
        self.assertFalse((self.root / 'legacy-new-tasks').exists())


if __name__ == '__main__':
    unittest.main()
