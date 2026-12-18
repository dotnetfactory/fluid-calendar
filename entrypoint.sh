#!/bin/sh
set -e

# Refuse a session key from an example before touching the database: the same SHA-256 list as
# src/instrumentation.ts (a test keeps them equal). NextAuth reads NEXTAUTH_SECRET, else AUTH_SECRET.
example_key_sha256s="
048af2438891a89a3536ac09cc96ccbd34a1714e88cf8fdb63e6186dcc3ff89d
0537dfd229ccd644e29c82f0c27a1b3b075a1589fa75a186ed40abc25bfcd248
0ba2018328f0173afff26136a9fa724ea95cb101b1e4f0ca17e4b4f889a3c0f1
6eecc8ec328e92ea550c366d94017e018e9ce183f354034f47b368d2551fa1d2
841ddef8e533ede7afae6bc5852e122ffea646ebae6559387bb4c7f54c2dc270
87f78a86eafe17e274ef91efeaca9c4831fedd392884c4b77810711bf6f116e3
99c0c2904c0c87d84bef5f617fe04d55a9ae1cebac7c49245c5b5f068574b6fe
9caf06bb4436cdbfa20af9121a626bc1093c4f54b31c0fa937957856135345b6
ab5df625bc76dbd4e163bed2dd888df828f90159bb93556525c31821b6541d46
abfb18e8942538e852e2df0bd3f4773165698c31030fb0975f335b25730988fe
b3009e99479d219bc16be6eb89b385e79cb03c7c12793aa8904e846afde14d9b
bfd33ba69ab197c4bd610d8a220a924a55fca376685b01fd103bd26690e7d02c
ef1ea5dd2b28d2c127ffb41c522ac19787f408c19195cc2bebb41e227f664e86
f93b4d05f77ae89e67f44476e6905e99c03f6651d1838fd8d34b44a1085422f1
"
key="${NEXTAUTH_SECRET-${AUTH_SECRET-}}"
# check the value inside the byte-order marks, ASCII spaces and quotes it can arrive with (docker run --env-file
# keeps the quotes of an example's line, a secret made from a file keeps its byte-order mark and line ending), as
# src/instrumentation.ts does; the app uses the key as given
bom=$(printf '\357\273\277')
# the hook's spaces, named one by one because [[:space:]] also takes Unicode spaces in a UTF-8 locale
ws=$(printf ' \t\n\013\014\r')
trim() {
  bare=$1
  while :; do
    case "$bare" in
      "$bom"*) bare=${bare#"$bom"} ;;
      *"$bom") bare=${bare%"$bom"} ;;
      [$ws]*) bare=${bare#?} ;;
      *[$ws]) bare=${bare%?} ;;
      *) return 0 ;;
    esac
  done
}
trim "$key"
case "$bare" in
  \"*\" | \'*\') bare=${bare#?}; bare=${bare%?} ;;
esac
trim "$bare"
if [ -n "$key" ] && { [ -z "$bare" ] || printf '%s\n' "$example_key_sha256s" | grep -qx "$(printf %s "$bare" | sha256sum | cut -d' ' -f1)"; }; then
  echo "NEXTAUTH_SECRET is a key from an example: set a key of your own, for example from openssl rand -base64 32" >&2
  exit 1
fi

# Extract database connection details from DATABASE_URL
PG_HOST=$(echo "$DATABASE_URL" | sed -E 's#.*@([^:/]+).*#\1#')
PG_PORT=$(echo "$DATABASE_URL" | sed -E 's/.*:([0-9]*)\/.*/\1/')
PG_PORT=${PG_PORT:-5432}

# Wait for database to be ready
echo "Waiting for database to be ready..."
while ! nc -z $PG_HOST $PG_PORT; do
  sleep 1
done
echo "Database is ready!"

# Generate Prisma Client
echo "Generating Prisma Client..."
node ./node_modules/prisma/build/index.js generate

# Run database migrations
echo "Running database migrations..."
node ./node_modules/prisma/build/index.js migrate deploy

# Start the application
echo "Starting the application..."
exec "$@" 