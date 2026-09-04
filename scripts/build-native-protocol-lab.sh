#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd "${script_dir}/.." && pwd)"
gateway_source="${AIR_EDGE_GATEWAY_SOURCE:-${project_root}/../air-compressor-control-system/edge-gateway/source}"
output_dir="${project_root}/build/native-protocol-lab"

if [[ ! -d "${gateway_source}/thirdparty/s7" ]]; then
  echo "AIR_EDGE_GATEWAY_SOURCE does not contain the bundled protocol SDKs: ${gateway_source}" >&2
  exit 1
fi

mkdir -p "${output_dir}"
cp "${gateway_source}/thirdparty/linux/opc/lib/libopen62541.so" "${output_dir}/libopen62541.so.1"

g++ -std=c++11 -O2 \
  -I"${gateway_source}/thirdparty/s7" \
  -I"${gateway_source}/thirdparty/s7/sys" \
  "${project_root}/native-protocol-lab/s7-server.cpp" \
  "${gateway_source}/thirdparty/linux/s7/lib/libsnap7.a" \
  -pthread -lrt \
  -o "${output_dir}/vplc-s7-server"

g++ -std=c++11 -O2 \
  -I"${gateway_source}/thirdparty/s7" \
  -I"${gateway_source}/thirdparty/s7/sys" \
  "${project_root}/native-protocol-lab/s7-smoke.cpp" \
  "${gateway_source}/thirdparty/linux/s7/lib/libsnap7.a" \
  -pthread -lrt \
  -o "${output_dir}/vplc-s7-smoke"

gcc -std=c11 -O2 \
  -I"${gateway_source}/thirdparty/linux/opc/include" \
  "${project_root}/native-protocol-lab/opcua-server.c" \
  -L"${gateway_source}/thirdparty/linux/opc/lib" \
  -Wl,-rpath,'$ORIGIN' \
  -lopen62541 -pthread \
  -o "${output_dir}/vplc-opcua-server"

gcc -std=c11 -O2 \
  -I"${gateway_source}/thirdparty/linux/opc/include" \
  "${project_root}/native-protocol-lab/opcua-smoke.c" \
  -L"${gateway_source}/thirdparty/linux/opc/lib" \
  -Wl,-rpath,'$ORIGIN' \
  -lopen62541 -pthread -lm \
  -o "${output_dir}/vplc-opcua-smoke"

echo "Built ${output_dir}/vplc-s7-server"
echo "Built ${output_dir}/vplc-opcua-server"
