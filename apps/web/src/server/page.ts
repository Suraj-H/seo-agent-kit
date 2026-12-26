import "server-only";
import { notFound } from "next/navigation";
import { pageUser } from "./auth";
import type { Tenant } from "./db";
import { AppError } from "./errors";
import { getProject, listOrganizations } from "./ops/workspace";

/** Shows the standard "not found" page for anything the user may not see, so ids reveal nothing. */
export async function found<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof AppError && error.kind === "not_found") notFound();
    throw error;
  }
}
export async function orgPage(params: Promise<{ org: string }>) {
  const [{ org }, user] = [await params, await pageUser()];
  const organizations = await listOrganizations(user);
  const organization = organizations.find((o) => o.id === org) ?? notFound();
  return {
    user,
    organizations,
    organization,
    t: { user, org } satisfies Tenant,
    canEdit: organization.role !== "viewer",
    isOwner: organization.role === "owner",
  };
}
export async function projectPage(params: Promise<{ org: string; project: string }>) {
  const context = await orgPage(params);
  const project = await found(getProject(context.t, (await params).project));
  return { ...context, project, canEdit: context.canEdit && !project.archived, base: `/o/${context.organization.id}/p/${project.id}` };
}
