import test from "node:test";
import assert from "node:assert/strict";

import { clearSession, getAdminFlag, writeLoginSession } from "./session.ts";
import { isAdmin, isLoggedIn } from "./auth.ts";

test("the single administrator is a management session", () => {
  writeLoginSession({ userId: 1, name: "admin_user", expiresAt: 1 }, false);
  assert.equal(getAdminFlag(), true);
  assert.equal(isAdmin(), true);
  assert.equal(isLoggedIn(), true);
});

test("a non-administrator session is not a management session", () => {
  writeLoginSession({ userId: 2, name: "other", expiresAt: 1 }, false);
  assert.equal(getAdminFlag(), false);
  assert.equal(isAdmin(), false);
  assert.equal(isLoggedIn(), false);
});

test("missing session is not an administrator", () => {
  clearSession();
  assert.equal(getAdminFlag(), false);
  assert.equal(isAdmin(), false);
  assert.equal(isLoggedIn(), false);
  assert.equal(isLoggedIn(), false);
});
