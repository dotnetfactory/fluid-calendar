#!/bin/sh
# Run against a built image: sh tests/container-startup.sh <image>
set -eu

image=${1:?Pass the built FluidCalendar image tag}
test_name="fluid-startup-$$"
scratch=$(mktemp -d)
cleanup() {
  docker rm -fv "$test_name-app" "$test_name-db" >/dev/null 2>&1 || true
  docker network rm "$test_name" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# Made in plain assignments, so set -e stops the script if openssl fails; checked so a key is never empty.
own_key=$(openssl rand -base64 32)
other_key=$(openssl rand -base64 32)
[ -n "$own_key" ] && [ -n "$other_key" ] || { echo 'openssl made an empty key'; exit 1; }

# Both the CLI and engines must be available without npm or CDN access.
docker run --rm --network none --entrypoint node "$image" -e '
  require("node:assert/strict").equal(
    require("prisma/package.json").version,
    require("@prisma/client/package.json").version
  );'
docker run --rm --network none --entrypoint node "$image" \
  ./node_modules/prisma/build/index.js --version

docker network create --internal "$test_name" >/dev/null
docker run -d --name "$test_name-db" --network "$test_name" \
  --network-alias db --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=test -e POSTGRES_DB=fluid \
  postgres:16-alpine >/dev/null
attempt=0
# over TCP: the image's temporary setup server listens only on its socket
until docker exec "$test_name-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 90 ] || { echo 'Postgres did not become ready'; docker logs "$test_name-db"; exit 1; }
  sleep 1
done

run_app() {
  docker run --rm --name "$test_name-app" --network "$test_name" \
    -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid "$@" "$image" \
    node -e 'console.log("APP_STARTED")'
}

# A key from an example, or one of only quotes, stops the entrypoint before it touches the database.
refused() { # refused <what> <docker run options>
  what=$1; shift
  if run_app "$@" >"$scratch/refused.log" 2>&1; then echo "$what incorrectly started the app"; exit 1; fi
  grep -q 'NEXTAUTH_SECRET is a key from an example' "$scratch/refused.log" || { cat "$scratch/refused.log"; exit 1; }
}
# docker run --env-file keeps the quotes of a line (.env.example quoted its key), and a file can end a value with a newline
printf '%s\n' 'NEXTAUTH_SECRET="your-secret-key-min-32-chars"' >"$scratch/quoted.env"
printf '%s\n' 'NEXTAUTH_SECRET=""' >"$scratch/empty-quotes.env"
printf 'NEXTAUTH_SECRET="\357\273\277%s"\n' your-secret-key-min-32-chars >"$scratch/bom-in-quotes.env"
refused 'A key from an example' -e NEXTAUTH_SECRET=your-secret-key-min-32-chars
refused 'A quoted key from an example' --env-file "$scratch/quoted.env"
refused 'A key of only quotes' --env-file "$scratch/empty-quotes.env"
refused 'A key from an example with a line ending' -e "AUTH_SECRET=your-secret-key-min-32-chars
"
refused 'A key from an example after a byte-order mark' -e "NEXTAUTH_SECRET=$(printf '\357\273\277')your-secret-key-min-32-chars"
refused 'A key from an example after a byte-order mark inside quotes' --env-file "$scratch/bom-in-quotes.env"
# set -e stops the script when the query itself fails
migrated=$(docker exec "$test_name-db" psql -U postgres -d fluid -tAc "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")
[ "$migrated" = f ] || { echo "A refused key still ran migrations ($migrated)"; exit 1; }
echo "PASS: $image refuses a key from an example in any form, or of only quotes, before migrating"

# Run the image's real entrypoint, schema, and migrations with no internet route.
run_app >"$scratch/first.log" 2>&1 || { cat "$scratch/first.log"; exit 1; }
grep -q '^APP_STARTED$' "$scratch/first.log"
echo "PASS: $image fresh migrations offline"
run_app >"$scratch/restart.log" 2>&1 || { cat "$scratch/restart.log"; exit 1; }
grep -q '^APP_STARTED$' "$scratch/restart.log"
echo "PASS: $image healthy restart offline"

# Exercise the default application command too, using disposable local settings.
docker run -d --name "$test_name-app" --network "$test_name" \
  -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid \
  -e HOSTNAME=0.0.0.0 -e PORT=3000 -e NEXTAUTH_URL=http://localhost:3000 \
  -e NEXTAUTH_SECRET="$own_key" \
  -e NEXT_PUBLIC_ENABLE_SAAS_FEATURES=false \
  -e STRIPE_SECRET_KEY=sk_test_build_placeholder \
  -e STRIPE_WEBHOOK_SECRET=whsec_build_placeholder \
  -e RESEND_API_KEY=re_build_placeholder "$image" >/dev/null
attempt=0
until docker exec "$test_name-app" node -e '
  fetch("http://127.0.0.1:3000/setup").then(async response => {
    require("node:assert/strict").equal(response.status, 200);
    require("node:assert/strict").match(await response.text(), /FluidCalendar Setup/);
  }).catch(() => process.exit(1));' >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 90 ] || { docker logs "$test_name-app"; exit 1; }
  sleep 1
done
docker exec "$test_name-app" node -e '
  const assert = require("node:assert/strict");
  const client = new (require("@prisma/client").PrismaClient)();
  (async () => {
    assert.equal(await client.user.count(), 0);
    const response = await fetch("http://127.0.0.1:3000/api/setup/check");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).needsSetup, true);
    // with its key, NextAuth works: it answers with a CSRF token and sets its cookie
    const csrf = await fetch("http://127.0.0.1:3000/api/auth/csrf");
    assert.equal(csrf.status, 200);
    assert.match((await csrf.json()).csrfToken, /^[0-9a-f]{64}$/);
    assert.match(csrf.headers.get("set-cookie") ?? "", /next-auth\.csrf-token=/);
  })().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => client.$disconnect());'
