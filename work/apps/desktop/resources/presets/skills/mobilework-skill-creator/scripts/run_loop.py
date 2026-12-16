"""宿主 task 的离线评测状态机；训练选优后仅评测一次留出集。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global BINDING, EVIDENCE_BOUNDARY, LEGACY_SCHEMA, SCHEMA, STATUSES, SafeParser, SafetyError, WorkflowError, _validated_batch_result, atomic_write, batch_result, candidate_id, emit, execution_block_reason, file_lock, generate_html, lock_path, merge_records, output_conflicts, prepare_eval, prepare_improvement, prepare_review, public_tasks, read_json, reject_legacy_options, require_trusted_execution, review_binding_for, safe_failure, safe_mkdir, safe_path, safe_root, skill_snapshot, validate_batch, validate_description, validate_eval_set, validate_options, validate_skill_snapshot, write_json
    try:
        from .host_tasks import SCHEMA, LEGACY_SCHEMA, STATUSES, BINDING, EVIDENCE_BOUNDARY, SafeParser, WorkflowError, _validated_batch_result, batch_result, candidate_id, emit, execution_block_reason, file_lock, lock_path, merge_records, output_conflicts, prepare_eval, prepare_improvement, prepare_review, public_tasks, read_json, reject_legacy_options, require_trusted_execution, review_binding_for, safe_failure, skill_snapshot, validate_batch, validate_description, validate_eval_set, validate_options, validate_skill_snapshot, write_json
        from .generate_report import generate_html
        from .safety import SafetyError, atomic_write, safe_mkdir, safe_path, safe_root
    except ImportError:
        from host_tasks import SCHEMA, LEGACY_SCHEMA, STATUSES, BINDING, EVIDENCE_BOUNDARY, SafeParser, WorkflowError, _validated_batch_result, batch_result, candidate_id, emit, execution_block_reason, file_lock, lock_path, merge_records, output_conflicts, prepare_eval, prepare_improvement, prepare_review, public_tasks, read_json, reject_legacy_options, require_trusted_execution, review_binding_for, safe_failure, skill_snapshot, validate_batch, validate_description, validate_eval_set, validate_options, validate_skill_snapshot, write_json
        from generate_report import generate_html
        from safety import SafetyError, atomic_write, safe_mkdir, safe_path, safe_root


if __name__ != "__main__":
    _load_runtime()

import copy
import math
from pathlib import Path
import random
import re
import time

PHASES = {'ready_training', 'awaiting_training', 'ready_description', 'awaiting_description',
          'ready_description_review', 'awaiting_description_review', 'ready_heldout', 'awaiting_heldout', 'complete'}
LEGACY_PHASES = PHASES - {'ready_description_review', 'awaiting_description_review'}
EXIT_REASONS = {None, 'incomplete-training-evaluation', 'candidate-repeated', 'heldout-disabled',
                'description-improvement-failed', 'description-review-rejected', 'final-heldout-complete',
                'trusted-tool-isolation-unavailable', 'trusted-trigger-collector-unavailable',
                'empty-task-batch-cannot-dispatch'}


def split_eval_set(eval_set, holdout: float, seed: int = 42):
    if type(holdout) not in (int, float) or not 0 <= holdout < 1:
        raise WorkflowError('invalid-holdout')
    items = validate_eval_set(eval_set)
    if holdout == 0:
        return items, []
    groups = [[row for row in items if row['should_trigger'] == desired] for desired in (True, False)]
    if any(len(group) < 2 for group in groups):
        raise WorkflowError('holdout-needs-two-cases-per-class')
    rng, train, test = random.Random(seed), [], []
    for group in groups:
        rng.shuffle(group)
        count = min(len(group) - 1, max(1, round(len(group) * holdout)))
        test.extend(group[:count])
        train.extend(group[count:])
    return train, test


def _checked_history_result(state, record, key, cases):
    """Recalculate stored scores from bound task receipts, not cached counters."""
    rows = record.get(key)
    if not isinstance(rows, list) or len(rows) != len(cases):
        raise WorkflowError('invalid-workflow-history-results')
    batch = prepare_eval(state['skill'], cases, description=record['description'], mode=state['mode'],
                         runs_per_query=state['runs_per_query'], threshold=state['threshold'], task_ttl=state['task_ttl'])
    if key == 'train_results':
        batch['batch_id'] = record.get('training_batch_id')
    batch.update(jobs=[], dispatches={}, results={}, closed=True)
    for case, row in zip(cases, rows):
        if not isinstance(row, dict) or not isinstance(row.get('observations'), list):
            raise WorkflowError('invalid-workflow-history-observations')
        for observation in row['observations']:
            if not isinstance(observation, dict) or any(key not in observation for key in (*BINDING, 'task_id', 'status')):
                raise WorkflowError('invalid-workflow-history-observation')
            job = {key: observation[key] for key in BINDING}
            job.update(role='routing_evaluator', input={'query': case['query'], 'skill_name': state['skill']['name'], 'description': record['description']})
            batch['jobs'].append(job)
            dispatch = {key: observation[key] for key in (*BINDING, 'task_id')}
            batch['dispatches'][job['run_id']] = dispatch
            batch['results'][job['run_id']] = {**dispatch, 'status': observation['status'],
                'payload': {'routed': observation.get('routed')} if observation['status'] == 'pass' else {}}
    # This private calculation only checks an existing journal. Advancing the
    # workflow and publishing a new score still require the execution gate.
    result = _validated_batch_result(batch)
    if result['results'] != rows:
        raise WorkflowError('workflow-history-score-mismatch')
    return result


def _validate_history(state):
    if len(state['history']) > state['max_iterations'] or type(state.get('heldout_evaluated')) is not bool:
        raise WorkflowError('invalid-workflow-history')
    best_index, seen_candidates, seen_tasks, tested = None, set(), set(), []
    for index, record in enumerate(state['history']):
        if not isinstance(record, dict):
            raise WorkflowError('invalid-workflow-history-record')
        description = validate_description(record.get('description'))
        candidate = candidate_id(state['skill'], description)
        if (record.get('candidate_id') != candidate or candidate in seen_candidates or type(record.get('iteration')) is not int
                or record['iteration'] != index + 1 or record.get('mode') != state['mode']
                or type(record.get('test_total')) is not int or record['test_total'] != len(state['test'])):
            raise WorkflowError('workflow-history-candidate-mismatch')
        seen_candidates.add(candidate)
        result = _checked_history_result(state, record, 'train_results', state['train'])
        summary = result['summary']
        if (record.get('status') != result['status'] or type(record.get('train_passed')) is not int
                or type(record.get('train_total')) is not int or record['train_passed'] != summary['passed']
                or record['train_total'] != summary['total']):
            raise WorkflowError('workflow-history-summary-mismatch')
        complete = summary['completed'] == summary['total']
        if not complete and (index != len(state['history']) - 1 or state['phase'] != 'complete'):
            raise WorkflowError('unexpected-incomplete-training-history')
        if complete and (best_index is None or summary['passed'] > state['history'][best_index]['train_passed']):
            best_index = index
        if not isinstance(record.get('test_results'), list):
            raise WorkflowError('invalid-heldout-history')
        result_sets = [record['train_results']]
        if record['test_results']:
            if not state['test']:
                raise WorkflowError('unexpected-heldout-history')
            heldout = _checked_history_result(state, record, 'test_results', state['test'])
            summary = heldout['summary']
            expected_passed = summary['passed'] if summary['completed'] == summary['total'] else None
            if (record.get('test_passed') != expected_passed
                    or expected_passed is not None and type(record.get('test_passed')) is not int):
                raise WorkflowError('heldout-history-score-mismatch')
            tested.append(index)
            result_sets.append(record['test_results'])
        elif record.get('test_passed') is not None:
            raise WorkflowError('missing-heldout-history')
        for rows in result_sets:
            for row in rows:
                for observation in row['observations']:
                    task_id = observation['task_id']
                    if task_id in seen_tasks:
                        raise WorkflowError('reused-history-task-id')
                    seen_tasks.add(task_id)
    stored_index = state.get('best_index')
    if (stored_index is not None and type(stored_index) is not int) or stored_index != best_index:
        raise WorkflowError('workflow-best-candidate-mismatch')
    if tested != ([best_index] if state['heldout_evaluated'] else []):
        raise WorkflowError('workflow-heldout-history-mismatch')
    if not seen_tasks.issubset(set(state['used_task_ids'])):
        raise WorkflowError('missing-completed-task-receipt')
    return seen_tasks


def _training_material(state, history=None):
    last = (state['history'] if history is None else history)[-1]
    return {'mode': state['mode'], 'skill_name': state['skill']['name'], 'candidate_id': last['candidate_id'],
            'results': last['train_results'], 'complete': True}


def _validate_generation(state, attempt):
    if (not isinstance(attempt, dict) or type(attempt.get('source_iteration')) is not int
            or not 1 <= attempt['source_iteration'] <= len(state['history'])):
        raise WorkflowError('invalid-description-attempt')
    history = state['history'][:attempt['source_iteration']]
    batch = attempt.get('generation_batch')
    validate_batch(batch)
    expected = prepare_improvement(state['skill'], _training_material(state, history), history,
                                   description=history[-1]['description'], task_ttl=state['task_ttl'])
    if (batch.get('kind') != 'description' or not batch['closed']
            or any(batch.get(key) != expected.get(key) for key in
                   ('skill_name', 'skill_digest', 'description', 'mode', 'material_digest'))
            or any(batch['jobs'][0].get(key) != expected['jobs'][0].get(key)
                   for key in ('case_id', 'candidate_id', 'role', 'input'))):
        raise WorkflowError('description-attempt-material-mismatch')
    result = _validated_batch_result(batch)
    if (result['status'] != 'pass' or not result['complete'] or result.get('review_status') != 'pending_review'
            or result.get('review_binding') != review_binding_for(batch)):
        raise WorkflowError('invalid-generated-candidate')
    if (attempt.get('candidate_description') != result['description']
            or any(attempt.get(key) != result.get(key) for key in
                   ('material_digest', 'generation_task_id', 'review_binding'))):
        raise WorkflowError('pending-candidate-binding-mismatch')
    return result


def _validate_review_pair(attempt, generated):
    review = attempt.get('review_batch')
    validate_batch(review)
    result = _validated_batch_result(review)
    generation = attempt['generation_batch']
    if (review['kind'] != 'description_review' or not review['closed'] or not result['complete']
            or any(review.get(key) != generation.get(key) for key in ('skill_name', 'skill_digest', 'description', 'mode'))
            or any(result.get(key) != generated.get(key) for key in
                   ('description', 'generation_task_id', 'review_binding', 'material_digest'))
            or result.get('review_task_id') == generated['generation_task_id']):
        raise WorkflowError('description-review-binding-mismatch')
    if result.get('review_status') not in {'approved', 'rejected'}:
        raise WorkflowError('incomplete-description-review')
    return result


def _validate_candidates(state, seen_tasks):
    reviews, pending = state.get('candidate_reviews'), state.get('pending_candidate')
    if not isinstance(reviews, list) or len(reviews) > state['max_iterations'] or pending is not None and not isinstance(pending, dict):
        raise WorkflowError('invalid-candidate-review-journal')
    approved, iterations = {}, set()
    for attempt in reviews + ([pending] if pending is not None else []):
        generated = _validate_generation(state, attempt)
        index = attempt['source_iteration']
        if index in iterations:
            raise WorkflowError('duplicate-description-attempt')
        iterations.add(index)
        batches = [attempt['generation_batch']]
        if attempt is pending:
            if (attempt.get('review_status') != 'pending_review' or attempt.get('review_batch') is not None
                    or index != len(state['history'])
                    or state['phase'] not in {'ready_description_review', 'awaiting_description_review'}
                    or state['current_description'] != state['history'][-1]['description']):
                raise WorkflowError('pending-candidate-phase-mismatch')
        else:
            reviewed = _validate_review_pair(attempt, generated)
            if attempt.get('review_status') != reviewed['review_status']:
                raise WorkflowError('candidate-review-status-mismatch')
            batches.append(attempt['review_batch'])
            if reviewed['review_status'] == 'approved':
                approved[index] = reviewed['description']
            elif (index != len(state['history']) or state['phase'] != 'complete'
                  or state['status'] != 'blocked' or state.get('exit_reason') != 'description-review-rejected'):
                raise WorkflowError('rejected-candidate-phase-mismatch')
        for batch in batches:
            for dispatch in batch['dispatches'].values():
                task_id = dispatch['task_id']
                if task_id in seen_tasks:
                    raise WorkflowError('reused-candidate-task-id')
                seen_tasks.add(task_id)
    if not seen_tasks.issubset(set(state['used_task_ids'])):
        raise WorkflowError('missing-completed-task-receipt')
    for index, record in enumerate(state['history']):
        expected = state['skill']['description'] if index == 0 else approved.get(index)
        if record['description'] != expected:
            raise WorkflowError('unreviewed-training-candidate')
    if state['phase'] in {'ready_description_review', 'awaiting_description_review'} and pending is None:
        raise WorkflowError('missing-pending-candidate')
    current = state['skill']['description'] if not state['history'] else state['history'][-1]['description']
    if state['phase'] in {'ready_training', 'awaiting_training'} and state['history']:
        current = approved.get(len(state['history']))
    if state['current_description'] != current:
        raise WorkflowError('unreviewed-current-description')


def _validate_active(state):
    batch, phase = state['active'], state['phase']
    validate_batch(batch)
    description = state['history'][state['best_index']]['description'] if phase == 'awaiting_heldout' else state['current_description']
    if (batch['skill_name'] != state['skill']['name'] or batch['skill_digest'] != state['skill']['skill_digest']
            or batch['description'] != description or batch['mode'] != state['mode'] or batch['closed']
            or type(batch.get('created_at')) not in (int, float) or not math.isfinite(batch['created_at'])
            or not math.isclose(batch['expires_at'] - batch['created_at'], state['task_ttl'], rel_tol=0, abs_tol=.001)):
        raise WorkflowError('active-workflow-binding-mismatch')
    if set(state['used_task_ids']) & {record['task_id'] for record in batch['dispatches'].values()}:
        raise WorkflowError('reused-active-task-id')
    if phase == 'awaiting_description':
        expected = prepare_improvement(state['skill'], _training_material(state), state['history'],
                                       description=description, task_ttl=state['task_ttl'])
        if batch['kind'] != 'description' or any(batch['jobs'][0].get(key) != expected['jobs'][0][key] for key in ('case_id', 'candidate_id', 'role', 'input')):
            raise WorkflowError('active-description-material-mismatch')
    elif phase == 'awaiting_description_review':
        generated = _validate_generation(state, state['pending_candidate'])
        if (batch['kind'] != 'description_review' or batch.get('candidate_description') != generated['description']
                or any(batch.get(key) != generated.get(key)
                       for key in ('generation_task_id', 'review_binding', 'material_digest'))):
            raise WorkflowError('active-review-material-mismatch')
    else:
        cases = state['test'] if phase == 'awaiting_heldout' else state['train']
        if (batch['kind'] != 'evaluation' or batch.get('cases') != cases
                or batch.get('runs_per_query') != state['runs_per_query'] or batch.get('threshold') != state['threshold']):
            raise WorkflowError('active-evaluation-material-mismatch')


def _validate_legacy_history(state):
    """Validate enough for inert archival display, never authenticate v1 receipts."""
    if len(state['history']) > state['max_iterations'] or type(state.get('heldout_evaluated')) is not bool:
        raise WorkflowError('invalid-workflow-history')
    best = state.get('best_index')
    if best is not None and (type(best) is not int or not 0 <= best < len(state['history'])):
        raise WorkflowError('invalid-workflow-best-index')
    for record in state['history']:
        if not isinstance(record, dict):
            raise WorkflowError('invalid-workflow-history-record')
        validate_description(record.get('description'))
        if (type(record.get('train_passed')) is not int or type(record.get('train_total')) is not int
                or not 0 <= record['train_passed'] <= record['train_total'] <= 1000
                or type(record.get('test_total')) is not int or not 0 <= record['test_total'] <= 1000
                or record.get('test_passed') is not None and
                   (type(record['test_passed']) is not int or not 0 <= record['test_passed'] <= record['test_total'])
                or not isinstance(record.get('train_results'), list) or not isinstance(record.get('test_results'), list)):
            raise WorkflowError('invalid-workflow-history-summary')
    if state.get('active') is not None and not isinstance(state['active'], dict):
        raise WorkflowError('invalid-legacy-active-batch')


def _load_state(path: Path, *, allow_legacy=False):
    state = read_json(path)
    if not isinstance(state, dict) or state.get('schema_version') not in {SCHEMA, LEGACY_SCHEMA}:
        raise WorkflowError('invalid-workflow-state')
    legacy = state['schema_version'] == LEGACY_SCHEMA
    if legacy and not allow_legacy:
        raise WorkflowError('legacy-workflow-read-only')
    if state.get('phase') not in (LEGACY_PHASES if legacy else PHASES):
        raise WorkflowError('invalid-workflow-state')
    validate_options(state.get('mode'), state.get('runs_per_query'), state.get('threshold'), state.get('task_ttl'))
    if type(state.get('max_iterations')) is not int or not 1 <= state['max_iterations'] <= 20:
        raise WorkflowError('invalid-iteration-limit')
    if not isinstance(state.get('skill'), dict) or not isinstance(state.get('history'), list) or not isinstance(state.get('used_task_ids'), list):
        raise WorkflowError('invalid-workflow-journal')
    validate_skill_snapshot(state['skill'])
    if (state.get('status') not in STATUSES or state.get('seed') != 42
            or type(state.get('holdout')) not in (int, float) or not 0 <= state['holdout'] < 1
            or any(not isinstance(task_id, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}', task_id) for task_id in state['used_task_ids'])
            or len(state['used_task_ids']) != len(set(state['used_task_ids']))):
        raise WorkflowError('invalid-workflow-metadata')
    validate_description(state.get('current_description'))
    train = validate_eval_set(state.get('train'))
    test = validate_eval_set(state['test']) if state.get('test') else []
    if train != state['train'] or test != state['test'] or {row['case_id'] for row in train} & {row['case_id'] for row in test}:
        raise WorkflowError('workflow-partition-mismatch')
    if legacy:
        _validate_legacy_history(state)
        return state
    if state.get('exit_reason') is not None and (not isinstance(state['exit_reason'], str) or state['exit_reason'] not in EXIT_REASONS):
        raise WorkflowError('invalid-workflow-exit-reason')
    if 'pending_candidate' not in state or 'candidate_reviews' not in state:
        raise WorkflowError('missing-candidate-review-journal')
    seen_tasks = _validate_history(state)
    _validate_candidates(state, seen_tasks)
    if state['phase'].endswith('description') and (not state['history'] or state['current_description'] != state['history'][-1]['description']):
        raise WorkflowError('workflow-description-phase-mismatch')
    if state['phase'].endswith('heldout') and (state['best_index'] is None or not state['test'] or state['heldout_evaluated']):
        raise WorkflowError('workflow-heldout-phase-mismatch')
    if state.get('active'):
        if not state['phase'].startswith('awaiting_'):
            raise WorkflowError('unexpected-active-batch')
        if not isinstance(state.get('active_tasks_path'), str) or not Path(state['active_tasks_path']).is_absolute():
            raise WorkflowError('missing-active-task-packet-path')
        _validate_active(state)
    elif state['phase'].startswith('awaiting_'):
        raise WorkflowError('missing-active-batch')
    return state


def workflow_status(state: dict) -> dict:
    legacy = state.get('schema_version') == LEGACY_SCHEMA
    best = state['history'][state['best_index']] if state.get('best_index') is not None else None
    active = state.get('active')
    status, reason = state.get('status', 'not run'), state.get('exit_reason')
    isolation_reason = execution_block_reason(active if active else {'mode': state['mode']})
    if legacy:
        status, reason = 'blocked', 'legacy-workflow-read-only'
    elif isolation_reason:
        status, reason = 'blocked', isolation_reason
    elif active and time.time() > active['expires_at']:
        status, reason = 'blocked', 'task-batch-expired'
    pending = []
    if active and not legacy and not isolation_reason:
        for job in active['jobs']:
            if job['run_id'] not in active['results']:
                pending.append({key: job[key] for key in ('run_id', 'case_id', 'candidate_id')})
                pending[-1]['task_id'] = active['dispatches'].get(job['run_id'], {}).get('task_id')
    trusted_best = best if not legacy and not isolation_reason else None
    pending_candidate = None if legacy else state.get('pending_candidate')
    reviews = [] if legacy else state.get('candidate_reviews', [])
    review_status = 'pending_review' if pending_candidate else reviews[-1]['review_status'] if reviews else None
    return {'schema_version': state['schema_version'], 'skill_name': state['skill']['name'], 'mode': state['mode'], 'status': status,
            'phase': state['phase'], 'reason': reason, 'seed': state['seed'], 'holdout': state['holdout'],
            'train_size': len(state['train']), 'test_size': len(state['test']), 'iterations_run': len(state['history']),
            'original_description': state['skill']['original_description'], 'best_description': trusted_best['description'] if trusted_best else None,
            'best_score': f"{trusted_best['train_passed']}/{trusted_best['train_total']}" if trusted_best else None,
            'best_train_score': trusted_best['train_passed'] / trusted_best['train_total'] if trusted_best else None,
            'best_test_score': trusted_best['test_passed'] / trusted_best['test_total'] if trusted_best and trusted_best.get('test_passed') is not None and trusted_best['test_total'] else None,
            'history': copy.deepcopy(state['history']), 'heldout_evaluated': state['heldout_evaluated'],
            'history_trust': 'unverified-archive' if legacy or isolation_reason else 'bound-task-records',
            'read_only': legacy, 'review_status': None if legacy or isolation_reason else review_status,
            'triggered': None, 'trigger_rate': None, 'tokens': None, 'evidence_boundary': EVIDENCE_BOUNDARY,
            'active_batch_id': active.get('batch_id') if active else None, 'pending': pending, 'dispatch_required': False, 'tasks': []}


def init_workflow(state_path: Path, eval_set, skill_path: Path, *, description=None, mode='routing_proxy', holdout=.4,
                  max_iterations=5, runs_per_query=1, threshold=.5, task_ttl=3600):
    validate_options(mode, runs_per_query, threshold, task_ttl)
    if type(max_iterations) is not int or not 1 <= max_iterations <= 20:
        raise WorkflowError('invalid-iteration-limit')
    train, test = split_eval_set(eval_set, holdout, 42)
    skill = skill_snapshot(skill_path, description)
    state = {'schema_version': SCHEMA, 'skill': skill, 'mode': mode, 'phase': 'ready_training', 'status': 'not run',
             'seed': 42, 'holdout': holdout, 'max_iterations': max_iterations, 'runs_per_query': runs_per_query,
             'threshold': threshold, 'task_ttl': task_ttl, 'train': train, 'test': test, 'history': [], 'best_index': None,
             'current_description': skill['description'], 'active': None, 'active_tasks_path': None,
             'used_task_ids': [], 'heldout_evaluated': False, 'exit_reason': None,
             'pending_candidate': None, 'candidate_reviews': []}
    with file_lock(state_path):
        path = Path(state_path).absolute()
        if safe_path(safe_root(path.parent), path.name).exists():
            raise WorkflowError('workflow-state-already-exists')
        write_json(state_path, state)
    return workflow_status(state)


def _finish_training(state, result):
    require_trusted_execution({'mode': state['mode']})
    summary = result['summary']
    record = {'candidate_id': result['candidate_id'], 'iteration': len(state['history']) + 1, 'description': result['description'],
              'mode': state['mode'], 'status': result['status'], 'train_passed': summary['passed'], 'train_total': summary['total'],
              'train_results': result['results'], 'test_results': [], 'test_passed': None, 'test_total': len(state['test']),
              'training_batch_id': result['batch_id']}
    state['history'].append(record)
    if summary['completed'] != summary['total']:
        state.update(phase='complete', status=result['status'], exit_reason='incomplete-training-evaluation')
        return
    if state['best_index'] is None or summary['passed'] > state['history'][state['best_index']]['train_passed']:
        state['best_index'] = len(state['history']) - 1
    if summary['passed'] == summary['total'] or len(state['history']) >= state['max_iterations']:
        _ready_final(state)
    else:
        state.update(phase='ready_description', status='not run')


def _ready_final(state):
    require_trusted_execution({'mode': state['mode']})
    best = state['history'][state['best_index']]
    if state['test']:
        state.update(phase='ready_heldout', status='not run')
    else:
        state.update(phase='complete', status='pass' if best['train_passed'] == best['train_total'] else 'fail', exit_reason='heldout-disabled')


def _finish_description(state, result, batch):
    require_trusted_execution(batch)
    if result['status'] != 'pass':
        state.update(phase='complete', status=result['status'], exit_reason='description-improvement-failed')
        return
    if result.get('review_status') != 'pending_review':
        raise WorkflowError('candidate-review-required')
    attempt = {'source_iteration': len(state['history']), 'generation_batch': copy.deepcopy(batch),
               'review_batch': None, 'review_status': 'pending_review',
               'candidate_description': result['description'],
               **{key: result[key] for key in ('material_digest', 'generation_task_id', 'review_binding')}}
    _validate_generation(state, attempt)
    # A syntactically valid answer is still untrusted. Keep the current
    # description unchanged until a separate newly dispatched task approves it.
    state.update(pending_candidate=attempt, phase='ready_description_review', status='not run', exit_reason=None)


def _finish_description_review(state, result, batch):
    require_trusted_execution(batch)
    attempt = copy.deepcopy(state['pending_candidate'])
    generated = _validate_generation(state, attempt)
    attempt['review_batch'] = copy.deepcopy(batch)
    reviewed = _validate_review_pair(attempt, generated)
    if any(result.get(key) != reviewed.get(key) for key in
           ('description', 'review_status', 'review_binding', 'material_digest', 'generation_task_id', 'review_task_id')):
        raise WorkflowError('description-review-result-mismatch')
    attempt['review_status'] = reviewed['review_status']
    state['candidate_reviews'].append(attempt)
    state['pending_candidate'] = None
    if reviewed['review_status'] != 'approved' or reviewed['status'] != 'pass':
        state.update(phase='complete', status='blocked', exit_reason='description-review-rejected')
        return
    description = reviewed['description']
    if description in {row['description'] for row in state['history']}:
        state['exit_reason'] = 'candidate-repeated'
        _ready_final(state)
        return
    state.update(current_description=description, phase='ready_training', status='not run', exit_reason=None)


def _finish_heldout(state, result):
    require_trusted_execution({'mode': state['mode']})
    if state['heldout_evaluated']:
        raise WorkflowError('heldout-already-evaluated')
    best = state['history'][state['best_index']]
    if result['candidate_id'] != best['candidate_id']:
        raise WorkflowError('heldout-candidate-mismatch')
    summary = result['summary']
    best.update(test_results=result['results'], test_passed=summary['passed'] if summary['completed'] == summary['total'] else None, test_total=summary['total'])
    state['heldout_evaluated'] = True
    state.update(phase='complete', status=result['status'] if result['status'] != 'pass' else 'pass' if best['train_passed'] == best['train_total'] else 'fail', exit_reason='final-heldout-complete')


def _finish_active(state):
    batch = state['active']
    require_trusted_execution(batch)
    if not batch['jobs']:
        raise WorkflowError('empty-task-batch-cannot-complete')
    result = batch_result(batch)
    if not result['complete']:
        return
    state['used_task_ids'].extend(record['task_id'] for record in batch['dispatches'].values())
    phase = state['phase']
    state['active'] = None
    state['active_tasks_path'] = None
    if phase == 'awaiting_training':
        _finish_training(state, result)
    elif phase == 'awaiting_description':
        _finish_description(state, result, batch)
    elif phase == 'awaiting_description_review':
        _finish_description_review(state, result, batch)
    elif phase == 'awaiting_heldout':
        _finish_heldout(state, result)
    else:
        raise WorkflowError('unexpected-completion-phase')


def next_tasks(state_path: Path, output_dir: Path):
    with file_lock(state_path):
        state = _load_state(state_path)
        reason = execution_block_reason(state.get('active') or {'mode': state['mode']})
        if reason:
            # An unavailable adapter must not move ready -> awaiting, create an
            # active batch, or turn an empty public task packet into completion.
            if state['phase'] != 'complete' and (state.get('status') != 'blocked' or state.get('exit_reason') != reason):
                state.update(status='blocked', exit_reason=reason)
                write_json(state_path, state)
            return workflow_status(state)
        require_trusted_execution(state.get('active') or {'mode': state['mode']})
        if state['active'] or state['phase'] == 'complete':
            output = workflow_status(state)
            output['reason'] = output['reason'] or ('awaiting-existing-tasks' if state['active'] else 'workflow-complete')
            return output
        phase = state['phase']
        if phase == 'ready_training':
            batch = prepare_eval(state['skill'], state['train'], description=state['current_description'], mode=state['mode'],
                                 runs_per_query=state['runs_per_query'], threshold=state['threshold'], task_ttl=state['task_ttl'])
            state['phase'] = 'awaiting_training'
        elif phase == 'ready_description':
            batch = prepare_improvement(state['skill'], _training_material(state), state['history'], description=state['current_description'], task_ttl=state['task_ttl'])
            state['phase'] = 'awaiting_description'
        elif phase == 'ready_description_review':
            batch = prepare_review(state['pending_candidate']['generation_batch'], task_ttl=state['task_ttl'])
            state['phase'] = 'awaiting_description_review'
        elif phase == 'ready_heldout':
            if state['heldout_evaluated']:
                raise WorkflowError('heldout-already-evaluated')
            best = state['history'][state['best_index']]
            batch = prepare_eval(state['skill'], state['test'], description=best['description'], mode=state['mode'],
                                 runs_per_query=state['runs_per_query'], threshold=state['threshold'], task_ttl=state['task_ttl'])
            state['phase'] = 'awaiting_heldout'
        else:
            raise WorkflowError('invalid-next-phase')
        if not batch['jobs']:
            state.update(phase=phase, status='blocked', exit_reason='empty-task-batch-cannot-dispatch')
            write_json(state_path, state)
            return workflow_status(state)
        packet_data = public_tasks(batch)
        if packet_data.get('status') == 'blocked' or not packet_data.get('tasks'):
            state.update(phase=phase, status='blocked', exit_reason=packet_data.get('reason') or 'empty-task-batch-cannot-dispatch')
            write_json(state_path, state)
            return workflow_status(state)
        require_trusted_execution(batch)
        state.update(active=batch, status='not run', exit_reason=None)
        directory = Path(output_dir).absolute()
        if directory.exists():
            directory = safe_root(directory)
        else:
            directory = safe_mkdir(safe_root(directory.parent), directory.name, exist_ok=False)
        packet = directory / (batch['batch_id'] + '.tasks.json')
        if safe_path(directory, packet.name).exists():
            raise WorkflowError('task-packet-already-exists')
        write_json(packet, packet_data)
        state['active_tasks_path'] = str(packet)
        # The journal is committed before any dispatch instruction is returned.
        write_json(state_path, state)
        output = workflow_status(state)
        output.update(dispatch_required=True, tasks=str(packet))
        return output


def collect_workflow(state_path: Path, dispatches=None, results=None):
    with file_lock(state_path):
        state = _load_state(state_path)
        require_trusted_execution(state.get('active') or {'mode': state['mode']})
        if not state['active']:
            raise WorkflowError('no-active-task-batch')
        state['active'] = merge_records(state['active'], dispatches, results, known_task_ids=state['used_task_ids'])
        _finish_active(state)
        write_json(state_path, state)
        return workflow_status(state)


def status_workflow(state_path: Path, report_path: Path | None = None):
    if report_path is None:
        return workflow_status(_load_state(state_path, allow_legacy=True))
    with file_lock(state_path):
        state = _load_state(state_path, allow_legacy=True)
        output = workflow_status(state)
        path = Path(report_path).absolute()
        protected = [Path(state_path).absolute(), lock_path(state_path)]
        if state.get('active_tasks_path'):
            protected.append(Path(state['active_tasks_path']).absolute())
        if output_conflicts(path, protected):
            raise WorkflowError('report-conflicts-with-workflow-artifact')
        atomic_write(safe_root(path.parent), path.name, generate_html(output, skill_name=output['skill_name']))
        return output


def main() -> int:
    reject_legacy_options()
    parser = SafeParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True, parser_class=SafeParser)
    init = commands.add_parser('init', help='固定训练/留出划分并创建新状态')
    init.add_argument('--eval-set', type=Path, required=True)
    init.add_argument('--skill-path', type=Path, required=True)
    init.add_argument('--state', type=Path, required=True)
    init.add_argument('--description')
    init.add_argument('--mode', choices=['routing_proxy', 'observed_trigger'], default='routing_proxy')
    init.add_argument('--holdout', type=float, default=.4)
    init.add_argument('--max-iterations', type=int, default=5)
    init.add_argument('--runs-per-query', type=int, default=1)
    init.add_argument('--trigger-threshold', type=float, default=.5)
    init.add_argument('--task-ttl', type=float, default=3600)
    next_command = commands.add_parser('next', help='只生成下一批尚未发出的任务；重入不再派发')
    next_command.add_argument('--state', type=Path, required=True)
    next_command.add_argument('--output-dir', type=Path, required=True)
    collect = commands.add_parser('collect', help='登记task_id或收集完成结果，允许部分返回')
    collect.add_argument('--state', type=Path, required=True)
    collect.add_argument('--dispatches', type=Path)
    collect.add_argument('--results', type=Path)
    status = commands.add_parser('status', help='查看可恢复状态与待重连task_id')
    status.add_argument('--state', type=Path, required=True)
    status.add_argument('--report', type=Path)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        if args.command == 'init':
            output = init_workflow(args.state, read_json(args.eval_set), args.skill_path, description=args.description,
                                   mode=args.mode, holdout=args.holdout, max_iterations=args.max_iterations,
                                   runs_per_query=args.runs_per_query, threshold=args.trigger_threshold, task_ttl=args.task_ttl)
        elif args.command == 'next':
            output = next_tasks(args.state, args.output_dir)
        elif args.command == 'collect':
            output = collect_workflow(args.state, read_json(args.dispatches) if args.dispatches else None,
                                      read_json(args.results) if args.results else None)
        else:
            output = status_workflow(args.state, args.report)
        emit(output)
        return 2 if output['status'] in {'blocked', 'timeout', 'fail'} else 0
    except (SafetyError, WorkflowError, ValueError, TypeError, KeyError, OSError, IndexError) as error:
        emit(safe_failure(error))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
