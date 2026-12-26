import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { audit, many, one, type Tenant, tenant, transaction, type User } from "../db";
import { AppError } from "../errors";

export type Role = "owner" | "editor" | "viewer";
export type Organization = { id: string; name: string; role: Role };
export type Project = { id: string; name: string; archived: boolean; deleting: boolean; stuck: boolean; site: string; origin: string };

const name = z.string().trim().min(1, "Enter a name.").max(200);
const email = z.email("Enter a valid email address.").trim().toLowerCase().max(320);

/** Turns what a person types into an exact origin: scheme, host and port only. */
export const originInput = z
  .string()
  .trim()
  .transform((value, ctx) => {
    try {
      const url = new URL(value.includes("://") ? value : `https://${value}`);
      if (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        url.hostname.includes(".") &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash
      )
        return url.origin;
    } catch {
      /* Reported below. */
    }
    ctx.addIssue({ code: "custom", message: "Enter a site address such as https://www.example.com, without a page path." });
    return z.NEVER;
  });

export const listOrganizations = (user: User) =>
  transaction(user, null, (db) => many<Organization>(db, "select * from app.my_organizations()"));

export const createOrganization = (user: User, input: { name: string }) =>
  transaction(
    user,
    null,
    async (db) => (await one<{ id: string }>(db, "select app.create_organization($1) id", [name.parse(input.name)])).id,
  );

export const deleteOrganization = (t: Tenant, typedName: string) =>
  tenant(t, async (db) => {
    const found = await one<{ name: string }>(db, "select name from app.organizations where id = $1", [t.org]);
    if (found.name !== typedName.trim()) throw new AppError("invalid", "Type the organisation name exactly to delete it.");
    await db.query("select app.delete_organization()");
  });

export const listProjects = (t: Tenant) =>
  tenant(t, (db) =>
    many<Project>(
      db,
      `select p.id, p.name, p.archived_at is not null archived, p.deletion_requested_at is not null deleting,
     p.deletion_requested_at is not null and not exists (select from app.jobs j where j.project_id = p.id and j.kind = 'delete_project' and j.status in ('queued', 'running')) stuck, s.id site, s.origin
   from app.projects p join lateral (select id, origin from app.sites where project_id = p.id order by created_at, id limit 1) s on true
   order by p.archived_at is not null, p.name, p.id`,
    ),
  );

export async function getProject(t: Tenant, project: string): Promise<Project> {
  const found = (await listProjects(t)).find((p) => p.id === project);
  if (!found) throw new AppError("not_found", "This item was not found.");
  return found;
}

export const createProject = (t: Tenant, input: { name: string; origin: string }) =>
  tenant(t, async (db) => {
    const values = z.object({ name, origin: originInput }).parse(input);
    const { id } = await one<{ id: string }>(
      db,
      "insert into app.projects (organization_id, name, created_by) values ($1, $2, $3) returning id",
      [t.org, values.name, t.user.id],
    );
    await db.query("insert into app.sites (organization_id, project_id, origin) values ($1, $2, $3)", [t.org, id, values.origin]);
    await audit(db, "project.create", id, id);
    return id;
  });

export const renameProject = (t: Tenant, project: string, newName: string) =>
  tenant(t, async (db) => {
    await one(db, "update app.projects set name = $2 where id = $1 and deletion_requested_at is null returning id", [
      project,
      name.parse(newName),
    ]);
    await audit(db, "project.rename", project, project);
  });

export const setArchived = (t: Tenant, project: string, archived: boolean) =>
  tenant(t, async (db) => {
    await one(
      db,
      `update app.projects set archived_at = case when $2 then now() end where id = $1 and deletion_requested_at is null returning id`,
      [project, archived],
    );
    await audit(db, archived ? "project.archive" : "project.restore", project, project);
  });

export const deleteProject = (t: Tenant, project: string, typedName: string) =>
  tenant(t, async (db) => {
    const found = await one<{ name: string }>(db, "select name from app.projects where id = $1", [project]);
    if (found.name !== typedName.trim()) throw new AppError("invalid", "Type the project name exactly to delete it.");
    await db.query("select app.request_project_deletion($1)", [project]);
  });