docker rm -f "$test_name-app" >/dev/null
echo "PASS: $image default server serves setup, queries its database and issues sign-in cookies offline"

# Without a key, or with an empty NEXTAUTH_SECRET (NextAuth then ignores AUTH_SECRET), the server still serves its
# public pages, and NextAuth refuses sessions without setting a cookie.
for keys in "" "-e NEXTAUTH_SECRET= -e AUTH_SECRET=$other_key"; do
  # $keys holds whole docker run options (a base64 key has no spaces)
  docker run -d --name "$test_name-app" --network "$test_name" \
    -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid \
    -e HOSTNAME=0.0.0.0 -e PORT=3000 -e NEXTAUTH_URL=http://localhost:3000 $keys \
    -e NEXT_PUBLIC_ENABLE_SAAS_FEATURES=false \
    -e STRIPE_SECRET_KEY=sk_test_build_placeholder \
    -e STRIPE_WEBHOOK_SECRET=whsec_build_placeholder \
    -e RESEND_API_KEY=re_build_placeholder "$image" >/dev/null
  attempt=0
  until docker exec "$test_name-app" node -e '
    fetch("http://127.0.0.1:3000/setup").then(response => {
      if (response.status !== 200) process.exit(1);
    }).catch(() => process.exit(1));' >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 90 ] || { docker logs "$test_name-app"; exit 1; }
    sleep 1
  done
  docker exec "$test_name-app" node -e '
    const assert = require("node:assert/strict");
    fetch("http://127.0.0.1:3000/api/auth/csrf").then(response => {
      assert.equal(response.status, 500);
      assert.equal(response.headers.get("set-cookie"), null);
    }).catch(error => { console.error(error); process.exit(1); });' || { docker logs "$test_name-app"; exit 1; }
  docker rm -f "$test_name-app" >/dev/null
