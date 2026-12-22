import { redirect } from "next/navigation";
import { getSessionUser, requiresMfaEnrollment, type AuthUser, roleAtLeast, type Role } from "./session";

export async function requirePageUser(redirectTo = "/login"): Promise<AuthUser> {
  const user = await getSessionUser();
  if (!user) redirect(redirectTo);
  if (user.mustChangePassword) redirect("/change-password");
  if (requiresMfaEnrollment(user) || (user.mfaEnabled && !user.mfaVerified)) redirect("/mfa");
  return user;
}

/** Repair/setup pages mounted outside the (app) layout (e.g. /change-password, /mfa). */
export async function getPageUserAllowPending(): Promise<AuthUser | null> {
  return getSessionUser();
}

export function requirePageRole(minimum: Role): Promise<AuthUser> {
  return requirePageUser().then((user) => {
    if (!roleAtLeast(user.role, minimum)) redirect("/");
    return user;
  });
}

export async function requireAdminPageUser(): Promise<AuthUser> {
  const user = await requirePageUser();
  if (!roleAtLeast(user.role, "admin")) redirect("/");
  return user;
}
