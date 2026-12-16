"""离线 task 工作流回归；测试回执是合成材料，不是真实宿主触发证据。"""
from __future__ import annotations

import ast
from concurrent.futures import ThreadPoolExecutor
import copy
import io
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import host_tasks as host
from scripts import run_loop as loop
from scripts.safety import SafetyError


class HostWorkflowTests(unittest.TestCase):
    def setUp(self):
        # 只在进程内模拟未来可信适配器，保留既有事务/计分回归。
        # 生产无适配器的拒绝路径由 test_prompt_injection.py 和 CLI 测试单独验证。
        self.isolation = patch('scripts.host_tasks._trusted_execution_reason', return_value=None)
        self.isolation.start()
        self.addCleanup(self.isolation.stop)
        self.tmp = tempfile.TemporaryDirectory(prefix='mobilework-host-')
        self.root = Path(self.tmp.name).resolve()
        self.skill = self.root / 'demo-skill'
        self.skill.mkdir()
        (self.skill / 'SKILL.md').write_text('---\nname: demo-skill\ndescription: Summarize supplied meeting notes.\n---\n\n# Demo Skill\n\nPRIVATE_SKILL_BODY_MARKER\n', encoding="utf-8")
        self.snapshot = host.skill_snapshot(self.skill)
        self.items = [{'query': f'Meeting query {i}', 'should_trigger': True} for i in range(3)] + [{'query': f'Unrelated query {i}', 'should_trigger': False} for i in range(3)]
        self.sequence = 0

    def tearDown(self):
        self.tmp.cleanup()

    def records(self, batch, *, decisions=None, status='pass', description=None):
        dispatches, results = [], []
        for index, job in enumerate(batch['jobs']):
            self.sequence += 1
            dispatch = {key: job[key] for key in host.BINDING}
            dispatch['task_id'] = f'host-task-{self.sequence}'
            payload = {}
            if status == 'pass':
                if batch['kind'] == 'description':
                    payload = {'description': description}
                elif batch['kind'] == 'description_review':
                    payload = {'decision': 'approve', 'review_binding': batch['review_binding'], 'reason_codes': []}
                else:
                    payload = {'routed': decisions[index] if decisions is not None else True}
            dispatches.append(dispatch)
            results.append({**dispatch, 'status': status, 'payload': payload})
        return dispatches, results

    def answer_active(self, state_path, *, correct=True, description=None, status='pass'):
        state = host.read_json(state_path)
        batch = state['active']
        expected = {case['case_id']: case['should_trigger'] for case in batch.get('cases', [])}
        decisions = [(expected[job['case_id']] if correct else not expected[job['case_id']]) for job in batch['jobs']] if batch['kind'] == 'evaluation' else None
        dispatches, results = self.records(batch, decisions=decisions, description=description, status=status)
        return loop.collect_workflow(state_path, dispatches, results)

    def test_public_evaluation_packet_hides_labels_and_skill_body(self):
        batch = host.prepare_eval(self.snapshot, self.items)
        packet = host.public_tasks(batch)
        text = json.dumps(packet)
        self.assertNotIn('should_trigger', text)
        self.assertNotIn('PRIVATE_SKILL_BODY_MARKER', text)
        self.assertEqual(packet['max_parallel'], 3)
        self.assertEqual(packet['tasks'][0]['role'], 'routing_evaluator')
        self.assertNotIn('task_id', packet['tasks'][0]['return_contract'])
        self.assertEqual(len(packet['tasks']), 6)

    def test_observed_trigger_is_blocked_before_dispatch(self):
        batch = host.prepare_eval(self.snapshot, self.items, mode='observed_trigger')
        batch['verified'] = True
        batch['triggered'] = True
        self.assertEqual(host.public_tasks(batch)['tasks'], [])
        result = host.batch_result(batch)
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual(result['reason'], host.TRIGGER_UNAVAILABLE)
        self.assertIsNone(result['triggered'])
        for row in result['results']:
            self.assertIsNone(row['pass'])
            self.assertIsNone(row['trigger_rate'])
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, [{'run_id': 'made-up', 'case_id': 'made-up', 'candidate_id': batch['candidate_id'], 'task_id': 'task-1'}])

    def test_proxy_scores_are_separate_from_real_trigger(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1], runs_per_query=3)
        dispatches, records = self.records(batch, decisions=[True, True, False])
        result = host.batch_result(host.merge_records(batch, dispatches, records))
        row = result['results'][0]
        self.assertEqual(row['status'], 'pass')
        self.assertAlmostEqual(row['route_rate'], 2 / 3)
        self.assertTrue(row['routed'])
        for key in ('triggered', 'triggers', 'trigger_rate', 'tokens'):
            self.assertIsNone(row[key])

    def test_partial_collection_is_not_a_successful_negative(self):
        batch = host.prepare_eval(self.snapshot, self.items[-1:], runs_per_query=2)
        dispatches, records = self.records(batch, decisions=[False, False])
        partial = host.merge_records(batch, dispatches, records[:1])
        result = host.batch_result(partial)
        self.assertFalse(result['complete'])
        self.assertEqual(result['status'], 'not run')
        self.assertIsNone(result['results'][0]['pass'])
        self.assertIsNone(result['results'][0]['route_rate'])
        self.assertEqual(result['results'][0]['observations'][1]['task_id'], dispatches[1]['task_id'])

    def test_failed_tasks_never_count_as_correct_negative(self):
        for status in ('fail', 'blocked', 'timeout', 'not run'):
            with self.subTest(status=status):
                batch = host.prepare_eval(self.snapshot, self.items[-1:])
                dispatches, records = self.records(batch, status=status)
                result = host.batch_result(host.merge_records(batch, dispatches, records))
                self.assertTrue(result['complete'])
                self.assertEqual(result['status'], status)
                self.assertEqual(result['summary']['completed'], 0)
                self.assertIsNone(result['results'][0]['pass'])

    def test_binding_mismatches_and_unregistered_result_rejected(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch)
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, results=records)
        for key in (*host.BINDING, 'task_id'):
            changed = copy.deepcopy(records)
            changed[0][key] = 'wrong-binding'
            with self.subTest(key=key), self.assertRaises(host.WorkflowError):
                host.merge_records(batch, dispatches, changed)
        self.assertEqual(batch['dispatches'], {})
        self.assertEqual(batch['results'], {})

    def test_duplicate_dispatch_and_results_rejected(self):
        batch = host.prepare_eval(self.snapshot, self.items[:2])
        dispatches, records = self.records(batch)
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches + dispatches[:1])
        duplicate_task = copy.deepcopy(dispatches)
        duplicate_task[1]['task_id'] = duplicate_task[0]['task_id']
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, duplicate_task)
        partial = host.merge_records(batch, dispatches, records[:1])
        with self.assertRaises(host.WorkflowError):
            host.merge_records(partial, results=records[:1])
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, known_task_ids=[dispatches[0]['task_id']])

    def test_stored_journal_records_are_revalidated(self):
        batch = host.prepare_eval(self.snapshot, self.items[:2])
        dispatches, records = self.records(batch)
        merged = host.merge_records(batch, dispatches, records)
        rid = records[0]['run_id']
        corruptions = [
            lambda data: data['results'][rid].update(task_id='wrong-task'),
            lambda data: data['results'][rid].update(candidate_id='wrong-candidate'),
            lambda data: data['results'][rid].update(status='unknown'),
            lambda data: data['results'][rid].update(payload={'triggered': True, 'verified': True}),
            lambda data: data['dispatches'][records[1]['run_id']].update(task_id=dispatches[0]['task_id']),
        ]
        for corrupt in corruptions:
            data = copy.deepcopy(merged)
            corrupt(data)
            with self.assertRaises(host.WorkflowError):
                host.batch_result(data)

    def test_forged_evidence_fields_rejected(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch)
        records[0]['verified'] = True
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, records)
        del records[0]['verified']
        records[0]['payload'] = {'triggered': True}
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, records)

    def test_results_require_the_complete_contract(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch, status='blocked')
        del records[0]['payload']
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, records)
        dispatches, records = self.records(batch)
        training = host.batch_result(host.merge_records(batch, dispatches, records))
        optimizer = host.prepare_improvement(self.snapshot, training, [])
        optimizer['mode'] = 'observed_trigger'
        with self.assertRaises(host.WorkflowError):
            host.public_tasks(optimizer)

    def test_expiry_invalid_ttl_and_stale_candidate(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1], task_ttl=10)
        dispatches, records = self.records(batch)
        with patch('scripts.host_tasks.time.time', return_value=batch['expires_at'] + 1), self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, records)
        batch['description'] = 'A modified description.'
        with self.assertRaises(host.WorkflowError):
            host.batch_result(batch)
        for ttl in (0, float('inf'), float('nan'), 86401):
            with self.assertRaises(host.WorkflowError):
                host.prepare_eval(self.snapshot, self.items, task_ttl=ttl)

    def test_improvement_filters_heldout_data(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch, decisions=[False])
        training = host.batch_result(host.merge_records(batch, dispatches, records))
        optimizer = host.prepare_improvement(self.snapshot, training, [{'description': 'Previous.', 'train_passed': 0, 'train_total': 1,
                                                'test_results': [{'query': 'HOLDOUT_ONLY_SENTINEL'}], 'test_passed': 1}])
        public = host.public_tasks(optimizer)
        self.assertNotIn('HOLDOUT_ONLY_SENTINEL', json.dumps(public))
        self.assertNotIn('test_passed', json.dumps(public))
        self.assertEqual(public['tasks'][0]['role'], 'description_optimizer')
        self.assertIn('should_trigger', json.dumps(public))

    def test_improvement_rejects_complete_but_failed_execution(self):
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch, status='fail')
        training = host.batch_result(host.merge_records(batch, dispatches, records))
        self.assertTrue(training['complete'])
        with self.assertRaises(host.WorkflowError):
            host.prepare_improvement(self.snapshot, training, [])

    def test_description_validation_and_binding(self):
        for value in ('', 'Line one\nline two', '<description>Text</description>', 'x' * 1025):
            with self.assertRaises(host.WorkflowError):
                host.validate_description(value)
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch)
        training = host.batch_result(host.merge_records(batch, dispatches, records))
        optimizer = host.prepare_improvement(self.snapshot, training, [])
        receipts, outputs = self.records(optimizer, description='Summarize notes and extract action items.')
        result = host.batch_result(host.merge_records(optimizer, receipts, outputs))
        self.assertEqual(result['description'], 'Summarize notes and extract action items.')
        self.assertEqual(result['status'], 'pass')

    def test_partition_reproducibility_duplicates_and_small_classes(self):
        before = random.getstate()
        train, test = loop.split_eval_set(self.items, .4)
        self.assertEqual((train, test), loop.split_eval_set(self.items, .4))
        self.assertEqual(before, random.getstate())
        self.assertEqual({True, False}, {row['should_trigger'] for row in train})
        self.assertEqual({True, False}, {row['should_trigger'] for row in test})
        self.assertFalse({row['case_id'] for row in train} & {row['case_id'] for row in test})
        with self.assertRaises(host.WorkflowError):
            loop.split_eval_set(self.items + self.items[:1], .4)
        with self.assertRaises(host.WorkflowError):
            loop.split_eval_set(self.items[:1], .4)

    def test_state_resume_dispatch_registration_and_no_reissue(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        first = loop.next_tasks(state_path, self.root / 'packets')
        self.assertTrue(first['dispatch_required'])
        before = host.read_json(state_path)
        second = loop.next_tasks(state_path, self.root / 'unused-packets')
        self.assertFalse(second['dispatch_required'])
        self.assertEqual(first['active_batch_id'], second['active_batch_id'])
        self.assertFalse((self.root / 'unused-packets').exists())
        dispatches, _ = self.records(before['active'])
        updated = loop.collect_workflow(state_path, dispatches=dispatches)
        self.assertEqual(updated['status'], 'not run')
        self.assertEqual({row['task_id'] for row in updated['pending']}, {row['task_id'] for row in dispatches})
        self.assertEqual(host.read_json(state_path)['train'], before['train'])
        self.assertEqual(host.read_json(state_path)['test'], before['test'])

    def test_training_selects_candidate_then_final_heldout_once(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill, max_iterations=2)
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path, correct=False)
        self.assertEqual(result['phase'], 'ready_description')
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path, description='Summarize meeting notes and extract assigned action items.')
        self.assertEqual(result['phase'], 'ready_description_review')
        self.assertEqual(host.read_json(state_path)['current_description'], self.snapshot['description'])
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path)
        self.assertEqual(result['phase'], 'ready_training')
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path)
        self.assertEqual(result['phase'], 'ready_heldout')
        self.assertEqual(result['best_train_score'], 1)
        self.assertIsNone(result['best_test_score'])
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path, correct=False)
        self.assertEqual(result['phase'], 'complete')
        self.assertTrue(result['heldout_evaluated'])
        self.assertEqual(result['status'], 'fail')
        self.assertEqual(result['best_train_score'], 1)
        self.assertEqual(result['best_test_score'], 0)
        self.assertFalse(loop.next_tasks(state_path, self.root / 'packets')['dispatch_required'])
        self.assertEqual(len(result['history'][0]['test_results']), 0)
        self.assertEqual(len(result['history'][1]['test_results']), 2)
        with self.assertRaises(host.WorkflowError):
            loop.collect_workflow(state_path, [], [])

    def test_incomplete_training_stops_without_heldout(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        loop.next_tasks(state_path, self.root / 'packets')
        result = self.answer_active(state_path, status='timeout')
        self.assertEqual(result['status'], 'timeout')
        self.assertEqual(result['phase'], 'complete')
        self.assertFalse(result['heldout_evaluated'])
        self.assertIsNone(result['best_description'])

    def test_incomplete_heldout_has_no_score_and_is_not_reissued(self):
        for failure, partial in [('timeout', False), ('blocked', True)]:
            with self.subTest(failure=failure):
                state_path = self.root / (failure + '.json')
                loop.init_workflow(state_path, self.items, self.skill)
                loop.next_tasks(state_path, self.root / failure)
                self.answer_active(state_path)
                loop.next_tasks(state_path, self.root / failure)
                batch = host.read_json(state_path)['active']
                dispatches, records = self.records(batch, status=failure)
                if partial:
                    records[0].update(status='pass', payload={'routed': batch['cases'][0]['should_trigger']})
                result = loop.collect_workflow(state_path, dispatches, records)
                self.assertEqual(result['status'], failure)
                self.assertTrue(result['heldout_evaluated'])
                self.assertIsNone(result['best_test_score'])
                self.assertIsNone(result['history'][0]['test_passed'])
                self.assertEqual(len(result['history'][0]['test_results']), len(batch['cases']))
                self.assertEqual(loop.status_workflow(state_path)['status'], failure)
                self.assertFalse(loop.next_tasks(state_path, self.root / failure)['dispatch_required'])

    def test_active_evaluation_must_match_state_cases_candidate_and_options(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        loop.next_tasks(state_path, self.root / 'packets')
        original = host.read_json(state_path)
        other_skill = copy.deepcopy(self.snapshot)
        other_skill['name'] = 'another-skill'
        other_skill['content'] = other_skill['content'].replace('name: ' + self.snapshot['name'], 'name: another-skill', 1)
        other_skill['skill_digest'] = host._hash(other_skill['content'])
        replacements = [
            host.prepare_eval(self.snapshot, self.items[:1]),
            host.prepare_eval(self.snapshot, original['train'], description='Different candidate description.'),
            host.prepare_eval(self.snapshot, original['train'], threshold=.7),
            host.prepare_eval(self.snapshot, original['train'], runs_per_query=2),
            host.prepare_eval(self.snapshot, original['train'], task_ttl=60),
            host.prepare_eval(self.snapshot, original['train'], mode='observed_trigger'),
            host.prepare_eval(other_skill, original['train']),
        ]
        for batch in replacements:
            with self.subTest(batch=batch['candidate_id']):
                changed = copy.deepcopy(original)
                changed['active'] = batch
                host.write_json(state_path, changed)
                before = state_path.read_bytes()
                dispatches, records = self.records(batch)
                with self.assertRaises(host.WorkflowError):
                    loop.collect_workflow(state_path, dispatches, records)
                self.assertEqual(state_path.read_bytes(), before)

    def test_optimizer_material_and_heldout_case_binding_are_revalidated(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill, max_iterations=2)
        loop.next_tasks(state_path, self.root / 'packets')
        self.answer_active(state_path, correct=False)
        loop.next_tasks(state_path, self.root / 'packets')
        original = host.read_json(state_path)
        changed = copy.deepcopy(original)
        changed['active']['jobs'][0]['input']['training_examples'][0]['query'] = 'Substituted optimizer example.'
        host.write_json(state_path, changed)
        with self.assertRaises(host.WorkflowError):
            loop.status_workflow(state_path)
        host.write_json(state_path, original)
        self.answer_active(state_path, description='Summarize meeting notes and assigned actions.')
        self.assertEqual(host.read_json(state_path)['phase'], 'ready_description_review')
        loop.next_tasks(state_path, self.root / 'packets')
        self.answer_active(state_path)
        loop.next_tasks(state_path, self.root / 'packets')
        self.answer_active(state_path)
        loop.next_tasks(state_path, self.root / 'packets')
        original = host.read_json(state_path)
        original['active'] = host.prepare_eval(original['skill'], original['train'], description=original['current_description'])
        host.write_json(state_path, original)
        with self.assertRaises(host.WorkflowError):
            loop.status_workflow(state_path)

    def test_history_scores_and_best_index_are_not_trusted(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        loop.next_tasks(state_path, self.root / 'packets')
        self.answer_active(state_path)
        original = host.read_json(state_path)
        corruptions = [
            lambda state: state.update(best_index=100),
            lambda state: state.update(best_index=True),
            lambda state: state['history'][0].update(description='A forged candidate.'),
            lambda state: state['history'][0].update(train_passed=0),
            lambda state: state['history'][0]['train_results'][0].update(route_rate=0.123),
            lambda state: state['history'][0]['train_results'][0]['observations'][0].update(candidate_id='forged'),
            lambda state: state['skill'].update(content='Modified skill body.'),
        ]
        for corrupt in corruptions:
            changed = copy.deepcopy(original)
            corrupt(changed)
            host.write_json(state_path, changed)
            with self.assertRaises(host.WorkflowError):
                loop.status_workflow(state_path)

    def test_observed_workflow_does_not_create_task_packets(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill, mode='observed_trigger')
        result = loop.next_tasks(state_path, self.root / 'packets')
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual(result['phase'], 'ready_training')
        self.assertFalse(result['dispatch_required'])
        self.assertFalse((self.root / 'packets').exists())

    def test_state_lock_prevents_parallel_double_dispatch(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        def next_call():
            try:
                return loop.next_tasks(state_path, self.root / 'packets')
            except host.WorkflowError as error:
                return {'dispatch_required': False, 'reason': str(error)}
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: next_call(), [1, 2]))
        self.assertEqual(sum(item['dispatch_required'] for item in results), 1)
        self.assertEqual(len(list((self.root / 'packets').glob('*.tasks.json'))), 1)

    def test_expired_state_keeps_host_task_ids(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        loop.next_tasks(state_path, self.root / 'packets')
        batch = host.read_json(state_path)['active']
        dispatches, _ = self.records(batch)
        loop.collect_workflow(state_path, dispatches=dispatches)
        with patch('scripts.run_loop.time.time', return_value=batch['expires_at'] + 1):
            result = loop.status_workflow(state_path)
            self.assertEqual(result['status'], 'blocked')
            self.assertEqual(result['reason'], 'task-batch-expired')
            self.assertTrue(all(row['task_id'] for row in result['pending']))
            self.assertFalse(loop.next_tasks(state_path, self.root / 'packets')['dispatch_required'])

    def test_output_write_failure_can_regenerate_without_recounting(self):
        prepared = host.save_prepared_batch(host.prepare_eval(self.snapshot, self.items[:1]), self.root / 'batch')
        batch_path = Path(prepared['batch'])
        dispatches, records = self.records(host.read_json(batch_path))
        receipts, outputs, report = self.root / 'dispatches.json', self.root / 'results.json', self.root / 'summary.json'
        host.write_json(receipts, dispatches)
        host.write_json(outputs, records)
        actual_write = host.write_json
        def failing_write(path, value):
            if Path(path) == report:
                raise OSError('fixture failure')
            return actual_write(path, value)
        with patch('scripts.host_tasks.write_json', side_effect=failing_write), self.assertRaises((OSError, SafetyError)):
            host.collect_file(batch_path, receipts, outputs, report)
        self.assertTrue(host.read_json(batch_path)['closed'])
        result = host.collect_file(batch_path, None, None, report)
        self.assertEqual(result['summary']['passed'], 1)
        with self.assertRaises(host.WorkflowError):
            host.collect_file(batch_path, receipts, outputs, report)

    def test_state_write_failure_does_not_accept_receipts(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        loop.next_tasks(state_path, self.root / 'packets')
        original = state_path.read_bytes()
        dispatches, records = self.records(host.read_json(state_path)['active'])
        with patch('scripts.run_loop.write_json', side_effect=OSError('fixture failure')), self.assertRaises((OSError, SafetyError)):
            loop.collect_workflow(state_path, dispatches, records)
        self.assertEqual(state_path.read_bytes(), original)
        loop.collect_workflow(state_path, dispatches, records)

    def test_collection_cannot_replace_the_locked_inode(self):
        prepared = host.save_prepared_batch(host.prepare_eval(self.snapshot, self.items[:1]), self.root / 'prepared')
        batch_path = Path(prepared['batch'])
        before = batch_path.read_bytes()
        with self.assertRaises(host.WorkflowError):
            host.collect_file(batch_path, None, None, host.lock_path(batch_path))
        self.assertEqual(batch_path.read_bytes(), before)

    def test_report_cannot_replace_state_lock_or_active_task_packet(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        issued = loop.next_tasks(state_path, self.root / 'packets')
        before_lock = host.lock_path(state_path).stat().st_ino
        packet = Path(issued['tasks'])
        before_packet = packet.read_bytes()
        for path in (state_path, host.lock_path(state_path), packet):
            with self.subTest(path=path.name), self.assertRaises(host.WorkflowError):
                loop.status_workflow(state_path, path)
        self.assertEqual(host.lock_path(state_path).stat().st_ino, before_lock)
        self.assertEqual(packet.read_bytes(), before_packet)

    def test_case_alias_outputs_cannot_overwrite_private_artifacts(self):
        state_path = self.root / 'state.json'
        loop.init_workflow(state_path, self.items, self.skill)
        alias = self.root / 'STATE.JSON'
        if not alias.exists() or not alias.samefile(state_path):
            self.skipTest('filesystem is case sensitive')
        issued = loop.next_tasks(state_path, self.root / 'packets')
        packet = Path(issued['tasks'])
        for path in (alias, self.root / '.STATE.JSON.LOCK', packet.with_name(packet.name.upper())):
            before = state_path.read_bytes()
            with self.subTest(path=path.name), self.assertRaises(host.WorkflowError):
                loop.status_workflow(state_path, path)
            self.assertEqual(state_path.read_bytes(), before)
        prepared = host.save_prepared_batch(host.prepare_eval(self.snapshot, self.items[:1]), self.root / 'prepared')
        batch_path = Path(prepared['batch'])
        self.assertFalse(host.lock_path(batch_path).exists())
        for path in (batch_path.with_name('.BATCH.JSON.LOCK'), batch_path.with_name('BATCH.JSON')):
            before = batch_path.read_bytes()
            with self.subTest(path=path.name), self.assertRaises(host.WorkflowError):
                host.collect_file(batch_path, None, None, path)
            self.assertEqual(batch_path.read_bytes(), before)

    def test_state_and_record_symlinks_are_rejected(self):
        target = self.root / 'target.json'
        host.write_json(target, [])
        link = self.root / 'link.json'
        link.symlink_to(target)
        with self.assertRaises(SafetyError):
            host.read_json(link)
        with self.assertRaises(SafetyError):
            loop.init_workflow(link, self.items, self.skill)

    def test_credential_shaped_content_is_not_saved(self):
        value = 'sk-' + 'Q' * 32
        with self.assertRaises(SafetyError):
            host.prepare_eval(self.snapshot, [{'query': value, 'should_trigger': True}])
        batch = host.prepare_eval(self.snapshot, self.items[:1])
        dispatches, records = self.records(batch)
        records[0]['payload']['routed'] = value
        with self.assertRaises(host.WorkflowError):
            host.merge_records(batch, dispatches, records)
        self.assertEqual(batch['results'], {})

    def test_no_runtime_auth_or_network_imports(self):
        scripts = Path(__file__).resolve().parents[1] / 'scripts'
        for name in ('host_tasks.py', 'run_eval.py', 'improve_description.py', 'run_loop.py'):
            source = (scripts / name).read_text(encoding="utf-8")
            tree = ast.parse(source)
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    self.assertFalse({'subprocess', 'socket', 'urllib', 'requests'} & {alias.name.split('.')[0] for alias in node.names})
                if isinstance(node, ast.Attribute):
                    self.assertNotEqual(node.attr, 'environ')
        self.assertFalse((scripts / 'opencode_runner.py').exists())

    def test_cli_migration_and_invalid_arguments_do_not_echo_values(self):
        scripts = Path(__file__).resolve().parents[1]
        marker = 'PRIVATE_ARGUMENT_SENTINEL'
        for module, arguments in [('scripts.run_eval', ['--credential-env', marker]),
                                  ('scripts.improve_description', ['--model=' + marker]),
                                  ('scripts.run_loop', ['--opencode-bin', marker]),
                                  ('scripts.run_eval', ['prepare', '--task-ttl', marker])]:
            result = subprocess.run([sys.executable, '-B', '-m', module, *arguments], cwd=scripts, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(result.returncode, 2)
            self.assertNotIn(marker, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)['status'], 'blocked')

    def test_cli_prepare_and_collect_smoke(self):
        scripts = Path(__file__).resolve().parents[1]
        eval_file = self.root / 'evals.json'
        host.write_json(eval_file, self.items[:1])
        command = [sys.executable, '-B', '-m', 'scripts.run_eval']
        prepared = subprocess.run(command + ['prepare', '--eval-set', str(eval_file), '--skill-path', str(self.skill), '--output-dir', str(self.root / 'prepared')], cwd=scripts, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(prepared.returncode, 2, prepared.stdout + prepared.stderr)
        prepared_data = json.loads(prepared.stdout)
        self.assertEqual(prepared_data['reason'], host.ISOLATION_UNAVAILABLE)
        self.assertFalse(prepared_data['dispatch_required'])
        self.assertEqual(prepared_data['tasks'], [])
        self.assertEqual(host.read_json(Path(prepared_data['tasks_path']))['tasks'], [])
        batch_path = Path(prepared_data['batch'])
        before = batch_path.read_bytes()
        dispatches, records = self.records(host.read_json(batch_path))
        host.write_json(self.root / 'dispatches.json', dispatches)
        host.write_json(self.root / 'records.json', records)
        collected = subprocess.run(command + ['collect', '--batch', str(batch_path), '--dispatches', str(self.root / 'dispatches.json'), '--results', str(self.root / 'records.json'), '--output', str(self.root / 'report.json')], cwd=scripts, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(collected.returncode, 2, collected.stdout + collected.stderr)
        self.assertEqual(json.loads(collected.stdout)['status'], 'blocked')
        self.assertEqual(batch_path.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
