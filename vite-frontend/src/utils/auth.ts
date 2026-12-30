import { getAdminFlag, hasSession } from "./session.ts";

export const isLoggedIn = () => hasSession() && isAdmin();

export function isAdmin(): boolean {
  return getAdminFlag();
}