export type Member = { user_id: string; email: string; role: Role; status: string };
export type Invitation = { id: string; email: string; role: Role; expires_at: Date };
export type AuditEntry = { id: number; at: Date; actor: string; action: string; resource: string };

export const people = (t: Tenant) =>
  tenant(t, async (db) => ({
    members: await many<Member>(
      db,
      "select user_id, email, role, status from app.memberships where organization_id = $1 and status = 'active' order by role = 'owner' desc, email",
      [t.org],
    ),
    invitations: await many<Invitation>(
      db,
      "select id, email, role, expires_at from app.invitations where accepted_at is null and revoked_at is null and expires_at > now() order by email",
    ),
    audit: await many<AuditEntry>(
      db,
      `select a.id, a.at, coalesce(m.email, a.actor) actor, a.action, a.resource
    from app.audit_log a left join app.memberships m on m.user_id = a.actor and m.organization_id = a.organization_id order by a.id desc limit 30`,
    ),
  }));

/** Returns the raw token once. Only its hash is stored. */
export const invite = (t: Tenant, input: { email: string; role: string }) =>
  tenant(t, async (db) => {
    const values = z.object({ email, role: z.enum(["editor", "viewer"]) }).parse(input);
    const token = randomBytes(32).toString("base64url");
    if (
      (
        await db.query("select 1 from app.memberships where organization_id = $1 and email = $2 and status = 'active'", [
          t.org,
          values.email,
        ])
      ).rowCount
    ) {
      throw new AppError("conflict", "This person is already a member.");
    }
    await db.query("update app.invitations set revoked_at = now() where email = $1 and accepted_at is null and revoked_at is null", [
      values.email,
    ]);
    const { id } = await one<{ id: string }>(
      db,
      "insert into app.invitations (organization_id, email, role, token_hash, invited_by) values ($1, $2, $3, $4, $5) returning id",
      [t.org, values.email, values.role, createHash("sha256").update(token).digest(), t.user.id],
    );
    // The id, not the address: the log outlives an account that asked to be forgotten.
    await audit(db, "invitation.create", id);
    return {
      token,
      email: values.email,
      organization: (await one<{ name: string }>(db, "select name from app.organizations where id = $1", [t.org])).name,
    };
  });

export const revokeInvitation = (t: Tenant, id: string) =>
  tenant(t, async (db) => {
    await one(
      db,
      "update app.invitations set revoked_at = now() where id = $1 and accepted_at is null and revoked_at is null returning id",
      [id],
    );
    await audit(db, "invitation.revoke", id);
  });

export const acceptInvitation = (user: User, token: string) =>
  transaction(user, null, async (db) => (await one<{ org: string }>(db, "select app.accept_invitation($1) org", [Buffer.from(token)])).org);

export const changeMember = (t: Tenant, input: { member: string; role: string; status: string }) =>
  tenant(t, async (db) => {
    const v = z
      .object({ member: z.string().min(1), role: z.enum(["owner", "editor", "viewer"]), status: z.enum(["active", "removed"]) })
      .parse(input);
    await db.query("select app.change_member($1, $2, $3)", [v.member, v.role, v.status]);
  });

export type Usage = { meter: string; used: number; allowed: number };
export const usage = (t: Tenant) =>
  tenant(t, async (db) => ({
    plan: (await one<{ name: string }>(db, "select name from app.my_entitlements()")).name,
    meters: await many<Usage>(db, "select * from app.my_usage()"),
  }));

export type JobRow = {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  error_message: string | null;
  created_at: Date;
  run_after: Date;
};
export const listJobs = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<JobRow>(
      db,
      "select id, kind, status, attempts, error_message, created_at, run_after from app.jobs where project_id = $1 order by id desc limit 20",
      [project],
    ),
  );
export const controlJob = (t: Tenant, id: string, wanted: "cancel" | "retry") =>
  tenant(t, async (db) => {
    await db.query("select app.control_job($1, $2)", [id, wanted]);
    await audit(db, `job.${wanted}`, id);
  });
