import { test } from "node:test";
import assert from "node:assert/strict";
import { BlockedUrlError } from "../src/errors.js";
import { assertPublicUrl, checkUrlShape, isPublicIp, type Resolver } from "../src/security/urlGuard.js";

const publicResolver: Resolver = async () => ["93.184.215.14"];

test("isPublicIp", () => {
  for (const ip of ["8.8.8.8", "93.184.215.14", "2606:4700::1111"]) assert.equal(isPublicIp(ip), true, ip);
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1",
    "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:127.0.0.1",
    "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "not-an-ip",
  ]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
});

test("blocks non-public URLs without DNS", async () => {
  for (const u of [
    "http://localhost/",
    "http://LOCALHOST:3000/",
    "http://foo.localhost/",
    "http://printer.local/",
    "http://127.0.0.1/",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://192.168.0.10:8080/",
    "http://0.0.0.0/",
    "http://intranet/",
    "file:///etc/passwd",
    "ftp://example.com/",
    "javascript:alert(1)",
    "https://user:pass@example.com/",
    "not a url",
  ]) {
    await assert.rejects(assertPublicUrl(u, publicResolver), BlockedUrlError, u);
  }
});

test("blocks hostnames that resolve to private or link-local addresses", async () => {
  await assert.rejects(assertPublicUrl("https://evil.example/", async () => ["127.0.0.1"]), /non-public address 127\.0\.0\.1/);
  await assert.rejects(assertPublicUrl("https://evil.example/", async () => ["93.184.215.14", "10.0.0.5"]), /10\.0\.0\.5/);
  await assert.rejects(assertPublicUrl("https://meta.example/", async () => ["169.254.169.254"]), BlockedUrlError);
  await assert.rejects(assertPublicUrl("https://v6.example/", async () => ["fe80::1"]), BlockedUrlError);
  await assert.rejects(assertPublicUrl("https://none.example/", async () => []), /no addresses/);
  await assert.rejects(
    assertPublicUrl("https://fail.example/", async () => {
      throw new Error("ENOTFOUND");
    }),
    /could not resolve/,
  );
});

test("allows public http(s) URLs", async () => {
  const u = await assertPublicUrl("https://example.com/path?q=1", publicResolver);
  assert.equal(u.hostname, "example.com");
  await assertPublicUrl("http://8.8.8.8/", publicResolver);
  assert.equal(checkUrlShape("https://www.awwwards.com/").protocol, "https:");
});
