#!/bin/sh
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$DIR/flash.py" "$@"
