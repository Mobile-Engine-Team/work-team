"""离线准备路由评测 task，或收集主智能体记录的任务结果。"""
from __future__ import annotations


import sys as _cli_sys
from pathlib import Path as _CliPath
if __package__ in {None, ""}:
    _cli_sys.path.insert(0, str(_CliPath(__file__).absolute().parents[1]))
    __package__ = "scripts"
from scripts.cli_support import SafeParser, reject_legacy_options, guard_bootstrap


def _load_runtime():
    global SafeParser, SafetyError, WorkflowError, collect_file, emit, prepare_eval, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
    try:
        from .host_tasks import SafeParser, WorkflowError, collect_file, emit, prepare_eval, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
        from .safety import SafetyError
    except ImportError:
        from host_tasks import SafeParser, WorkflowError, collect_file, emit, prepare_eval, read_json, reject_legacy_options, safe_failure, save_prepared_batch, skill_snapshot
        from safety import SafetyError


if __name__ != "__main__":
    _load_runtime()

from pathlib import Path


def main() -> int:
    reject_legacy_options()
    parser = SafeParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True, parser_class=SafeParser)
    prepare = commands.add_parser('prepare', help='生成私有 batch.json 和不含预期标签的 tasks.json')
    prepare.add_argument('--eval-set', type=Path, required=True)
    prepare.add_argument('--skill-path', type=Path, required=True)
    prepare.add_argument('--description')
    prepare.add_argument('--output-dir', type=Path, required=True)
    prepare.add_argument('--mode', choices=['routing_proxy', 'observed_trigger'], default='routing_proxy')
    prepare.add_argument('--runs-per-query', type=int, default=1)
    prepare.add_argument('--trigger-threshold', type=float, default=.5)
    prepare.add_argument('--task-ttl', type=float, default=3600)
    collect = commands.add_parser('collect', help='绑定回执、去重并汇总；不会调用宿主 task')
    collect.add_argument('--batch', type=Path, required=True)
    collect.add_argument('--dispatches', type=Path)
    collect.add_argument('--results', type=Path)
    collect.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    guard_bootstrap()
    _load_runtime()
    try:
        if args.command == 'prepare':
            batch = prepare_eval(skill_snapshot(args.skill_path, args.description), read_json(args.eval_set), mode=args.mode,
                                 runs_per_query=args.runs_per_query, threshold=args.trigger_threshold, task_ttl=args.task_ttl)
            output = save_prepared_batch(batch, args.output_dir)
        else:
            output = collect_file(args.batch, args.dispatches, args.results, args.output, expected_kind='evaluation')
        emit(output)
        return 2 if output['status'] in {'blocked', 'timeout', 'fail'} else 0
    except (SafetyError, WorkflowError, ValueError, TypeError, KeyError, OSError) as error:
        emit(safe_failure(error))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
