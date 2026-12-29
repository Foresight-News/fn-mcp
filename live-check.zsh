#!/bin/zsh
set -eu
cd "${0:A:h}"
export FN_API_BASE_URL=https://api.foresightnews.com/
unset FN_API_ACCESS_TOKEN FN_API_REFRESH_TOKEN
node -e "require('@modelcontextprotocol/sdk/client/index.js'); require('zod')" || {
  echo 'Install dependencies first with npm install.' >&2
  exit 1
}
read -r 'FN_API_EMAIL?Foresight News API email: '
read -rs 'FN_API_PASSWORD?Password: '
echo
export FN_API_EMAIL FN_API_PASSWORD
exec node smoke.js
