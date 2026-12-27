import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Made at test time, so the repo holds no private key. Pass `file` as NODE_EXTRA_CA_CERTS to
// trust it.
export const createCertificate = (hostname: string, { hasAltName = true } = {}) => {
  const folder = mkdtempSync(join(tmpdir(), "certificate-"));
  const [keyFile, file] = [join(folder, "key.pem"), join(folder, "cert.pem")];

  const options = "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2".split(
    " ",
  );

  const altName = hasAltName ? ["-addext", `subjectAltName=DNS:${hostname}`] : [];
  const name = ["-subj", `/CN=${hostname}`, ...altName];

  execFileSync("openssl", [...options, ...name, "-keyout", keyFile, "-out", file], {
    stdio: "ignore",
  });

  return {
    file,
    key: readFileSync(keyFile, "utf8"),
    cert: readFileSync(file, "utf8"),
    dispose: () => {
      rmSync(folder, { recursive: true, force: true });
    },
  };
};
