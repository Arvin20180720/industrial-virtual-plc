#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd "${script_dir}/.." && pwd)"
build_dir="${project_root}/build/native-protocol-lab"
s7_pid=""
opc_pid=""

cleanup() {
  if [[ -n "${s7_pid}" ]]; then kill "${s7_pid}" 2>/dev/null || true; fi
  if [[ -n "${opc_pid}" ]]; then kill "${opc_pid}" 2>/dev/null || true; fi
}
trap cleanup EXIT

"${build_dir}/vplc-s7-server" 127.0.0.1 &
s7_pid="$!"
"${build_dir}/vplc-opcua-server" 4840 &
opc_pid="$!"

wait_for_port() {
  local host="$1"
  local port="$2"
  for _ in $(seq 1 30); do
    if timeout 1 bash -lc "</dev/tcp/${host}/${port}" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  echo "Timed out waiting for ${host}:${port}" >&2
  return 1
}

wait_for_port 127.0.0.1 102
wait_for_port 127.0.0.1 4840
"${build_dir}/vplc-s7-smoke"
"${build_dir}/vplc-opcua-smoke"