done
echo "PASS: $image without a key serves setup, and NextAuth refuses sessions without a cookie"

# With a key of its own, under either name, the server signs the first user in and the app's own token check accepts
# the session; a session signed with the other key is refused.
password=$(openssl rand -hex 16)
[ -n "$password" ] || { echo 'openssl made an empty password'; exit 1; }
session=
for named_key in "NEXTAUTH_SECRET=$own_key" "AUTH_SECRET=$other_key"; do
  docker run -d --name "$test_name-app" --network "$test_name" \
    -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid \
    -e HOSTNAME=0.0.0.0 -e PORT=3000 -e NEXTAUTH_URL=http://localhost:3000 -e "$named_key" \
    -e NEXT_PUBLIC_ENABLE_SAAS_FEATURES=false \
    -e STRIPE_SECRET_KEY=sk_test_build_placeholder \
    -e STRIPE_WEBHOOK_SECRET=whsec_build_placeholder \
    -e RESEND_API_KEY=re_build_placeholder "$image" >/dev/null
  attempt=0
  until docker exec "$test_name-app" node -e '
    fetch("http://127.0.0.1:3000/api/setup/check").then(response => {
      if (response.status !== 200) process.exit(1);
    }).catch(() => process.exit(1));' >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 90 ] || { docker logs "$test_name-app"; exit 1; }
    sleep 1
  done
  session=$(docker exec -e PASSWORD="$password" -e OTHER_KEY_SESSION="$session" "$test_name-app" node -e '
    const assert = require("node:assert/strict");
    const base = "http://127.0.0.1:3000";
    const email = "first-user@example.com";
    const cookie = (response, name) => response.headers.getSetCookie()
      .map(line => line.split(";")[0]).find(pair => pair.startsWith(`${name}=`));
    (async () => {
      // the first start makes the user through the setup an empty database offers
      if ((await (await fetch(`${base}/api/setup/check`)).json()).needsSetup) {
        const made = await fetch(`${base}/api/setup`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "First User", email, password: process.env.PASSWORD }),
        });
        assert.equal(made.status, 200);
      }
      const csrf = await fetch(`${base}/api/auth/csrf`);
      const signIn = await fetch(`${base}/api/auth/callback/credentials`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: cookie(csrf, "next-auth.csrf-token"),
        },
        body: new URLSearchParams({
          csrfToken: (await csrf.json()).csrfToken, email, password: process.env.PASSWORD, json: "true",
        }),
      });
      const session = cookie(signIn, "next-auth.session-token");
      assert.ok(session, `sign-in set no session cookie (${signIn.status})`);
      // NextAuth reads the session back, and a route behind the app getToken check accepts it
      const signedIn = { headers: { cookie: session } };
      assert.equal((await (await fetch(`${base}/api/auth/session`, signedIn)).json()).user?.email, email);
      assert.equal((await fetch(`${base}/api/tasks`, signedIn)).status, 200);
      assert.equal((await fetch(`${base}/api/tasks`)).status, 401);
      if (process.env.OTHER_KEY_SESSION) {
        const otherKey = { headers: { cookie: process.env.OTHER_KEY_SESSION } };
        assert.deepEqual(await (await fetch(`${base}/api/auth/session`, otherKey)).json(), {});
        assert.equal((await fetch(`${base}/api/tasks`, otherKey)).status, 401);
      }
      console.log(session);
    })().catch(error => { console.error(error); process.exit(1); });') || { docker logs "$test_name-app"; exit 1; }
  docker rm -f "$test_name-app" >/dev/null
done
echo "PASS: $image signs the first user in with a key of its own under either name, and refuses a session signed with another key"

