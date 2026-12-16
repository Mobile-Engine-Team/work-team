#!/usr/bin/env python3
"""Install a complete expert/team source package into the resolved My Experts root."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any

import cli_contract
import execution_context
import manager_contract
import personal_expert_install
import safe_input


class ManagerArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise cli_contract.CliArgumentError(message)


def build_parser(policy: dict[str, Any]) -> ManagerArgumentParser:
    parser = ManagerArgumentParser(description=__doc__)
    parser.add_argument("--package-dir", type=Path, required=True)
    parser.add_argument("--mobilework-channel", choices=("dev", "uat", "prod"))
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--expected-revision", help="Required current target SHA-256 for any changed existing package")
    parser.add_argument("--reader-module", type=Path, help="Explicitly trusted product my-experts.mjs outside the package")
    parser.add_argument("--node", type=Path, help="Absolute trusted Node executable; required with --reader-module")
    parser.add_argument("--format", choices=policy["cli"]["formats"], default="json")
    parser.add_argument("--schema-version", type=int, choices=policy["cli"]["supportedSchemaVersions"], default=policy["cli"]["defaultSchemaVersion"])
    return parser


def main(argv: list[str] | None = None) -> int:
    raw = list(sys.argv[1:] if argv is None else argv)
    output_format, schema_version = cli_contract.requested_output(raw)

    def action() -> cli_contract.CliResult:
        try:
            policy = manager_contract.load_policy()
            cli_contract.CliPolicy.from_policy(policy)
        except (manager_contract.ManagerContractError, cli_contract.CliFailure) as error:
            raise cli_contract.CliInternalError(str(error), code="MANAGER_POLICY_INVALID", phase="manager-contract") from error
        parser = build_parser(policy)
        if any(token in {"-h", "--help"} for token in raw):
            return cli_contract.help_result(personal_expert_install.OPERATION, parser.format_help())
        args = parser.parse_args(raw)
        try:
            return personal_expert_install.install_personal_package(
                args.package_dir, mobilework_channel=args.mobilework_channel,
                force=args.force, expected_revision=args.expected_revision,
                reader_module=args.reader_module, node=args.node,
            )
        except execution_context.ExecutionContextError as error:
            raise cli_contract.CliArgumentError(str(error), code=error.code, phase="execution-context") from error
        except safe_input.InputInspectionError as error:
            raise cli_contract.CliContractError(str(error), code=error.code, phase="input-preflight") from error

    return cli_contract.run_cli(personal_expert_install.OPERATION, action, output_format=output_format, schema_version=schema_version)


if __name__ == "__main__":
    raise SystemExit(main())
