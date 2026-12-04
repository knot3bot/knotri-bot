/**
 * Offline receipt verification, for a counterparty who has nothing but the file.
 *
 *   pnpm knotri:verify -- --receipt receipt.json --key issuer-public.pem
 *   pnpm knotri:verify -- --keygen            # prints a fresh key pair, once
 *
 * Exit code 0 means verified, 1 means refused, 2 means the input could not be read. It never
 * touches a database or the network, which is the property the receipt exists to provide.
 */
import { readFileSync } from "node:fs";
import { receiptRootProblems } from "../receipt/document.js";
import type { SignedReceipt } from "../receipt/sign.js";
import { generateSigningKeyPair, verifySignedReceipt } from "../receipt/sign.js";

type Args = { receipt?: string; key?: string; keyId?: string; keygen: boolean; help: boolean };

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { keygen: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--keygen") args.keygen = true;
    else if (current === "--help" || current === "-h") args.help = true;
    else if (current === "--receipt") args.receipt = argv[++index];
    else if (current === "--key") args.key = argv[++index];
    else if (current === "--key-id") args.keyId = argv[++index];
  }
  return args;
}

const HELP = `knotri-verify — check a delivery receipt without trusting the issuer

  --receipt <file>   the receipt JSON that was handed to you
  --key <file>       the issuer's Ed25519 public key (PEM), or set KNOTRI_RECEIPT_PUBLIC_KEY
  --key-id <id>      refuse a receipt signed by any other key
  --keygen           print a new key pair and exit
`;

function main(): number {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (args.keygen) {
    const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
    process.stdout.write(`${JSON.stringify({ privateKeyPem, publicKeyPem }, null, 2)}\n`);
    return 0;
  }

  if (!args.receipt) {
    process.stderr.write("missing --receipt\n");
    return 2;
  }

  const publicKeyPem = args.key
    ? readFileSync(args.key, "utf8")
    : process.env.KNOTRI_RECEIPT_PUBLIC_KEY?.replace(/\\n/g, "\n");
  if (!publicKeyPem) {
    process.stderr.write("missing --key (or KNOTRI_RECEIPT_PUBLIC_KEY)\n");
    return 2;
  }

  let receipt: unknown;
  try {
    receipt = JSON.parse(readFileSync(args.receipt, "utf8"));
  } catch (error) {
    process.stderr.write(`cannot read receipt: ${(error as Error).message}\n`);
    return 2;
  }

  // Accept both the stored envelope and the exported document, which wraps it.
  const candidate =
    receipt && typeof receipt === "object" && "bodyDigest" in (receipt as object)
      ? receipt
      : ((receipt as { receipt?: unknown }).receipt ?? receipt);

  const result = verifySignedReceipt(candidate as never, {
    publicKeyPem,
    ...(args.keyId ? { keyId: args.keyId } : {}),
  });

  // A signature proves who sealed the document; folding the root proves what it covers. A receipt
  // whose child digests no longer add up to its root was sealed wrongly, even if the seal holds.
  const rootProblems = receiptRootProblems(candidate as SignedReceipt);
  if (rootProblems.length > 0) {
    result.valid = false;
    result.reasons.push(...rootProblems);
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.valid ? 0 : 1;
}

process.exitCode = main();
