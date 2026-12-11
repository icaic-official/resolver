#!/usr/bin/env bash
# Runs scripts/record-video.js in Docker (see the Dockerfile), with the same arguments: the files
# given to --submissions, --reference and --out are mounted into the container.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE=icaic-resolver-video
docker build -q -t "$IMAGE" . >/dev/null

mounts=() args=() out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --submissions|--reference)
      f="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      [[ -f "$f" ]] || { echo "record-video: no file $2" >&2; exit 1; }
      inside="/in/${1#--}-$(basename "$f")"
      mounts+=(-v "$f:$inside:ro"); args+=("$1" "$inside"); shift 2 ;;
    --out)
      out="$2"; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
[[ -n "$out" ]] || { echo "record-video: --out is required" >&2; exit 1; }
mkdir -p "$(dirname "$out")"
outdir="$(cd "$(dirname "$out")" && pwd)"
exec docker run --rm --init -t "${mounts[@]}" -v "$outdir:/out" "$IMAGE" "${args[@]}" --out "/out/$(basename "$out")"
