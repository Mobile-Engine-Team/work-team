"""离线准备描述优化 task，并校验宿主返回的候选描述。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafeParser, SafetyError, WorkflowError, batch_structure, collect_file, emit, prepare_improvement, prepare_review, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
    try:
        from .host_tasks import SafeParser, WorkflowError, batch_structure, collect_file, emit, prepare_improvement, prepare_review, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
        from .safety import SafetyError
    except ImportError:
        from host_tasks import SafeParser, WorkflowError, batch_structure, collect_file, emit, prepare_improvement, prepare_review, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
        from safety import SafetyError


if __name__ != "__main__":
    _load_runtime()

from pathlib import Path


def main() -> int:
    reject_legacy_options()
    parser = SafeParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True, parser_class=SafeParser)
    prepare = commands.add_parser('prepare', help='生成仅含训练材料的描述优化任务')
    prepare.add_argument('--skill-path', type=Path, required=True)
    prepare.add_argument('--description')
    prepare.add_argument('--eval-results', type=Path, required=True)
    prepare.add_argument('--history', type=Path)
    prepare.add_argument('--output-dir', type=Path, required=True)
    prepare.add_argument('--task-ttl', type=float, default=3600)
    review = commands.add_parser('review-prepare', help='为已完成的描述候选准备独立审核；需要可信隔离适配器')
    review.add_argument('--batch', type=Path, required=True)
    review.add_argument('--output-dir', type=Path, required=True)
    review.add_argument('--task-ttl', type=float, default=3600)
    for command in ('validate', 'review-validate'):
        validate = commands.add_parser(command, help='绑定并校验结果；需要可信隔离适配器，不调用模型')
        validate.add_argument('--batch', type=Path, required=True)
        validate.add_argument('--dispatches', type=Path)
        validate.add_argument('--results', type=Path)
        validate.add_argument('--output', type=Path, required=True)
    structure = commands.add_parser('validate-structure', help='只读检查材料与结构；不接受执行或审核结果')
    structure.add_argument('--batch', type=Path, required=True)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        if args.command == 'prepare':
            batch = prepare_improvement(skill_snapshot(args.skill_path, args.description), read_json(args.eval_results),
                                        read_json(args.history) if args.history else [], task_ttl=args.task_ttl)
            output = save_prepared_batch(batch, args.output_dir)
        elif args.command == 'review-prepare':
            output = save_prepared_batch(prepare_review(read_json(args.batch), task_ttl=args.task_ttl), args.output_dir)
        elif args.command == 'validate-structure':
            output = batch_structure(read_json(args.batch))
        else:
            kind = 'description_review' if args.command == 'review-validate' else 'description'
            output = collect_file(args.batch, args.dispatches, args.results, args.output, expected_kind=kind)
        emit(output)
        return 2 if output['status'] in {'blocked', 'timeout', 'fail'} else 0
    except (SafetyError, WorkflowError, ValueError, TypeError, KeyError, OSError) as error:
        emit(safe_failure(error))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
