import { redirect } from "next/navigation";
import { getSessionUser, type AuthUser, roleAtLeast, type Role } from "./session";

export async function requirePageUser(redirectTo = "/login"): Promise<AuthUser> {
  const user = await getSessionUser();
  if (!user) redirect(redirectTo);
  if (user.mustChangePassword) redirect("/change-password");
  return user;
}

export async function requirePageRole(minimum: Role): Promise<AuthUser> {
  const user = await requirePageUser();
  if (!roleAtLeast(user.role, minimum)) redirect("/");
  return user;
}