# Without a key again, the app's own token check refuses the session it accepted with one.
docker run -d --name "$test_name-app" --network "$test_name" \
  -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid \
  -e HOSTNAME=0.0.0.0 -e PORT=3000 -e NEXTAUTH_URL=http://localhost:3000 \
  -e NEXT_PUBLIC_ENABLE_SAAS_FEATURES=false \
  -e STRIPE_SECRET_KEY=sk_test_build_placeholder \
  -e STRIPE_WEBHOOK_SECRET=whsec_build_placeholder \
  -e RESEND_API_KEY=re_build_placeholder "$image" >/dev/null
attempt=0
until docker exec "$test_name-app" node -e '
  fetch("http://127.0.0.1:3000/api/setup/check").then(response => {
    if (response.status !== 200) process.exit(1);
  }).catch(() => process.exit(1));' >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 90 ] || { docker logs "$test_name-app"; exit 1; }
  sleep 1
done
docker exec -e SESSION="$session" "$test_name-app" node -e '
  const assert = require("node:assert/strict");
  fetch("http://127.0.0.1:3000/api/tasks", { headers: { cookie: process.env.SESSION } }).then(response => {
    assert.equal(response.status, 401);
  }).catch(error => { console.error(error); process.exit(1); });' || { docker logs "$test_name-app"; exit 1; }
docker rm -f "$test_name-app" >/dev/null
echo "PASS: $image without a key refuses a session it accepted with one"

# The server refuses one too, for starts that skip the entrypoint.
docker run -d --name "$test_name-app" --network "$test_name" --entrypoint node \
  -e DATABASE_URL=postgresql://postgres:test@db:5432/fluid \
  -e HOSTNAME=0.0.0.0 -e PORT=3000 -e NEXTAUTH_URL=http://localhost:3000 \
  --env-file "$scratch/quoted.env" \
  -e NEXT_PUBLIC_ENABLE_SAAS_FEATURES=false \
  -e STRIPE_SECRET_KEY=sk_test_build_placeholder \
  -e STRIPE_WEBHOOK_SECRET=whsec_build_placeholder \
  -e RESEND_API_KEY=re_build_placeholder "$image" server.js >/dev/null
attempt=0
while [ "$(docker inspect -f '{{.State.Running}}' "$test_name-app")" = true ]; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 90 ] || { echo 'A key from an example did not stop the app'; docker logs "$test_name-app"; exit 1; }
  sleep 1
done
[ "$(docker inspect -f '{{.State.ExitCode}}' "$test_name-app")" != 0 ] || { echo 'A key from an example exited 0'; exit 1; }
docker logs "$test_name-app" 2>&1 | grep -q 'NEXTAUTH_SECRET is a key from an example' || {
  echo 'A key from an example stopped the app without saying why'; docker logs "$test_name-app"; exit 1; }
docker rm -f "$test_name-app" >/dev/null
echo "PASS: $image server refuses a key from an example in quotes"

printf 'invalid schema\n' >"$scratch/schema.prisma"
chmod 644 "$scratch/schema.prisma"
if run_app -v "$scratch/schema.prisma:/app/prisma/schema.prisma:ro" >"$scratch/generate.log" 2>&1; then
  echo 'Generation failure incorrectly started the app'; exit 1
fi
if grep -q '^APP_STARTED$' "$scratch/generate.log"; then
  echo 'Generation failure unexpectedly ran the app'; exit 1
fi
grep -q 'P1012' "$scratch/generate.log"
echo "PASS: $image generation failure blocks startup"

docker exec "$test_name-db" psql -U postgres -d fluid -v ON_ERROR_STOP=1 -c \
  "INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('00000000-0000-0000-0000-000000000504', 'test', 'failed_startup_test', now());" >/dev/null
if run_app >"$scratch/migrate.log" 2>&1; then
  echo 'Migration failure incorrectly started the app'; exit 1
fi
if grep -q '^APP_STARTED$' "$scratch/migrate.log"; then
  echo 'Migration failure unexpectedly ran the app'; exit 1
fi
grep -q 'P3009' "$scratch/migrate.log"
echo "PASS: $image uses its bundled CLI offline and stops on generation/migration failures"
