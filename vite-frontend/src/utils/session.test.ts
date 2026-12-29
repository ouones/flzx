import test from "node:test";
import assert from "node:assert/strict";

import { clearSession, getAdminFlag, writeLoginSession } from "./session.ts";
import { isAdmin, isLoggedIn } from "./auth.ts";

test("only the administrator role is a management session", () => {
  writeLoginSession(
    { userId: 1, role_id: 0, name: "admin_user", expiresAt: 1 },
    false,
  );
  assert.equal(getAdminFlag(), true);
  assert.equal(isAdmin(), true);
  assert.equal(isLoggedIn(), true);
});

test("an ordinary-user role cannot act as a management session", () => {
  writeLoginSession(
    { userId: 2, role_id: 1, name: "xiaoming", expiresAt: 1 },
    false,
  );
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
