import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, "../../..");
const DOCKERFILE_PATH = path.join(REPO_ROOT, "deploy/web.Dockerfile");
const NGINX_TEMPLATE_PATH = path.join(
  REPO_ROOT,
  "deploy/nginx/agenthub-web.conf.template",
);

const EXPECTED_TEMPLATE_PLACEHOLDERS = [
  "GATEWAY_ACCESS_TOKEN",
  "GATEWAY_ORIGIN",
  "WEB_HOST",
  "WEB_PORT",
  "WEB_ROOT",
];

test("web.Dockerfile configures NGINX_ENVSUBST_FILTER instead of ENVSUBST_FILTER", () => {
  const dockerfile = readFileSync(DOCKERFILE_PATH, "utf8");

  assert.match(
    dockerfile,
    /^ENV NGINX_ENVSUBST_FILTER=\^\(GATEWAY_\|WEB_\)$/m,
    "deploy/web.Dockerfile must set ENV NGINX_ENVSUBST_FILTER=^(GATEWAY_|WEB_)",
  );

  assert.doesNotMatch(
    dockerfile,
    /(?:^|\s)ENVSUBST_FILTER=/m,
    "deploy/web.Dockerfile must not set the ignored ENVSUBST_FILTER variable",
  );
});

test("NGINX_ENVSUBST_FILTER matches all template placeholders and rejects Nginx runtime variables", () => {
  const dockerfile = readFileSync(DOCKERFILE_PATH, "utf8");
  const filterMatch = dockerfile.match(/^ENV NGINX_ENVSUBST_FILTER=(.+)$/m);
  const filterPattern = filterMatch?.[1]?.trim();
  assert.ok(filterPattern, "NGINX_ENVSUBST_FILTER directive not found");

  const filterRegex = new RegExp(filterPattern);
  const template = readFileSync(NGINX_TEMPLATE_PATH, "utf8");

  const placeholders = Array.from(
    new Set(
      Array.from(
        template.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g),
        (m) => m[1] ?? "",
      ).filter(Boolean),
    ),
  ).sort();

  assert.deepEqual(placeholders, EXPECTED_TEMPLATE_PLACEHOLDERS);

  for (const name of placeholders) {
    assert.equal(
      filterRegex.test(name),
      true,
      `NGINX_ENVSUBST_FILTER should match template placeholder ${name}`,
    );
  }

  const templateWithoutBraced = template.replace(
    /\$\{[A-Za-z_][A-Za-z0-9_]*\}/g,
    "",
  );
  const nginxRuntimeVars = Array.from(
    new Set(
      Array.from(
        templateWithoutBraced.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g),
        (m) => m[1] ?? "",
      ).filter(Boolean),
    ),
  ).sort();

  assert.ok(
    nginxRuntimeVars.length > 0,
    "Expected Nginx runtime variables in agenthub-web.conf.template",
  );

  const unrelatedSamples = Array.from(
    new Set([
      ...nginxRuntimeVars,
      "scheme",
      "uri",
      "http_cookie",
      "agenthub_authorization",
      "agenthub_session_cookie",
      "agenthub_forwarded_proto",
      "agenthub_forwarded_host",
    ]),
  );

  for (const name of unrelatedSamples) {
    assert.equal(
      filterRegex.test(name),
      false,
      `NGINX_ENVSUBST_FILTER must reject Nginx runtime variable ${name}`,
    );
  }
});
