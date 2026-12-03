#!/usr/bin/env bash
set -euo pipefail

# Remove @RequireAppAttest decorators from all controller routes.
# This script only removes the decorator lines from .controller.ts files
# in server/src/modules/. It does NOT touch imports, the module, the guard,
# or any other app-attest code.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$SCRIPT_DIR/server/src/modules"

# Find all controller files (exclude test files) that contain the decorator
find "$SERVER_DIR" -name '*.controller.ts' -not -name '*.test.ts' | while read -r file; do
  if grep -q '@RequireAppAttest' "$file"; then
    # Remove lines containing @RequireAppAttest decorators.
    # Handles both:
    #   @RequireAppAttest()
    #   @RequireAppAttest({ unsignedOutsideProduction: true })
    sed -i '/[[:space:]]*@RequireAppAttest/d' "$file"
    echo "Removed @RequireAppAttest from $file"
  fi
done

echo "Done."
