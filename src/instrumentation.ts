// Runs once when the server starts. next dev reloads .env without running it again, so restart it after
// changing the key.

// SHA-256 of every key value this project's examples, docs and tests have carried, of its old built-in default,
// and of the key a published deployment guide for this image carried. Each install needs a key of its own, so
// the server does not start with one of these.
const EXAMPLE_KEYS = new Set([
  "048af2438891a89a3536ac09cc96ccbd34a1714e88cf8fdb63e6186dcc3ff89d",
  "0537dfd229ccd644e29c82f0c27a1b3b075a1589fa75a186ed40abc25bfcd248",
  "0ba2018328f0173afff26136a9fa724ea95cb101b1e4f0ca17e4b4f889a3c0f1",
  "6eecc8ec328e92ea550c366d94017e018e9ce183f354034f47b368d2551fa1d2",
  "841ddef8e533ede7afae6bc5852e122ffea646ebae6559387bb4c7f54c2dc270",
  "87f78a86eafe17e274ef91efeaca9c4831fedd392884c4b77810711bf6f116e3",
  "99c0c2904c0c87d84bef5f617fe04d55a9ae1cebac7c49245c5b5f068574b6fe",
  "9caf06bb4436cdbfa20af9121a626bc1093c4f54b31c0fa937957856135345b6",
  "ab5df625bc76dbd4e163bed2dd888df828f90159bb93556525c31821b6541d46",
  "abfb18e8942538e852e2df0bd3f4773165698c31030fb0975f335b25730988fe",
  "b3009e99479d219bc16be6eb89b385e79cb03c7c12793aa8904e846afde14d9b",
  "bfd33ba69ab197c4bd610d8a220a924a55fca376685b01fd103bd26690e7d02c",
  "ef1ea5dd2b28d2c127ffb41c522ac19787f408c19195cc2bebb41e227f664e86",
  "f93b4d05f77ae89e67f44476e6905e99c03f6651d1838fd8d34b44a1085422f1",
]);

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // the key NextAuth reads
    const key = process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET;
    // check the value inside the byte-order marks, ASCII spaces and quotes it can arrive with (docker run --env-file
    // keeps the quotes of an example's line, a secret made from a file keeps its byte-order mark and line ending),
    // as entrypoint.sh does; NextAuth uses the key as given
    const trim = (value: string) => value.replace(/^[\uFEFF \t\n\v\f\r]+|[\uFEFF \t\n\v\f\r]+$/g, "");
    const bare = key && trim(trim(key).replace(/^(["'])([\s\S]*)\1$/, "$2"));
    const { createHash } = await import("crypto");
    if (key && (!bare || EXAMPLE_KEYS.has(createHash("sha256").update(bare).digest("hex")))) {
      console.error(
        "NEXTAUTH_SECRET is a key from an example: set a key of your own, for example from openssl rand -base64 32"
      );
      // an error thrown here is only logged, and the server keeps running
      process.exit(1);
    }

    if (process.env.TOKEN_ENCRYPTION_KEY) {
      const { encryptionKey } = await import("@/lib/token-encryption");
      try {
        encryptionKey();
      } catch (error) {
        console.error((error as Error).message);
        process.exit(1);
      }
    }
  }
}
