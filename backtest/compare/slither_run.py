"""Runs every Slither detector on sources that were already compiled with their exact compiler.

python -I slither_run.py <folder made by tools.mts> <answer.json>
"""

import json
import os
import sys

from crytic_compile import CryticCompile
from crytic_compile.compilation_unit import CompilationUnit
from crytic_compile.compiler.compiler import CompilerVersion
from crytic_compile.platform.solc_standard_json import SolcStandardJson, parse_standard_json_output
from slither import Slither
from slither.__main__ import get_detectors_and_printers

folder, answer = sys.argv[1], os.path.abspath(sys.argv[2])
os.chdir(folder)
sys.setrecursionlimit(10000)
with open("solc-input.json", encoding="utf8") as f:
    version = json.load(f)["version"]
with open("solc-output.json", encoding="utf8") as f:
    output = json.load(f)
# crytic-compile expects bytecode. The detectors work on the syntax tree and do not need it.
empty = {"object": "", "sourceMap": ""}
for contracts in output.get("contracts", {}).values():
    for contract in contracts.values():
        contract["evm"] = {"bytecode": empty, "deployedBytecode": empty}


class Compiled(SolcStandardJson):
    def compile(self, crytic_compile, **_):
        unit = CompilationUnit(crytic_compile, "standard_json")
        unit.compiler_version = CompilerVersion(compiler="solc", version=version, optimized=False)
        parse_standard_json_output(output, unit)


slither = Slither(CryticCompile(Compiled({"language": "Solidity", "sources": {}, "settings": {}})))
detectors, _ = get_detectors_and_printers()
for detector in detectors:
    slither.register_detector(detector)
found = []
for result in [r for results in slither.run_detectors() for r in results or []]:
    found.append(
        {
            "check": result["check"],
            "impact": result["impact"],
            "confidence": result["confidence"],
            "description": result["description"],
            "elements": [
                {"file": e["source_mapping"]["filename_relative"], "line": (e["source_mapping"]["lines"] or [0])[0]} for e in result["elements"]
            ],
        }
    )
with open(answer, "w", encoding="utf8") as f:
    json.dump(found, f)
