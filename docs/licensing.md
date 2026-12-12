# Offline commercial licences

[The optional licence CLI](../tools/license.mjs) issues and verifies a signed record of a one-time perpetual licence for Ownvero Video. Use Node 22.22 or newer. Verification reads two local files. It makes no network calls and requires no account or issuer secret. Recording, editing, exporting, playback and self-hosting work without a licence file.

The tool records an opaque customer reference, seat count, issue time and unique licence ID. Keep the customer's identity and purchase record in the issuer's accounting system. The signed record is readable by anyone with the file. It contains no payment information, device binding or expiry. The CLI does not collect payments, count installations, impose seat limits, perform revocation or define the commercial agreement.

## Verify a licence

Get the public key and its trusted SHA-256 fingerprint independently from the issuer. Keep the public key in an administrator-controlled location. A public key supplied by the same untrusted party as the licence cannot establish issuer identity.

```sh
node tools/license.mjs verify "$TRUSTED_PUBLIC_PEM" "$LICENSE_FILE"
```

A successful check exits with status 0 and prints JSON. Confirm that `issuer` matches the expected fingerprint, `customer` matches your reference and `seats` matches your purchase. The fingerprint covers DER-encoded SubjectPublicKeyInfo bytes, so hashing the PEM text gives a different value. A failed signature, altered payload, wrong key, missing file or invalid format exits with nonzero status. Contact the issuer for a corrected record. The CLI ships without an issuer key.

## Operate an issuer

Only an authorised operator should create or use an issuer key. Work on an isolated machine and keep issuer data outside the repository, served directories, installers, customer files and sync folders. Use a dedicated random secret from a secret manager. The examples use `ISSUER_SECRET_FILE` as the path to a protected secret mounted by the operator. The other variables hold paths as well.

1. Set `ISSUER_DIR` to a new directory on protected storage. Supply a high-entropy single line of 32 to 1024 bytes through standard input. For example, use 32 random bytes encoded as 64 hexadecimal characters. The tool ignores a final line ending. It refuses interactive terminal input to avoid echoing a secret.

   ```sh
   node tools/license.mjs keygen "$ISSUER_DIR" < "$ISSUER_SECRET_FILE"
   ```

2. Back up the encrypted private key and its separate unlocking secret under access controls. Publish only `issuer-public.pem` and distribute the fingerprint through an independently trusted channel. Protect directory permissions with system ACLs where Unix mode bits are unavailable.
3. After a confirmed one-time purchase, issue a new file. The example grants four seats to the opaque reference `order_42`. References start with a letter or digit, allow letters, digits, hyphens and underscores, and have at most 96 characters. Use an unused destination.

   ```sh
   node tools/license.mjs issue "$ISSUER_DIR/issuer-private.pem" order_42 4 "$LICENSE_FILE" < "$ISSUER_SECRET_FILE"
   node tools/license.mjs verify "$ISSUER_DIR/issuer-public.pem" "$LICENSE_FILE"
   ```

4. Record the returned licence ID against the order and deliver just the licence file. Issuing twice creates distinct IDs. Keep the original file for replacement requests. Preserve earlier trusted public keys after planned rotation. If a private key is compromised, notify recipients, replace trust material independently and reissue affected records. An isolated verifier cannot discover key compromise remotely.

## Format and verification

The file contains `ownvero-license-v1.BODY.SIGNATURE` with an optional final newline. Both encoded parts use unpadded Base64URL. The body contains compact UTF-8 JSON with fields in the fixed order `product`, `term`, `id`, `issued`, `customer`, `seats`. The product is `ownvero-video` and the term is `perpetual`. The signature covers the ASCII version tag, separator and encoded body. The verifier checks the signature before parsing claims, reconstructs the expected bytes and rejects extra or duplicated fields.

Signing uses [Node's Ed25519 API](https://nodejs.org/docs/latest-v22.x/api/crypto.html#cryptosignalgorithm-data-key-callback) and [Ed25519 verification](https://www.rfc-editor.org/rfc/rfc8032.html#section-5.1.7). Key creation uses Node's [encrypted PKCS#8 export](https://nodejs.org/docs/latest-v22.x/api/crypto.html#keyobjectexportoptions). Never bundle private keys. Run `node --test tests/license.mjs` to exercise temporary keys, tampering, malformed records, a wrong passphrase, offline verification and protection against overwrites.
