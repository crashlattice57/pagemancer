#!/bin/sh
cd "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
if ! command -v node >/dev/null 2>&1; then
  echo "Open Edit offline.html to work without installing anything. For Git history, install Node.js 20 or newer and Git."
elif node ./open.mjs; then
  exit 0
fi
printf "Press Return to close. "
read -r answer
