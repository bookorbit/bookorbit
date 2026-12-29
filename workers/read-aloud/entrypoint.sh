#!/bin/sh
set -e

. /app/file-env.sh
load_file_env
file_env READ_ALOUD_CTC_SERVER_API_KEY

exec node dist/main.js
