#!/usr/bin/env bash
# formal/verify.sh -- run every SMT-LIB2 proof in formal/ through z3 and fail
# unless every obligation is proven.
#
# Each .smt2 file contains only `check-sat` queries on the NEGATION of a
# safety obligation (see the comments in the files). A proof therefore holds
# iff z3 answers `unsat` for every query:
#   * any `sat`      -> a counterexample exists          -> FAIL
#   * any `unknown`  -> z3 could not decide it           -> FAIL
#   * a z3 error or a missing answer -> FAIL
# The script prints one PASS line per proof file and a final PASS summary,
# and exits 0 only when all obligations are unsat.
#
# Usage:
#   bash formal/verify.sh              # uses `z3` from PATH (or /usr/bin/z3)
#   Z3_BIN=/path/to/z3 bash formal/verify.sh
#
# No network access is needed; only z3 is required.

set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

z3_bin="${Z3_BIN:-}"
if [[ -z "$z3_bin" ]]; then
	if command -v z3 >/dev/null 2>&1; then
		z3_bin="$(command -v z3)"
	elif [[ -x /usr/bin/z3 ]]; then
		z3_bin=/usr/bin/z3
	else
		echo "FAIL: z3 not found (install z3 or set Z3_BIN)" >&2
		exit 1
	fi
fi

if [[ ! -x "$z3_bin" ]]; then
	echo "FAIL: z3 binary is not executable: $z3_bin" >&2
	exit 1
fi

shopt -s nullglob
proofs=("$here"/*.smt2)
shopt -u nullglob

if (( ${#proofs[@]} == 0 )); then
	echo "FAIL: no .smt2 proof files found in $here" >&2
	exit 1
fi

version="$("$z3_bin" --version 2>/dev/null | head -n 1)"
echo "verify: z3 = ${version:-unknown ($z3_bin)}"
echo "verify: ${#proofs[@]} proof file(s) in $here"

fail=0
passed=0
obligations=0

for proof in "${proofs[@]}"; do
	rel="${proof#"$here"/}"

	# Number of check-sat queries = number of obligations to discharge.
	# Count the command token, not prose in the explanatory comments.
	expected="$(grep -o '(check-sat)' "$proof" | wc -l | tr -d '[:space:]')"
	if (( expected == 0 )); then
		echo "FAIL $rel: no check-sat obligations" >&2
		fail=1
		continue
	fi

	# -T:30 bounds each solver query to 30s; a timeout answers `unknown`,
	# which fails below (a proof must never depend on unbounded solver runs).
	output="$("$z3_bin" -T:30 -smt2 "$proof" 2>&1)"
	status=$?
	if (( status != 0 )); then
		echo "FAIL $rel: z3 exited $status" >&2
		printf '%s\n' "$output" >&2
		fail=1
		continue
	fi

	unsat_count="$(grep -cx 'unsat' <<<"$output")"
	sat_count="$(grep -cx 'sat' <<<"$output")"
	unknown_count="$(grep -cx 'unknown' <<<"$output")"
	error_count="$(grep -c '(error' <<<"$output")"

	if (( sat_count > 0 || unknown_count > 0 || error_count > 0 || unsat_count != expected )); then
		echo "FAIL $rel: expected $expected unsat, got $unsat_count unsat, $sat_count sat, $unknown_count unknown, $error_count error(s)" >&2
		printf '%s\n' "$output" >&2
		fail=1
		continue
	fi

	echo "PASS $rel: $expected/$expected obligations unsat"
	passed=$((passed + 1))
	obligations=$((obligations + unsat_count))
done

if (( fail != 0 )); then
	echo "FAIL: formal verification failed ($passed/${#proofs[@]} proof files passed)" >&2
	exit 1
fi

echo "PASS: all $obligations obligations unsat across $passed proof file(s)"
exit 0
