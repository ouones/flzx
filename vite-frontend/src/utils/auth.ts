import { getRoleId, hasSession } from "./session.ts";

export const isLoggedIn = () => hasSession() && isAdmin();

export function isAdmin(): boolean {
  return getRoleId() === 0;
}
