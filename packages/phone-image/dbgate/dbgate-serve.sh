#!/bin/sh
# No analytics, and no DbGate cloud pages: the phone's databases are all on this phone.
export USAGE_ANALYTICS=false
export PERMISSIONS="${PERMISSIONS:-*,~widgets/cloud-public,~widgets/cloud-private}"
exec node /opt/dbgate/node_modules/dbgate-serve/bin/dbgate-serve.js "$@"
