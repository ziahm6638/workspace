# Stalwart's first-run setup, shared by ./setup.sh and dev/stack.sh. Not run on its own.
#
# The script that reads this file must provide:
#   compose               a function that runs docker compose for the stack
#   MAIL_ADMIN_PASSWORD   the recovery admin's password, as given to the mail container
#   MAIL_HOST             Stalwart's public hostname
#   MAIL_URL              Stalwart's public address, which the app's tokens are made out to
#   MAIL_DOMAIN           the domain of the mailboxes
#   MAIL_PORT             the port Stalwart is published on (8080 unless changed)
#   APP_URL               the app's public address

# Stalwart's management API, called from inside its container, where port 8080
# always answers. The recovery admin signs in with a password.
stalwart() {
  compose exec -T mail curl -fsS -u "admin:$MAIL_ADMIN_PASSWORD" http://localhost:8080/jmap \
    -H 'content-type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":[$1]}"
}
mail_alive() { compose exec -T mail curl -fsS -o /dev/null http://localhost:8080/healthz/live 2>/dev/null; }
restart_mail() {
  compose restart mail
  until mail_alive; do sleep 1; done
}
# What Stalwart answers to a made-up token: 401 when it can check tokens, 500 when it cannot.
mail_token_status() {
  compose exec -T mail curl -s -o /dev/null -w '%{http_code}' -H 'authorization: Bearer x.y.z' http://localhost:8080/jmap/session
}

# Finishes Stalwart's first-run setup and points it at the app for sign-in. The app
# must be answering at APP_URL. Does nothing the second time.
setup_mail() {
  until mail_alive; do sleep 1; done
  # A new Stalwart refuses everything except its setup call.
  if stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; then
    echo "Setting up Stalwart"
    stalwart '["x:Bootstrap/set",{"update":{"singleton":{
      "defaultHostname":"'"$MAIL_HOST"'","defaultDomain":"'"$MAIL_DOMAIN"'",
      "requestTlsCertificate":false,"generateDkimKeys":false,
      "dataStore":{"@type":"RocksDb","path":"/var/lib/stalwart/data"},
      "tracer":{"@type":"Stdout","enable":true,"level":"info","ansi":false,"multiline":false}}}},"c1"]' > /dev/null
    restart_mail
    until ! stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; do sleep 1; done
  fi
  changed=0
  # Stalwart listens on 8080. Published on another port, it must answer on that
  # one inside its container too, because the other containers reach it there.
  if [ "$MAIL_PORT" != 8080 ]; then
    listener=$(stalwart '["x:NetworkListener/get",{"properties":["name","bind"]},"c1"]' |
      jq -r --arg bind "[::]:$MAIL_PORT" '.methodResponses[0][1].list[] | select(.name == "http" and (.bind[$bind] | not)) | .id')
    if [ -n "$listener" ]; then
      stalwart '["x:NetworkListener/set",{"update":{"'"$listener"'":{"bind":{"[::]:8080":true,"[::]:'"$MAIL_PORT"'":true}}}},"c1"]' > /dev/null
      changed=1
    fi
  fi
  # Accounts come from the app: Stalwart checks the app's tokens and creates the mailbox on first use.
  if ! stalwart '["x:Directory/query",{},"c1"]' | grep -q '"ids":\["'; then
    echo "Pointing Stalwart at the app for sign-in"
    stalwart '["x:Directory/set",{"create":{"app":{"@type":"Oidc","description":"Workspace app",
      "issuerUrl":"'"$APP_URL"'/api/auth","claimUsername":"preferred_username",
      "usernameDomain":"'"$MAIL_DOMAIN"'","claimName":"name",
      "acceptedAudiences":{"'"$MAIL_URL"'":true}}}},"c1"],
      ["x:Authentication/set",{"update":{"singleton":{"directoryId":"#app"}}},"c2"]' > /dev/null
    changed=1
  fi
  # Sharing a calendar looks the other person up by address. Stalwart refuses that lookup until this is on.
  if stalwart '["x:Sharing/get",{"ids":["singleton"]},"c1"]' | grep -q '"allowDirectoryQueries":false'; then
    echo "Letting accounts look each other up, for calendar sharing"
    stalwart '["x:Sharing/set",{"update":{"singleton":{"allowDirectoryQueries":true}}},"c1"]' > /dev/null
    changed=1
  fi
  [ "$changed" = 0 ] || restart_mail
  # Stalwart reads the app's sign-in details once, when it starts. If the app was
  # not answering then, it refuses every token with a 500 until it is restarted.
  if [ "$(mail_token_status)" != 401 ]; then
    restart_mail
    [ "$(mail_token_status)" = 401 ] || { echo "Stalwart cannot read the app's sign-in details at $APP_URL/api/auth" >&2; exit 1; }
  fi
}
